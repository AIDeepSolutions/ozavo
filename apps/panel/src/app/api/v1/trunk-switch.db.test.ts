// A chave de acionamento da linha (t921): nasce desligada, ligar e desligar é um ato com ator na
// linha do tempo, e a Telera (linha já ligada) não é tocada.
import { withOrg } from "@ozavo/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, createOrganization, createUser, startPanel } from "../../../../test/kit";
import { POST as checkTrunk } from "./trunks/[id]/check/route";
import { GET as listTrunks, POST as createTrunk } from "./trunks/route";
import { PATCH as patchTrunk } from "./trunks/[id]/route";

const panel = startPanel();
let org: string;
let owner: { id: string; cookie: string };

beforeAll(async () => {
  org = await createOrganization(panel.app, "trunk-switch");
  owner = await createUser(panel.app, org, "owner");
});
afterAll(() => panel.close());

const stored = <T>(sql: string, params: unknown[] = []) => withOrg(panel.app, org, (q) => q.one<Record<string, T>>(sql, params));
const events = () => withOrg(panel.app, org, (q) => q.many<{ actor_user_id: string | null; payload: { trunkId: string; enabled: boolean; previous: boolean | null } }>("select actor_user_id, payload from organization_events where kind = 'trunk_activation_changed' order by id"));
const body = { name: "Linha nova", host: "sip.linha-nova.example.test", username: "5531", password: "senha-inventada", authMode: "register" } as const;

describe("chave da linha", () => {
  it("a linha criada pela tela nasce desligada, sem evento, e a lista diz que está desligada", async () => {
    const created = await call(createTrunk, { method: "POST", cookie: owner.cookie, body });
    expect(created.data).toMatchObject({ enabled: false });
    const id = (created.data as { id: string }).id;
    expect(await stored("select enabled from trunks where id = $1", [id])).toEqual({ enabled: false });
    expect((await call(listTrunks, { cookie: owner.cookie })).data).toContainEqual(expect.objectContaining({ id, enabled: false }));
    expect((await events()).filter((event) => event.payload.trunkId === id)).toEqual([]);
  });

  it("ligar e desligar gravam o evento com o ator; salvar outro campo não grava nada", async () => {
    const id = ((await call(createTrunk, { method: "POST", cookie: owner.cookie, body: { ...body, name: "Chave" } })).data as { id: string }).id;
    const patch = (patchBody: unknown) => call(patchTrunk, { method: "PATCH", cookie: owner.cookie, params: { id }, body: patchBody });
    expect((await patch({ enabled: true })).data).toMatchObject({ enabled: true });
    expect((await patch({ name: "Chave 2" })).status).toBe(200);
    expect((await patch({ enabled: false })).data).toMatchObject({ enabled: false, status: "off" });
    expect((await patch({ enabled: false })).status).toBe(200);
    const mine = (await events()).filter((event) => event.payload.trunkId === id);
    expect(mine).toEqual([
      { actor_user_id: owner.id, payload: expect.objectContaining({ enabled: true, previous: false, name: "Chave" }) },
      { actor_user_id: owner.id, payload: expect.objectContaining({ enabled: false, previous: true, name: "Chave 2" }) },
    ]);
  });

  it("criar já ligada grava o evento; quem não configura não liga", async () => {
    const id = ((await call(createTrunk, { method: "POST", cookie: owner.cookie, body: { ...body, name: "Ligada", enabled: true } })).data as { id: string }).id;
    expect((await events()).filter((event) => event.payload.trunkId === id)).toEqual([{ actor_user_id: owner.id, payload: expect.objectContaining({ enabled: true, previous: null }) }]);
    const operator = await createUser(panel.app, org, "operator");
    const refused = await call(patchTrunk, { method: "PATCH", cookie: operator.cookie, params: { id }, body: { enabled: false } });
    expect([refused.status, refused.code]).toEqual([403, "forbidden"]);
    expect(await stored("select enabled from trunks where id = $1", [id])).toEqual({ enabled: true });
  });

  it("testar uma linha desligada não a liga e não manda nada à telefonia", async () => {
    const id = ((await call(createTrunk, { method: "POST", cookie: owner.cookie, body: { ...body, name: "Parada" } })).data as { id: string }).id;
    const checked = await call(checkTrunk, { method: "POST", cookie: owner.cookie, params: { id } });
    expect(checked.data).toMatchObject({ status: "off", steps: [{ status: "skipped" }, { status: "skipped" }, { status: "skipped" }] });
    expect(await stored("select enabled from trunks where id = $1", [id])).toEqual({ enabled: false });
  });

  it("outra empresa não liga nem desliga a linha desta: 404, chave e eventos inalterados", async () => {
    const id = ((await call(createTrunk, { method: "POST", cookie: owner.cookie, body: { ...body, name: "Alheia" } })).data as { id: string }).id;
    const otherOrg = await createOrganization(panel.app, "trunk-switch-outra");
    const intruder = await createUser(panel.app, otherOrg, "owner");
    const foreignEvents = () => withOrg(panel.app, otherOrg, (q) => q.many("select 1 from organization_events where kind = 'trunk_activation_changed'"));
    const before = await events();
    for (const enabled of [true, false]) {
      const refused = await call(patchTrunk, { method: "PATCH", cookie: intruder.cookie, params: { id }, body: { enabled } });
      expect([refused.status, refused.code]).toEqual([404, "not_found"]);
      expect(await stored("select enabled from trunks where id = $1", [id])).toEqual({ enabled: false });
    }
    // Ligada pela dona, a outra empresa também não desliga.
    expect((await call(patchTrunk, { method: "PATCH", cookie: owner.cookie, params: { id }, body: { enabled: true } })).status).toBe(200);
    const refused = await call(patchTrunk, { method: "PATCH", cookie: intruder.cookie, params: { id }, body: { enabled: false } });
    expect([refused.status, refused.code]).toEqual([404, "not_found"]);
    expect(await stored("select enabled from trunks where id = $1", [id])).toEqual({ enabled: true });
    expect((await events()).length).toBe(before.length + 1);
    expect(await foreignEvents()).toEqual([]);
    expect((await call(checkTrunk, { method: "POST", cookie: intruder.cookie, params: { id } })).status).toBe(404);
  });
});
