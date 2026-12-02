import { afterAll, describe, expect, it, vi } from "vitest";
import { createOrganization, openTestDbs } from "../test/helpers";
import {
  OVERAGE_PRICE_NOT_INFORMED_LABEL,
  billClosedCycleOverage,
  createFakeAsaasOverageGateway,
  listOverageCharges,
  resolveAsaasOverageGateway,
} from "./overage-billing";
import { setPlanSubscription } from "./plans";
import { withOrg } from "./with-org";

/**
 * MT-09 (parte local): cobrança de excedente por ciclo fechado contra Postgres real com RLS,
 * gateway Asaas FALSO (sem rede), idempotência e isolamento entre empresas.
 */
const { app, owner } = openTestDbs();
afterAll(async () => {
  await app.close();
  await owner.close();
});

const utc = (year: number, month: number, day: number, hour = 15): Date => new Date(Date.UTC(year, month - 1, day, hour, 0, 0));

async function answeredCall(organizationId: string, start: Date, seconds: number, channel: "phone" | "simulated" = "phone"): Promise<void> {
  await owner.pool.query(
    `insert into calls (organization_id, direction, channel, status, started_at, answered_at, ended_at)
     values ($1, 'inbound', $2, 'completed', $3, $3, $4)`,
    [organizationId, channel, start, new Date(start.getTime() + seconds * 1000)],
  );
}

