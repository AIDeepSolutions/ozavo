import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { COLLECTION_CSV_COLUMNS, COLLECTION_DISCLAIMER_VERSION, withOrg } from "@ozavo/core";
import { NOW, call, createOrganization, createUser, startPanel } from "../../../../test/kit";
import { GET as overview, PUT as settings } from "./collection/route";
import { POST as importCsv } from "./collection/import/route";
import { POST as preview } from "./collection/preview/route";
import { POST as record } from "./collection/debts/[id]/route";
import { POST as closeTask } from "./collection/tasks/[id]/route";
import { GET as indicators } from "./collection/indicators/route";
import { POST as erase } from "./privacy/erasure/route";
import { POST as erasePreview } from "./privacy/erasure/preview/route";
import { POST as exportData } from "./privacy/export/route";
import { PUT as putSetting } from "./settings/[key]/route";

const panel = startPanel();
let owner: string; let admin: string; let operator: string; let outsider: string; let org: string;
let finance: string; let profiles: Record<"manager" | "attendant" | "auditor" | "commercial", string>;
const PHONE = "+5531999990210";
const csv = `${COLLECTION_CSV_COLUMNS.join(",")}\nT-1,Pessoa fictícia,${PHONE},2026-02-20,100.00,aberto,https://pay.example.com/t1,${NOW.toISOString()}`;
const accept = { enabled: true, accept: true, disclaimerVersion: COLLECTION_DISCLAIMER_VERSION };
beforeAll(async () => {
  org = await createOrganization(panel.app, "Collection API");
  owner = (await createUser(panel.app, org, "owner")).cookie;
  admin = (await createUser(panel.app, org, "admin")).cookie;
  operator = (await createUser(panel.app, org, "operator")).cookie;
  outsider = (await createUser(panel.app, await createOrganization(panel.app, "Other school"), "owner")).cookie;
  finance = (await createUser(panel.app, org, "finance")).cookie;
  profiles = {
    manager: (await createUser(panel.app, org, "manager")).cookie, attendant: (await createUser(panel.app, org, "attendant")).cookie,
    auditor: (await createUser(panel.app, org, "auditor")).cookie, commercial: (await createUser(panel.app, org, "commercial")).cookie,
  };
});
afterAll(() => panel.close());

