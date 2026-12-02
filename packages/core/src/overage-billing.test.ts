import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  OVERAGE_PRICE_NOT_INFORMED_LABEL,
  closedBillingPeriod,
  computeOverageCharge,
  createFakeAsaasOverageGateway,
  createRealAsaasOverageGateway,
  resolveAsaasOverageGateway,
} from "./overage-billing";

describe("MT-09 cálculo puro de excedente", () => {
  it("calcula o último ciclo fechado a partir da data de início e da data atual", () => {
    expect(closedBillingPeriod("2026-11-10", "2026-11-10")).toBeNull();
    expect(closedBillingPeriod("2026-11-10", "2026-12-09")).toBeNull();
    expect(closedBillingPeriod("2026-11-10", "2026-12-10")).toEqual({ start: "2026-11-10", end: "2026-12-10" });
    expect(closedBillingPeriod("2026-11-10", "2027-01-05")).toEqual({ start: "2026-11-10", end: "2026-12-10" });
    expect(closedBillingPeriod("2026-11-10", "2027-01-10")).toEqual({ start: "2026-12-10", end: "2027-01-10" });
    // Quem começou no dia 31 fecha em 28/02 em ano não bissexto.
    expect(closedBillingPeriod("2026-01-31", "2026-02-28")).toEqual({ start: "2026-01-31", end: "2026-02-28" });
    expect(closedBillingPeriod("2026-01-31", "2026-03-31")).toEqual({ start: "2026-02-28", end: "2026-03-31" });
  });

  it("cobra excedente em ciclo fechado na regra bill_overage, arredondando em centavos por minuto começado", () => {
    const result = computeOverageCharge({
      overageRule: "bill_overage",
      includedMinutes: 300,
      consumedSeconds: 300 * 60 + 61, // 1 min e 1 s excedentes -> 2 min começados
      overagePriceCentsPerMinute: 150,
      period: { start: "2026-11-10", end: "2026-12-10" },
      today: "2026-12-10",
    });

    expect(result).toEqual({
      status: "billable",
      overageSeconds: 61,
      overageMinutes: 2,
      priceCentsPerMinute: 150,
      priceLabel: null,
      amountCents: 300,
    });
  });

  it("recusa preço fracionário como não informado", () => {
    const result = computeOverageCharge({
      overageRule: "bill_overage",
      includedMinutes: 100,
      consumedSeconds: 103 * 60, // 3 min excedentes
      overagePriceCentsPerMinute: 33.4, // preço fracionário não é aceito pelo plano nem pelo cálculo puro
      period: { start: "2026-11-01", end: "2026-12-01" },
      today: "2026-12-02",
    });

    expect(result.status).toBe("price_not_informed");
    expect(result.amountCents).toBeNull();
  });

  // Regressões das sondas NUMERIC_PROBE de Rosa (t608/attacks.ts).
  const numericBase = {
    overageRule: "bill_overage" as const, includedMinutes: 300, consumedSeconds: 18061,
    overagePriceCentsPerMinute: 150, period: { start: "2030-05-01", end: "2030-06-01" }, today: "2030-06-02",
  };
  it.each([NaN, Infinity, -Infinity, -1, Number.MAX_VALUE])("recusa consumo inválido %s", (value) => {
    expect(computeOverageCharge({ ...numericBase, consumedSeconds: value }).status).toBe("invalid_input");
  });
  it.each([NaN, Infinity, -Infinity, -300, Number.MAX_VALUE])("recusa franquia inválida %s", (value) => {
    expect(computeOverageCharge({ ...numericBase, includedMinutes: value }).status).toBe("invalid_input");
  });
  it.each([NaN, Infinity, -Infinity, -1, 0, 0.1, 0.5, 33.4])("recusa preço inválido %s", (value) => {
    expect(computeOverageCharge({ ...numericBase, overagePriceCentsPerMinute: value })).toMatchObject({
      status: "price_not_informed", amountCents: null, priceLabel: "não informado",
    });
  });
  it.each([
    { start: "2030-06-01", end: "2030-05-01" },
    { start: "2030-05-01", end: "2030-05-01" },
    { start: "2030-02-30", end: "2030-06-01" },
    { start: "bad", end: "2030-06-01" },
  ])("recusa período inválido %j", (period) => {
    expect(computeOverageCharge({ ...numericBase, period }).status).toBe("invalid_input");
  });
  it("recusa today inválido e produto fora da faixa antes de qualquer cobrança", () => {
    expect(computeOverageCharge({ ...numericBase, today: "2030-02-30" }).status).toBe("invalid_input");
    for (const price of [100000, Number.MAX_SAFE_INTEGER]) {
      expect(computeOverageCharge({ ...numericBase, consumedSeconds: 22300 * 60, overagePriceCentsPerMinute: price }))
        .toMatchObject({ status: "amount_out_of_range", amountCents: null });
    }
    expect(computeOverageCharge({ ...numericBase, includedMinutes: 0, consumedSeconds: 1, overagePriceCentsPerMinute: 2147483647 }))
      .toMatchObject({ status: "billable", amountCents: 2147483647 });
    expect(computeOverageCharge({ ...numericBase, includedMinutes: 0, consumedSeconds: 1, overagePriceCentsPerMinute: 2147483648 }).status)
      .toBe("amount_out_of_range");
  });

  it("não cobra quando não há excedente", () => {
    const exact = computeOverageCharge({
      overageRule: "bill_overage",
      includedMinutes: 300,
      consumedSeconds: 300 * 60,
      overagePriceCentsPerMinute: 150,
      period: { start: "2026-11-10", end: "2026-12-10" },
      today: "2026-12-10",
    });
    expect(exact).toEqual({
      status: "no_overage",
      overageSeconds: 0,
      overageMinutes: 0,
      priceCentsPerMinute: 150,
      priceLabel: null,
      amountCents: 0,
    });
  });

  it("trata preço ausente ou zero como 'não informado', nunca como cobrança de zero", () => {
    for (const missing of [null, undefined, 0]) {
      const result = computeOverageCharge({
        overageRule: "bill_overage",
        includedMinutes: 300,
        consumedSeconds: 310 * 60,
        overagePriceCentsPerMinute: missing,
        period: { start: "2026-11-10", end: "2026-12-10" },
        today: "2026-12-10",
      });
      expect(result).toEqual({
        status: "price_not_informed",
        overageSeconds: 600,
        overageMinutes: 10,
        priceCentsPerMinute: null,
        priceLabel: OVERAGE_PRICE_NOT_INFORMED_LABEL,
        amountCents: null,
      });
      expect(result.priceLabel).toBe("não informado");
    }
  });

  it("não cobra quando a regra é pause_outbound ou o ciclo ainda está aberto", () => {
    const paused = computeOverageCharge({
      overageRule: "pause_outbound",
      includedMinutes: 300,
      consumedSeconds: 350 * 60,
      overagePriceCentsPerMinute: 150,
      period: { start: "2026-11-10", end: "2026-12-10" },
      today: "2026-12-10",
    });
    expect(paused.status).toBe("not_billable");
    expect(paused.amountCents).toBeNull();

    const open = computeOverageCharge({
      overageRule: "bill_overage",
      includedMinutes: 300,
      consumedSeconds: 350 * 60,
      overagePriceCentsPerMinute: 150,
      period: { start: "2026-11-10", end: "2026-12-10" },
      today: "2026-12-09",
    });
    expect(open.status).toBe("cycle_open");
    expect(open.amountCents).toBeNull();
  });
});

