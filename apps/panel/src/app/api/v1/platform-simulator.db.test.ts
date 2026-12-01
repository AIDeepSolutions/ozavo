import { costPerMinuteFromInstallation, getInstallationCosts, withOrg, withSystem } from "@ozavo/core";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import * as core from "@ozavo/core";
import { SESSION_COOKIE, createSession } from "../../../server/context";
import { NOW, call, createOrganization, createUser, openSession, startPanel } from "../../../../test/kit";
import { PUT as saveFixedCosts } from "./platform/finops/fixed-costs/route";
import { PATCH as patchUser } from "./team/users/[id]/route";
import { POST as simulate } from "./platform/simulator/route";

/**
 * O simulador de venda é da plataforma. Nosso custo e a margem só chegam ao papel de plataforma admin; o operador (o comercial na frente do cliente) e qualquer empresa cliente nunca os recebem.
 */
const panel = startPanel();
let platformAdmin: string;
let platformOperator: string;
let clientOwner: string;
let platform: string;
let demo: string;
const demoCookies: Record<string, string> = {};
let platformAdminId: string;
const body = { callsPerMonth: 100, averageMinutes: 2, currentMonthlySpendCents: 400_000, setupFeeCents: 300_000 };

beforeAll(async () => {
  platform = await createOrganization(panel.app, "plataforma do simulador");
  await withSystem(panel.app, (q) => q.exec("update organizations set platform = true where id = $1", [platform]));
  const admin = await createUser(panel.app, platform, "admin");
  platformAdmin = admin.cookie;
  platformAdminId = admin.id;
  platformOperator = (await createUser(panel.app, platform, "operator")).cookie;
  demo = await createOrganization(panel.app, "demo sintética do simulador");
  for (const role of ["owner", "admin", "operator"] as const) demoCookies[role] = (await createUser(panel.app, demo, role)).cookie;
  const client = await createOrganization(panel.app, "cliente do simulador");
  clientOwner = (await createUser(panel.app, client, "owner")).cookie;
});
afterAll(() => panel.close());