describe("collection API", () => {
  it("allows owner and admin only, and stays off until accepted", async () => {
    expect((await call(overview)).status).toBe(401);
    for (const [route, method] of [[overview, "GET"], [settings, "PUT"], [importCsv, "POST"], [preview, "POST"], [indicators, "GET"]] as const) {
      expect((await call(route, { method, cookie: operator, ...(method === "GET" ? {} : { body: route === settings ? accept : route === importCsv ? { csv } : undefined }) })).status).toBe(403);
    }
    expect((await call(overview, { cookie: owner })).data).toMatchObject({ settings: { enabled: false }, debts: [], tasks: [] });
    expect((await call(importCsv, { method: "POST", cookie: owner, body: { csv, confirm: true } })).status).toBe(409);
    const refused = await call(settings, { method: "PUT", cookie: owner, body: { enabled: true } });
    expect(refused.status).toBe(409); expect(refused.text).toContain("acceptance_required");
    expect((await call(settings, { method: "PUT", cookie: admin, body: accept })).status).toBe(200);
  });

  it("walks import, preview, record and indicators without leaving the installation, isolated per company", async () => {
    expect((await call(importCsv, { method: "POST", cookie: owner, body: { csv } })).text).toContain('"status":"new"');
    expect((await call(importCsv, { method: "POST", cookie: owner, body: { csv, confirm: true } })).data).toMatchObject({ created: 1 });
    const plan = await call(preview, { method: "POST", cookie: owner });
    expect(plan.status).toBe(200); expect(plan.text).toContain("identity_check"); expect(plan.text).not.toContain("pay.example.com"); expect(plan.text).not.toContain("10000");
    const id = (await withOrg(panel.app, org, (q) => q.one<{ id: string }>("select id from collection_debts")))!.id;
    expect((await call(record, { method: "POST", cookie: operator, params: { id }, body: { kind: "dispute" } })).status).toBe(403);
    expect((await call(record, { method: "POST", cookie: owner, params: { id }, body: { kind: "dispute" } })).status).toBe(200);
    const task = (await withOrg(panel.app, org, (q) => q.one<{ id: string }>("select id from collection_tasks")))!.id;
    expect((await call(indicators, { cookie: owner, query: "?from=2026-02-01&until=2026-03-31" })).status).toBe(200);
    expect((await call(indicators, { cookie: owner, query: "?from=bad" })).status).toBe(400);
    expect((await call(settings, { method: "PUT", cookie: outsider, body: accept })).status).toBe(200);
    expect((await call(overview, { cookie: outsider })).data).toMatchObject({ debts: [], tasks: [] });
    expect((await call(record, { method: "POST", cookie: outsider, params: { id }, body: { kind: "dispute" } })).status).toBe(404);
    expect((await call(closeTask, { method: "POST", cookie: outsider, params: { id: task }, body: { release: true } })).status).toBe(404);
    // Nenhuma rota do módulo falou com o processo de voz nem com nada de fora.
    expect(panel.voice.requests).toEqual([]);
  });

  it("lets finance read overview and indicators only after the profile is enabled, and never operate (RF-11)", async () => {
    const period = "?from=2026-02-01&until=2026-03-31";
    const id = (await withOrg(panel.app, org, (q) => q.one<{ id: string }>("select id from collection_debts")))!.id;
    const task = (await withOrg(panel.app, org, (q) => q.one<{ id: string }>("select id from collection_tasks")))!.id;
    // Perfil ainda não habilitado: 403 com o código próprio, nas duas leituras.
    for (const [route, query] of [[overview, undefined], [indicators, period]] as const) {
      const refused = await call(route, { cookie: finance, query });
      expect(refused.status).toBe(403); expect(refused.code).toBe("profile_disabled");
    }
    expect((await call(putSetting, { method: "PUT", cookie: owner, params: { key: "profile.finance_enabled" }, body: { value: true } })).status).toBe(200);
    const seen = await call(overview, { cookie: finance });
    expect(seen.status).toBe(200); expect(seen.data).toMatchObject({ settings: { enabled: true }, debts: [{ id }] });
    // RF-17: a contestação "vai ao financeiro". A tarefa aberta pela contestação chega à visão dele (t837).
    expect(seen.data).toMatchObject({ tasks: [{ id: task, debtId: id, reason: "contested" }] });
    // Quem só vê não recebe telefone, link de pagamento nem o flag de não-ligar (M1, t859); dono e admin seguem recebendo.
    expect(JSON.stringify(seen.data)).not.toContain(PHONE); expect(JSON.stringify(seen.data)).not.toContain("pay.example.com");
    expect(Object.keys((seen.data as { debts: object[] }).debts[0]!)).not.toContain("excluded");
    for (const cookie of [owner, admin]) expect((await call(overview, { cookie })).data).toMatchObject({ debts: [{ id, phone: PHONE, link: "https://pay.example.com/t1", excluded: false }] });
    expect((await call(indicators, { cookie: finance, query: period })).status).toBe(200);
    // Operar continua só com dono e administrador, mesmo habilitado.
    const writes = [
      [settings, "PUT", { body: { enabled: false } }], [importCsv, "POST", { body: { csv } }], [importCsv, "POST", { body: { csv, confirm: true } }],
      [preview, "POST", {}], [record, "POST", { params: { id }, body: { kind: "dispute" } }], [closeTask, "POST", { params: { id: task }, body: { release: true } }],
    ] as const;
    for (const [route, method, extra] of writes) {
      const refused = await call(route, { method, cookie: finance, ...extra });
      expect(refused.status).toBe(403); expect(refused.code).toBe("forbidden");
    }
    // Os outros perfis da escola não veem nem operam, com o financeiro habilitado ou não.
    for (const cookie of Object.values(profiles)) {
      expect((await call(overview, { cookie })).status).toBe(403);
      expect((await call(indicators, { cookie, query: period })).status).toBe(403);
      for (const [route, method, extra] of writes) expect((await call(route, { method, cookie, ...extra })).status).toBe(403);
    }
    expect((await call(overview, { cookie: operator })).status).toBe(403);
    // Nada mudou com as tentativas: o módulo segue ligado e a tarefa aberta.
    expect((await call(overview, { cookie: admin })).data).toMatchObject({ settings: { enabled: true } });
    expect(await withOrg(panel.app, org, (q) => q.one<{ n: number }>("select count(*)::int as n from collection_tasks where id = $1 and closed_at is null", [task]))).toEqual({ n: 1 });
    // Desligar o perfil fecha a porta de novo.
    expect((await call(putSetting, { method: "PUT", cookie: owner, params: { key: "profile.finance_enabled" }, body: { value: false } })).status).toBe(200);
    expect((await call(overview, { cookie: finance })).code).toBe("profile_disabled");
    expect(panel.voice.requests).toEqual([]);
  });

  it("exports and erases the debts of the data subject", async () => {
    const exported = await call(exportData, { method: "POST", cookie: owner, body: { phone: PHONE } });
    expect(exported.data).toMatchObject({ counts: { debts: 1 } }); expect(exported.text).toContain("collection_debt");
    expect((await call(erasePreview, { method: "POST", cookie: owner, body: { phone: PHONE } })).data).toMatchObject({ debts: 1 });
    expect((await call(erase, { method: "POST", cookie: owner, body: { phone: PHONE } })).data).toMatchObject({ debts: 1 });
    expect(await withOrg(panel.app, org, (q) => q.many("select * from collection_debts"))).toEqual([]);
  });

  it("deletes the debts when the module is turned off and records it in the privacy history (t826)", async () => {
    expect((await call(importCsv, { method: "POST", cookie: owner, body: { csv, confirm: true } })).data).toMatchObject({ created: 1 });
    const off = await call(settings, { method: "PUT", cookie: admin, body: { enabled: false } });
    expect(off.status).toBe(200); expect(off.data).toMatchObject({ enabled: false, discardedDebts: 1 });
    expect(await withOrg(panel.app, org, (q) => q.one("select (select count(*)::int from collection_debts) as debts, (select count(*)::int from collection_events) as events, (select count(*)::int from collection_tasks) as tasks"))).toEqual({ debts: 0, events: 0, tasks: 0 });
    expect(await withOrg(panel.app, org, (q) => q.many("select payload, actor_user_id is not null as actor from organization_events where kind = 'collection_data_discarded'"))).toEqual([{ payload: { debts: 1 }, actor: true }]);
    // Desligar de novo, já vazio, não repete o registro. O módulo de outra empresa segue como estava.
    expect((await call(settings, { method: "PUT", cookie: owner, body: { enabled: false } })).data).toMatchObject({ discardedDebts: 0 });
    expect(await withOrg(panel.app, org, (q) => q.one("select count(*)::int as n from organization_events where kind = 'collection_data_discarded'"))).toEqual({ n: 1 });
    expect((await call(overview, { cookie: outsider })).data).toMatchObject({ settings: { enabled: true } });
    expect(panel.voice.requests).toEqual([]);
  });
});