describe("MT-09 cobrança de excedente com Asaas falso (db)", () => {
  it("gera cobrança idempotente no ciclo fechado usando gateway falso e sem chamadas de rede", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      const org = await createOrganization(app, "mt09 bill_overage");
      await withOrg(app, org, (q) =>
        setPlanSubscription(
          q,
          { plan: "starter", overageRule: "bill_overage", overagePriceCentsPerMinute: 150, cycleStartedOn: "2030-05-05" },
          utc(2030, 5, 5),
          "2030-05-05",
        ),
      );

      // Ciclo 2030-05-05 -> 2030-06-05: 300 min inclusos + 2 min e 1 s excedentes (3 min começados = 450 centavos).
      await answeredCall(org, utc(2030, 5, 10), 300 * 60);
      await answeredCall(org, utc(2030, 5, 20), 121);
      // Chamada simulada não conta na franquia nem no excedente.
      await answeredCall(org, utc(2030, 5, 21), 600, "simulated");

      const gateway = resolveAsaasOverageGateway({ apiKey: null, clock: { now: () => utc(2030, 6, 6) } });
      expect(gateway.mode).toBe("fake");

      // Antes do ciclo fechar (2030-06-04), não cobra.
      const beforeClose = await withOrg(app, org, (q) => billClosedCycleOverage(q, gateway, utc(2030, 6, 4)));
      expect(beforeClose).toEqual({ outcome: "cycle_open", period: null });

      // Após fechar (2030-06-06), cobra uma única vez.
      const first = await withOrg(app, org, (q) => billClosedCycleOverage(q, gateway, utc(2030, 6, 6)));
      expect(first.outcome).toBe("billed");
      if (first.outcome !== "billed") throw new Error("expected billed");
      expect(first.period).toEqual({ start: "2030-05-05", end: "2030-06-05" });
      expect(first.charge).toMatchObject({
        organizationId: org,
        periodStart: "2030-05-05",
        periodEnd: "2030-06-05",
        includedMinutes: 300,
        consumedSeconds: 300 * 60 + 121,
        overageSeconds: 121,
        overageMinutes: 3,
        priceCentsPerMinute: 150,
        amountCents: 450,
        provider: "asaas_fake",
        status: "pending",
        dueDate: "2030-06-11",
      });

      // Reexecução no mesmo ciclo/organização é idempotente e devolve a mesma cobrança.
      const second = await withOrg(app, org, (q) => billClosedCycleOverage(q, gateway, utc(2030, 6, 7)));
      expect(second.outcome).toBe("already_billed");
      if (second.outcome !== "already_billed") throw new Error("expected already_billed");
      expect(second.charge.id).toBe(first.charge.id);
      expect(second.charge.providerChargeId).toBe(first.charge.providerChargeId);

      // Apenas 1 cobrança gravada e 1 evento de organização.
      const listed = await withOrg(app, org, (q) => listOverageCharges(q));
      expect(listed).toHaveLength(1);
      const events = await owner.pool.query(
        "select kind, payload from organization_events where organization_id = $1 and kind = 'overage_charge_created'",
        [org],
      );
      expect(events.rows).toHaveLength(1);
      expect(events.rows[0]?.payload).toMatchObject({
        periodStart: "2030-05-05",
        periodEnd: "2030-06-05",
        overageMinutes: 3,
        amountCents: 450,
        provider: "asaas_fake",
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  // Reproduções de PERIOD_PROBE (attacks.ts) e overflow (extra.ts), revisão t608.
  async function seededOrg(price = 150, anchor = "2030-05-01"): Promise<string> {
    const org = await createOrganization(app, "mt09 regressão t608");
    await withOrg(app, org, (q) => setPlanSubscription(q, {
      plan: "starter", overageRule: "bill_overage", overagePriceCentsPerMinute: price, cycleStartedOn: anchor,
    }, utc(2030, 5, 1), "2030-05-01"));
    return org;
  }

  it("recusa períodos arbitrários antes do gateway e preserva uma cobrança por ciclo canônico", async () => {
    const org = await seededOrg();
    await answeredCall(org, utc(2030, 5, 10), 18121);
    const gateway = createFakeAsaasOverageGateway();
    const create = vi.spyOn(gateway, "createOverageCharge");
    expect((await withOrg(app, org, (q) => billClosedCycleOverage(q, gateway, utc(2030, 6, 2)))).outcome).toBe("billed");
    for (const [period, reason] of [
      [{ start: "2030-05-02", end: "2030-06-01" }, "non_canonical_cycle"],
      [{ start: "2030-05-01", end: "2030-06-02" }, "non_canonical_cycle"],
      [{ start: "2030-04-01", end: "2030-05-01" }, "non_canonical_cycle"],
      [{ start: "2030-02-30", end: "2030-06-01" }, "invalid_dates"],
      [{ start: "2030-06-01", end: "2030-05-01" }, "invalid_dates"],
      [{ start: "2030-05-01", end: "2030-05-01" }, "invalid_dates"],
    ] as const) {
      expect(await withOrg(app, org, (q) => billClosedCycleOverage(q, gateway, utc(2030, 6, 2), { period })))
        .toMatchObject({ outcome: "invalid_period", reason });
    }
    expect((await withOrg(app, org, (q) => billClosedCycleOverage(q, gateway, utc(2030, 6, 2), {
      period: { start: "2030-06-01", end: "2030-07-01" },
    }))).outcome).toBe("cycle_open");
    expect(create).toHaveBeenCalledTimes(1);
    expect(gateway.listCharges()).toHaveLength(1);
    expect(await withOrg(app, org, listOverageCharges)).toHaveLength(1);
  });

  it("aceita backfill canônico com âncora dia 31 e fevereiro bissexto", async () => {
    const org = await seededOrg(150, "2028-01-31");
    await answeredCall(org, utc(2028, 2, 10), 18121);
    await answeredCall(org, utc(2028, 3, 10), 18121);
    const gateway = createFakeAsaasOverageGateway();
    for (const period of [
      { start: "2028-01-31", end: "2028-02-29" },
      { start: "2028-02-29", end: "2028-03-31" },
    ]) {
      expect((await withOrg(app, org, (q) => billClosedCycleOverage(q, gateway, utc(2030, 6, 2), { period }))).outcome).toBe("billed");
      expect((await withOrg(app, org, (q) => billClosedCycleOverage(q, gateway, utc(2030, 6, 2), { period }))).outcome).toBe("already_billed");
    }
    expect(gateway.listCharges()).toHaveLength(2);
  });

  it("recusa 22.300 min × 100.000 centavos antes do gateway, sem resíduo, e permite recuperação", async () => {
    const org = await seededOrg(100000);
    await answeredCall(org, utc(2030, 5, 2), 22300 * 60);
    const gateway = createFakeAsaasOverageGateway();
    const create = vi.spyOn(gateway, "createOverageCharge");
    expect((await withOrg(app, org, (q) => billClosedCycleOverage(q, gateway, utc(2030, 6, 2)))).outcome).toBe("amount_out_of_range");
    expect(create).not.toHaveBeenCalled();
    expect(gateway.listCharges()).toHaveLength(0);
    expect(await withOrg(app, org, listOverageCharges)).toHaveLength(0);
    await withOrg(app, org, (q) => setPlanSubscription(q, {
      plan: "starter", overageRule: "bill_overage", overagePriceCentsPerMinute: 100,
    }, utc(2030, 6, 2), "2030-06-02"));
    expect((await withOrg(app, org, (q) => billClosedCycleOverage(q, gateway, utc(2030, 6, 2)))).outcome).toBe("billed");
    expect(gateway.listCharges()).toHaveLength(1);
    expect(await withOrg(app, org, listOverageCharges)).toHaveLength(1);
  });

  it("mantém devida a cobrança de ciclo já fechado mesmo com empresa suspensa", async () => {
    const org = await seededOrg();
    await answeredCall(org, utc(2030, 5, 10), 18121);
    await owner.pool.query(
      "insert into tenant_profiles (organization_id, status, suspended_by_platform, created_at, updated_at) values ($1, 'suspended', true, $2, $2)",
      [org, utc(2030, 6, 2)],
    );
    const gateway = createFakeAsaasOverageGateway();
    expect((await withOrg(app, org, (q) => billClosedCycleOverage(q, gateway, utc(2030, 6, 2)))).outcome).toBe("billed");
    expect(gateway.listCharges()).toHaveLength(1);
  });

  it("isola cobranças entre 2 empresas (RLS) e não cobra empresa em pause_outbound ou sem preço", async () => {
    const orgA = await createOrganization(app, "mt09 empresa A");
    const orgB = await createOrganization(app, "mt09 empresa B");
    const orgPaused = await createOrganization(app, "mt09 pause_outbound");
    const orgNoPrice = await createOrganization(app, "mt09 sem preco");

    await withOrg(app, orgA, (q) =>
      setPlanSubscription(
        q,
        { plan: "starter", overageRule: "bill_overage", overagePriceCentsPerMinute: 100, cycleStartedOn: "2030-05-01" },
        utc(2030, 5, 1),
        "2030-05-01",
      ),
    );
    await withOrg(app, orgB, (q) =>
      setPlanSubscription(
        q,
        { plan: "starter", overageRule: "bill_overage", overagePriceCentsPerMinute: 200, cycleStartedOn: "2030-05-01" },
        utc(2030, 5, 1),
        "2030-05-01",
      ),
    );
    await withOrg(app, orgPaused, (q) =>
      setPlanSubscription(
        q,
        { plan: "starter", overageRule: "pause_outbound", overagePriceCentsPerMinute: 150, cycleStartedOn: "2030-05-01" },
        utc(2030, 5, 1),
        "2030-05-01",
      ),
    );
    await withOrg(app, orgNoPrice, (q) =>
      setPlanSubscription(
        q,
        { plan: "starter", overageRule: "bill_overage", overagePriceCentsPerMinute: 0, cycleStartedOn: "2030-05-01" },
        utc(2030, 5, 1),
        "2030-05-01",
      ),
    );

    await answeredCall(orgA, utc(2030, 5, 10), 305 * 60); // 5 min * 100 = 500
    await answeredCall(orgB, utc(2030, 5, 10), 310 * 60); // 10 min * 200 = 2000
    await answeredCall(orgPaused, utc(2030, 5, 10), 320 * 60); // pause_outbound -> não cobra
    await answeredCall(orgNoPrice, utc(2030, 5, 10), 315 * 60); // sem preço -> não informado

    const gateway = createFakeAsaasOverageGateway({ clock: { now: () => utc(2030, 6, 2) } });

    const resA = await withOrg(app, orgA, (q) => billClosedCycleOverage(q, gateway, utc(2030, 6, 2)));
    const resB = await withOrg(app, orgB, (q) => billClosedCycleOverage(q, gateway, utc(2030, 6, 2)));
    const resPaused = await withOrg(app, orgPaused, (q) => billClosedCycleOverage(q, gateway, utc(2030, 6, 2)));
    const resNoPrice = await withOrg(app, orgNoPrice, (q) => billClosedCycleOverage(q, gateway, utc(2030, 6, 2)));

    expect(resA.outcome).toBe("billed");
    expect(resB.outcome).toBe("billed");
    expect(resPaused).toEqual({ outcome: "not_billable", reason: "pause_outbound" });
    expect(resNoPrice.outcome).toBe("price_not_informed");
    if (resNoPrice.outcome === "price_not_informed") {
      expect(resNoPrice.calculation.priceLabel).toBe(OVERAGE_PRICE_NOT_INFORMED_LABEL);
      expect(resNoPrice.calculation.amountCents).toBeNull();
    }

    // Só as 2 empresas autorizadas geraram cobrança no gateway falso.
    expect(gateway.listCharges()).toHaveLength(2);

    // Isolamento estrito por RLS: A só vê A, B só vê B, pausada/sem-preço veem vazio.
    const listA = await withOrg(app, orgA, (q) => listOverageCharges(q));
    const listB = await withOrg(app, orgB, (q) => listOverageCharges(q));
    const listPaused = await withOrg(app, orgPaused, (q) => listOverageCharges(q));
    const listNoPrice = await withOrg(app, orgNoPrice, (q) => listOverageCharges(q));

    expect(listA).toHaveLength(1);
    expect(listA[0]?.organizationId).toBe(orgA);
    expect(listA[0]?.amountCents).toBe(500);

    expect(listB).toHaveLength(1);
    expect(listB[0]?.organizationId).toBe(orgB);
    expect(listB[0]?.amountCents).toBe(2000);

    expect(listPaused).toEqual([]);
    expect(listNoPrice).toEqual([]);
  });
});
