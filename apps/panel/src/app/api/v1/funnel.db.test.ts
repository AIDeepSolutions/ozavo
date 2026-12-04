import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrg } from "@ozavo/core";
import { NOW, call, createOrganization, createUser, startPanel } from "../../../../test/kit";
import { POST as importCsv } from "./funnel/import/route";
import { GET as report } from "./funnel/route";
import { POST as stage } from "./funnel/[id]/stage/route";
import { GET as events } from "./funnel/[id]/events/route";
const panel = startPanel();
let owner: string; let operator: string; let outsider: string; let org: string; let id: string;
const csv = "nome,telefone,email,identificador,origem,estagio,interesse,ultimo_contato,base_contato,situacao,motivo_perda\nFictícia,31999990000,,,site,new,curso,,consentimento,active,";
beforeAll(async () => {
 org = await createOrganization(panel.app,"Funnel API");
 owner = (await createUser(panel.app,org,"owner")).cookie;
 operator = (await createUser(panel.app,org,"operator")).cookie;
 outsider = (await createUser(panel.app,await createOrganization(panel.app,"Other school"),"owner")).cookie;
});
afterAll(() => panel.close());
describe("funnel authenticated API", () => {
 it("requires a session and prevents operators from importing", async () => {
  expect((await call(report)).status).toBe(401);
  expect((await call(importCsv,{method:"POST",cookie:operator,body:{csv}})).status).toBe(403);
 });
 it("previews without writing, confirms, reimports and exposes filtered indicators plus CSV", async () => {
  const preview = await call(importCsv,{method:"POST",cookie:owner,body:{csv}});
  expect(preview.status).toBe(200); expect(preview.text).toContain('"status":"ready"');
  expect(await withOrg(panel.app,org,q => q.many("select * from funnel_contacts"))).toEqual([]);
  const first = await call(importCsv,{method:"POST",cookie:owner,body:{csv,confirm:true,unit:"Centro",period:"2027"}});
  expect(first.status).toBe(200); expect(first.data).toMatchObject({imported:1,replay:false});
  expect((await call(importCsv,{method:"POST",cookie:owner,body:{csv,confirm:true,unit:"Centro",period:"2027"}})).data).toMatchObject({imported:1,replay:true});
  const result = await call(report,{cookie:owner,query:"?from=2026-03-01&until=2026-03-01&source=site"});
  expect(result.status).toBe(200); expect(result.data).toMatchObject({contacts:1,enrolled:0});
  expect(result.text).toContain('Centro'); expect(result.text).toContain('"csv":');
  id = (await withOrg(panel.app,org,q => q.one<{id:string}>("select id from funnel_opportunities")))!.id;
  expect((await call(report,{cookie:owner,query:"?from=bad"})).status).toBe(400);
  expect((await call(report,{cookie:owner,query:"?from=2026-04-01&until=2026-03-01"})).status).toBe(400);
 });
 it("allows an operator to move steps and inspect audit; refuses jumps and other tenants", async () => {
  expect((await call(stage,{method:"POST",cookie:operator,params:{id},body:{stage:"enrolled"}})).status).toBe(409);
  expect((await call(stage,{method:"POST",cookie:operator,params:{id},body:{stage:"contacted"}})).status).toBe(200);
  const history = await call(events,{cookie:owner,params:{id}});
  expect(history.status).toBe(200); expect(history.text).toContain(NOW.toISOString()); expect(history.text).toContain('Test operator');
  expect((await call(stage,{method:"POST",cookie:outsider,params:{id},body:{stage:"qualified"}})).status).toBe(404);
  expect((await call(events,{cookie:outsider,params:{id}})).data).toEqual([]);
  expect((await call(report,{cookie:outsider})).data).toMatchObject({contacts:0,items:[]});
 });
 it("returns a validation error without leaking malformed CSV contents", async () => {
  const bad = await call(importCsv,{method:"POST",cookie:owner,body:{csv:'private example'}});
  expect(bad.status).toBe(400); expect(bad.text).not.toContain('private example');
 });
});
