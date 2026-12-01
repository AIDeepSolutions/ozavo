import { withSystem } from "@ozavo/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, createOrganization, createUser, startPanel } from "../../../../test/kit";
import { POST as simulate } from "./platform/simulator/route";

/**
 * O simulador de venda é da plataforma. Nosso custo e a margem só chegam a dono ou administrador
 * dela; o operador (o comercial na frente do cliente) e qualquer empresa cliente nunca os recebem.
 */
const panel = startPanel();
let platformAdmin: string;
let platformOperator: string;
let clientOwner: string;
const body = { callsPerMonth: 100, averageMinutes: 2, currentMonthlySpendCents: 400_000, setupFeeCents: 300_000 };

beforeAll(async () => {
  const platform = await createOrganization(panel.app, "plataforma do simulador");
  await withSystem(panel.app, (q) => q.exec("update organizations set platform = true where id = $1", [platform]));
  platformAdmin = (await createUser(panel.app, platform, "admin")).cookie;
  platformOperator = (await createUser(panel.app, platform, "operator")).cookie;
  const client = await createOrganization(panel.app, "cliente do simulador");
  clientOwner = (await createUser(panel.app, client, "owner")).cookie;
});
afterAll(() => panel.close());

describe("simulador de venda", () => {
  it("administrador da plataforma recebe a vista do cliente e a interna", async () => {
    const result = await call(simulate, { method: "POST", cookie: platformAdmin, body });
    expect(result.status).toBe(200);
    expect(result.data).toMatchObject({
      simulation: { minutesPerMonth: 200, recommended: "starter", customer: { monthlyCents: 49_700 } },
      internal: { cost: { centsPerMinute: null, basis: "not_informed" }, costCents: null, marginCents: null },
    });
  });

  it("operador da plataforma recebe só a vista do cliente: sem custo nem margem na resposta", async () => {
    const result = await call(simulate, { method: "POST", cookie: platformOperator, body });
    expect(result.status).toBe(200);
    expect((result.data as { internal: unknown }).internal).toBeNull();
    expect(JSON.stringify(result.data)).not.toMatch(/cost|margin/i);
  });

  it("empresa cliente é recusada, mesmo sendo dona", async () => {
    expect(await call(simulate, { method: "POST", cookie: clientOwner, body })).toMatchObject({ status: 403, code: "platform_only" });
  });

  it("entrada inválida é recusada", async () => {
    expect(await call(simulate, { method: "POST", cookie: platformAdmin, body: { callsPerMonth: 0, averageMinutes: 2 } })).toMatchObject({ status: 400, code: "validation_error" });
  });
});