describe("MT-09 gateway Asaas falso e trava sem chave", () => {
  it("gera cobrança em memória e opcionalmente em arquivo, idempotente e sem rede", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const dir = mkdtempSync(join(tmpdir(), "ozavo-fake-asaas-"));
    const storePath = join(dir, "charges.json");
    try {
      const gateway = createFakeAsaasOverageGateway({
        filePath: storePath,
        clock: { now: () => new Date("2026-12-10T12:00:00Z") },
      });
      const request = {
        organizationId: "11111111-1111-4111-8111-111111111111",
        periodStart: "2026-11-10",
        periodEnd: "2026-12-10",
        idempotencyKey: "overage:11111111-1111-4111-8111-111111111111:2026-11-10:2026-12-10",
        overageMinutes: 12,
        priceCentsPerMinute: 150,
        amountCents: 1800,
        dueDate: "2026-12-15",
        description: "Excedente de franquia (2026-11-10 a 2026-12-10): 12 min",
      };

      const first = await gateway.createOverageCharge(request);
      const second = await gateway.createOverageCharge(request);

      expect(first.provider).toBe("asaas_fake");
      expect(second).toEqual(first);
      expect(gateway.listCharges()).toHaveLength(1);
      expect(fetchSpy).not.toHaveBeenCalled();

      const saved = JSON.parse(readFileSync(storePath, "utf8")) as Array<{ chargeId: string }>;
      expect(saved).toHaveLength(1);
      expect(saved[0]?.chargeId).toBe(first.chargeId);
    } finally {
      fetchSpy.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("sem chave de API usa o gateway falso e recusa instanciar o gateway real", () => {
    const resolved = resolveAsaasOverageGateway({ apiKey: null });
    expect(resolved.mode).toBe("fake");

    expect(() => createRealAsaasOverageGateway({ apiKey: "", environment: "sandbox" })).toThrow(/disabled|key/i);
    expect(() => createRealAsaasOverageGateway({ apiKey: "   ", environment: "production" })).toThrow(/disabled|key/i);
  });
});
