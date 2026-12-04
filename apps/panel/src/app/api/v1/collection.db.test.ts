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

const panel = startPanel();
let owner: string; let admin: string; let operator: string; let outsider: string; let org: string;
const PHONE = "+5531999990210";
const csv = `${COLLECTION_CSV_COLUMNS.join(",")}\nT-1,Pessoa fictícia,${PHONE},2026-02-20,100.00,aberto,https://pay.example.com/t1,${NOW.toISOString()}`;
const accept = { enabled: true, accept: true, disclaimerVersion: COLLECTION_DISCLAIMER_VERSION };
beforeAll(async () => {
  org = await createOrganization(panel.app, "Collection API");
  owner = (await createUser(panel.app, org, "owner")).cookie;
  admin = (await createUser(panel.app, org, "admin")).cookie;
  operator = (await createUser(panel.app, org, "operator")).cookie;
  outsider = (await createUser(panel.app, await createOrganization(panel.app, "Other school"), "owner")).cookie;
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

  it("exports and erases the debts of the data subject", async () => {
    const exported = await call(exportData, { method: "POST", cookie: owner, body: { phone: PHONE } });
    expect(exported.data).toMatchObject({ counts: { debts: 1 } }); expect(exported.text).toContain("collection_debt");
    expect((await call(erasePreview, { method: "POST", cookie: owner, body: { phone: PHONE } })).data).toMatchObject({ debts: 1 });
    expect((await call(erase, { method: "POST", cookie: owner, body: { phone: PHONE } })).data).toMatchObject({ debts: 1 });
    expect(await withOrg(panel.app, org, (q) => q.many("select * from collection_debts"))).toEqual([]);
  });
});