describe("simulador de venda", () => {
  it.each(["owner", "admin", "operator"])("demo %s recebe só cliente e não consulta custo", async (role) => {
    vi.stubEnv("SALES_SIMULATOR_DEMO_ORGANIZATION_ID", demo);
    const costs = vi.spyOn(core, "getInstallationCosts");
    onTestFinished(() => { vi.unstubAllEnvs(); costs.mockRestore(); });
    const result = await call(simulate, { method: "POST", cookie: demoCookies[role], body });
    expect(result).toMatchObject({ status: 200, data: { simulation: { minutesPerMonth: 200 }, internal: null } });
    expect(JSON.stringify(result.data)).not.toMatch(/cost|margin/i);
    expect(costs).not.toHaveBeenCalled();
    expect(await call(saveFixedCosts, { method: "PUT", cookie: demoCookies[role], body: { month: "2031-05-01", vpsCents: 100, asaasCents: 0 } })).toMatchObject({ status: 403 });
    expect(await call(simulate, { method: "POST", cookie: clientOwner, body })).toMatchObject({ status: 403, code: "platform_only" });
  });

  it.each([undefined, "", "inválido"])("configuração %s não libera demo", async (value) => {
    vi.stubEnv("SALES_SIMULATOR_DEMO_ORGANIZATION_ID", value);
    onTestFinished(() => { vi.unstubAllEnvs(); });
    expect(await call(simulate, { method: "POST", cookie: demoCookies.owner, body })).toMatchObject({ status: 403, code: "platform_only" });
  });

  it("ID da plataforma configurado como demo nunca consulta custo", async () => {
    vi.stubEnv("SALES_SIMULATOR_DEMO_ORGANIZATION_ID", platform);
    const costs = vi.spyOn(core, "getInstallationCosts");
    onTestFinished(() => { vi.unstubAllEnvs(); costs.mockRestore(); });
    expect(await call(simulate, { method: "POST", cookie: platformAdmin, body })).toMatchObject({ status: 200, data: { internal: null } });
    expect(costs).not.toHaveBeenCalled();
  });

  it("administrador da plataforma recebe a vista do cliente e a interna", async () => {
    const result = await call(simulate, { method: "POST", cookie: platformAdmin, body });
    expect(result.status).toBe(200);
    expect(result.data).toMatchObject({
      simulation: { minutesPerMonth: 200, recommended: "starter", customer: { monthlyCents: 49_700 } },
      internal: { cost: { basis: "installation_month" } },
    });
  });

  it("integração com o custo real: custo por minuto = custo do último mês fechado ÷ minutos falados", async () => {
    // Mês só deste teste: chamadas, extrato e custos fixos de outros arquivos não entram no rateio.
    const at = new Date("2031-05-15T12:00:00.000Z");
    panel.clock.at = at;
    onTestFinished(() => {
      panel.clock.at = NOW;
    });
    // A sessão criada no relógio da suíte venceu no mês do teste: abre outra.
    const cookie = `${SESSION_COOKIE}=${await withOrg(panel.app, platform, (q) => createSession(q, { id: platformAdminId, organizationId: platform }, at))}`;
    expect((await call(saveFixedCosts, { method: "PUT", cookie, body: { month: "2031-04-01", vpsCents: 15_000, asaasCents: 800 } })).status).toBe(200);
    const closed = new Date("2031-04-30T23:59:59.999Z");
    const before = costPerMinuteFromInstallation(await getInstallationCosts(panel.app, platform, closed), at).consumedMinutes;
    await withOrg(panel.app, platform, async (q) => {
      await q.exec("insert into operation_settings (organization_id, usd_brl_rate, updated_at) values ($1, 5.5, $2) on conflict (organization_id) do update set usd_brl_rate = 5.5", [platform, at]);
      await q.exec(
        "insert into calls (organization_id, direction, channel, status, started_at, answered_at, ended_at) values ($1, 'inbound', 'web', 'completed', $2, $2, $3)",
        [platform, new Date("2031-04-10T10:00:00.000Z"), new Date("2031-04-10T10:10:00.000Z")],
      );
    });

    // S9 no mês corrente: não deve contaminar o rateio fechado.
    expect((await call(saveFixedCosts, { method: "PUT", cookie, body: { month: "2031-05-01", vpsCents: 22_248, asaasCents: 0 } })).status).toBe(200);
    await withOrg(panel.app, platform, (q) => q.exec(
      "insert into calls (organization_id, direction, channel, status, started_at, answered_at, ended_at) values ($1, 'inbound', 'web', 'completed', $2, $2, $3)",
      [platform, new Date("2031-05-10T10:00:00Z"), new Date("2031-05-10T10:05:00Z")],
    ));
    const result = await call(simulate, { method: "POST", cookie, body });
    expect(result.status).toBe(200);
    const internal = (result.data as { internal: { cost: { centsPerMinute: number | null; month: string; missing: string[]; consumedMinutes: number }; costCents: number | null } }).internal;
    const expected = costPerMinuteFromInstallation(await getInstallationCosts(panel.app, platform, closed), at);
    expect(internal.cost).toEqual(expected);
    expect(internal.cost).toMatchObject({ month: "2031-04-01", provisional: false });
    // A chamada de 10 min entra na base do rateio (diferença: o banco de teste pode ser reaproveitado).
    expect(internal.cost.consumedMinutes - before).toBe(10);
    // VPS, Asaas, provedores (com cotação) e minutos foram informados: não faltam.
    expect(internal.cost.missing.filter((gap) => ["vps", "asaas", "providers", "minutes"].includes(gap))).toEqual([]);
    expect(internal.costCents).toBe(expected.centsPerMinute === null ? null : Math.round(200 * expected.centsPerMinute));
  });

  it("operador da plataforma recebe só a vista do cliente: sem custo nem margem na resposta", async () => {
    const result = await call(simulate, { method: "POST", cookie: platformOperator, body });
    expect(result.status).toBe(200);
    expect((result.data as { internal: unknown }).internal).toBeNull();
    expect(JSON.stringify(result.data)).not.toMatch(/cost|margin/i);
  });

  it.each([
    ["owner", null], ["admin", null], ["owner", "support"], ["admin", "support"],
  ] as const)("%s com papel de plataforma %s recebe só cliente e não consulta custo", async (role, platformRole) => {
    const person = await createUser(panel.app, platform, role, platformRole);
    const costs = vi.spyOn(core, "getInstallationCosts");
    onTestFinished(() => { costs.mockRestore(); });
    expect(await call(simulate, { method: "POST", cookie: person.cookie, body })).toMatchObject({ status: 200, data: { internal: null } });
    expect(costs).not.toHaveBeenCalled();
  });

  it("rebaixar, promover, desativar e reativar não devolve custo nem margem em nova sessão", async () => {
    const person = await createUser(panel.app, platform, "admin", "admin");
    const change = (body: object) => call(patchUser, { method: "PATCH", cookie: platformAdmin, params: { id: person.id }, body });
    expect(await call(simulate, { method: "POST", cookie: person.cookie, body })).toMatchObject({ status: 200, data: { internal: { cost: { basis: "installation_month" } } } });
    expect((await change({ role: "operator" })).status).toBe(200);
    expect(await call(simulate, { method: "POST", cookie: person.cookie, body })).toMatchObject({ status: 200, data: { internal: null } });
    expect((await change({ role: "admin" })).status).toBe(200);
    expect(await call(simulate, { method: "POST", cookie: person.cookie, body })).toMatchObject({ status: 200, data: { internal: null } });
    // Reconstitui uma concessão pelo sistema para testar a revogação por desativação também.
    await withSystem(panel.app, (q) => q.exec("update users set platform_role = 'admin' where id = $1", [person.id]));
    expect((await change({ disabled: true })).status).toBe(200);
    expect((await call(simulate, { method: "POST", cookie: person.cookie, body })).status).toBe(401);
    expect((await change({ disabled: false })).status).toBe(200);
    const cookie = await openSession(panel.app, platform, person.id);
    const costs = vi.spyOn(core, "getInstallationCosts");
    onTestFinished(() => { costs.mockRestore(); });
    const result = await call(simulate, { method: "POST", cookie, body });
    expect(result).toMatchObject({ status: 200, data: { internal: null } });
    expect(JSON.stringify(result.data)).not.toMatch(/cost|margin/i);
    expect(costs).not.toHaveBeenCalled();
  });

  it("empresa cliente é recusada, mesmo sendo dona", async () => {
    expect(await call(simulate, { method: "POST", cookie: clientOwner, body })).toMatchObject({ status: 403, code: "platform_only" });
  });

  it("entrada inválida é recusada", async () => {
    expect(await call(simulate, { method: "POST", cookie: platformAdmin, body: { callsPerMonth: 0, averageMinutes: 2 } })).toMatchObject({ status: 400, code: "validation_error" });
  });
});
