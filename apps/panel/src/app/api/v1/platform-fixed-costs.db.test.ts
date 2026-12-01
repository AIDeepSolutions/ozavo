import { getInstallationCosts, withOrg, withSystem } from "@ozavo/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, createOrganization, createUser, startPanel } from "../../../../test/kit";
import { GET as ownFinops } from "./finops/route";
import { GET as platformFinops } from "./platform/finops/route";
import { PATCH as numberFee } from "./phone-numbers/[id]/route";
import { GET as numbers } from "./phone-numbers/route";
import { PUT as save } from "./platform/finops/fixed-costs/route";

const panel = startPanel();
let platform: string;
let admin: string;
let operator: string;
let customer: string;
let customerOwner: string;
const body = { month: "2026-03-01", vpsCents: 12345, asaasCents: 678 };
beforeAll(async () => {
  platform = await createOrganization(panel.app, "plataforma custos fixos");
  await withSystem(panel.app, (q) => q.exec("update organizations set platform = true where id = $1", [platform]));
  admin = (await createUser(panel.app, platform, "admin")).cookie;
  operator = (await createUser(panel.app, platform, "operator")).cookie;
  customer = await createOrganization(panel.app, "cliente custos fixos");
  customerOwner = (await createUser(panel.app, customer, "owner")).cookie;
});
afterAll(() => panel.close());

describe("custos fixos só na plataforma", () => {
  it("grava pela rota, lê no FinOps da plataforma, registra autor e preserva mês", async () => {
    expect((await call(save, { method: "PUT", cookie: admin, body })).status).toBe(200);
    const result = await call(platformFinops, { cookie: admin });
    expect(result.status).toBe(200);
    expect(result.data).toMatchObject({ installation: body });
    expect(await withOrg(panel.app, platform, (q) => q.one("select payload from organization_events where kind = 'operation_settings_changed' order by id desc limit 1"))).toMatchObject({ payload: { platformFixedCosts: body } });
    expect((await call(save, { method: "PUT", cookie: admin, body: { ...body, month: "2026-04-01", vpsCents: 900 } })).status).toBe(200);
    expect(await getInstallationCosts(panel.app, platform, panel.clock.at)).toMatchObject(body);
  });

  it("cliente e operador não leem nem alteram; RLS oculta a linha da plataforma", async () => {
    for (const cookie of [customerOwner, operator]) {
      expect((await call(platformFinops, { cookie })).status).toBe(403);
      expect((await call(save, { method: "PUT", cookie, body })).status).toBe(403);
    }
    expect(await withOrg(panel.app, customer, (q) => q.many("select * from platform_fixed_costs"))).toEqual([]);
    const own = await call(ownFinops, { cookie: customerOwner });
    expect(own.status).toBe(200);
    expect(own.text).not.toContain("vpsCents");
    expect(own.text).not.toContain("asaasCents");
    await expect(getInstallationCosts(panel.app, customer, panel.clock.at)).rejects.toMatchObject({ code: "platform_only" });
  });

  it("configura a mensalidade específica do número pela rota da tela", async () => {
    const id = await withOrg(panel.app, customer, async (q) => {
      const trunk = await q.one<{ id: string }>("insert into trunks (organization_id, name, host, auth_mode) values ($1, 'Teste', 'sip.example.test', 'ip') returning id", [customer]);
      const number = await q.one<{ id: string }>("insert into phone_numbers (organization_id, trunk_id, e164) values ($1, $2, '+5531900000001') returning id", [customer, trunk!.id]);
      return number!.id;
    });
    expect(await call(numberFee, { method: "PATCH", cookie: customerOwner, params: { id }, body: { monthlyFeeBrl: 10.99 } })).toMatchObject({ status: 200, data: { monthlyFeeBrl: 10.99 } });
    expect((await call(numbers, { cookie: customerOwner })).data).toEqual(expect.arrayContaining([expect.objectContaining({ id, monthlyFeeBrl: 10.99 })]));
    expect((await call(numberFee, { method: "PATCH", cookie: admin, params: { id }, body: { monthlyFeeBrl: 20 } })).status).toBe(404);
  });

  it("vazio permanece nulo, zero explícito não vira ausente, entrada negativa é recusada", async () => {
    expect((await call(save, { method: "PUT", cookie: admin, body: { ...body, vpsCents: -1 } })).status).toBe(400);
    expect((await call(save, { method: "PUT", cookie: admin, body: { ...body, vpsCents: null, asaasCents: 0 } })).status).toBe(200);
    expect(await getInstallationCosts(panel.app, platform, panel.clock.at)).toMatchObject({ vpsCents: null, asaasCents: 0, totalCents: null, costPerMinuteCents: null });
  });
});
