import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { confirmFunnelImport, previewFunnelImport, transitionFunnel, funnelReport, FUNNEL_STAGES, canTransition } from "../src/funnel";
import { withOrg } from "../src/with-org";
import { createOrganization, openTestDbs } from "./helpers";
const { app,owner } = openTestDbs();
const at = new Date("2026-12-04T03:00:00Z");
const header = "nome,telefone,email,identificador,origem,estagio,interesse,ultimo_contato,base_contato,situacao,motivo_perda";
const row = (phone: string, stage = "new", situation = "active") => `Fictício,${phone},,id,site,${stage},curso,,consentimento,${situation},${stage === "lost" ? "preço" : ""}`;
let org: string; let otherOrg: string; let actor: string;
beforeAll(async () => {
  org = await createOrganization(app,"Funnel tests"); otherOrg = await createOrganization(app,"Other school"); actor = randomUUID();
  await withOrg(app,org,q => q.exec("insert into users (id,organization_id,name,email,password_hash,role) values ($1,$2,'Fictício',$3,'x','owner')",[actor,org,`${actor}@example.com`]));
});
afterAll(async () => { await app.close(); await owner.close(); });
async function imported(phone: string,stage = "new") {
  await withOrg(app,org,q => confirmFunnelImport(q,`${header}\n${row(phone,stage)}`,actor,at));
  return withOrg(app,org,async q => (await q.one<{id:string}>("select o.id from funnel_opportunities o join funnel_contacts c on c.id=o.contact_id where c.phone_e164=$1",[phone]))!.id);
}
describe("funnel import persistence", () => {
  it("previews invalid, duplicate file/base, opt-out and do-not-call, confirms and replays without duplicates", async () => {
    await imported("+5531999990100");
    await withOrg(app,org,q => q.exec("insert into do_not_call (organization_id,e164) values ($1,'+5531999990101')",[org]));
    const csv = `${header}\n${row("+5531999990100")}\n${row("+5531999990101")}\n${row("+5531999990102","new","opt_out")}\n${row("+5531999990103")}\n${row("31999990103")}\n${row("bad")}`;
    const preview = await withOrg(app,org,q => previewFunnelImport(q,csv));
    expect(preview.map(r => r.status)).toEqual(["duplicate_base","do_not_call","opt_out","ready","duplicate_file","invalid"]);
    const first = await withOrg(app,org,q => confirmFunnelImport(q,csv,actor,at));
    expect(first).toMatchObject({ imported: 1,rejected: 5,replay: false });
    const again = await withOrg(app,org,q => confirmFunnelImport(q,csv,actor,at));
    expect(again).toEqual({ ...first,replay: true });
    expect(await withOrg(app,org,q => q.one("select total,imported,rejected,actor_user_id,at from funnel_imports where id=$1",[first.id]))).toEqual({ total:6,imported:1,rejected:5,actor_user_id:actor,at });
    expect(await withOrg(app,org,q => q.one("select count(*)::int as n from funnel_contacts where phone_e164='+5531999990103'"))).toEqual({n:1});
    expect(await withOrg(app,org,q => q.one("select e164 from do_not_call where e164='+5531999990102'"))).not.toBeNull();
    const later = await withOrg(app,org,q => previewFunnelImport(q,`${header}\n${row("+5531999990102")}`));
    expect(later[0]?.status).toBe("do_not_call");
  });
  it("lets opt-out dominate an eligible duplicate and preserves existing protection", async () => {
    const csv = `${header}\n${row("+5531999990104")}\n${row("+5531999990104","opt_out","opt_out")}`;
    const preview = await withOrg(app,org,q => previewFunnelImport(q,csv));
    expect(preview.map(r => r.status)).toEqual(["opt_out","opt_out"]);
    expect(await withOrg(app,org,q => confirmFunnelImport(q,csv,actor,at))).toMatchObject({imported:0,rejected:2});
    const id = await imported("+5531999990105");
    await withOrg(app,org,q => confirmFunnelImport(q,`${header}\n${row("+5531999990105","opt_out","opt_out")}`,actor,at));
    await expect(withOrg(app,org,q => transitionFunnel(q,id,"contacted",actor,at,""))).rejects.toThrow("contact_excluded");
  });
  it("serializes concurrent reimports into one audited batch", async () => {
    const csv = `${header}\n${row("+5531999990106")}`;
    const results = await Promise.all([1,2].map(() => withOrg(app,org,q => confirmFunnelImport(q,csv,actor,at))));
    expect(results[0]?.id).toBe(results[1]?.id);
    expect(results.filter(r => r.replay)).toHaveLength(1);
  });
  it("rolls back the whole batch if the author does not belong to the organization", async () => {
    const csv = `${header}\n${row("+5531999990107")}`;
    await expect(withOrg(app,otherOrg,q => confirmFunnelImport(q,csv,actor,at))).rejects.toMatchObject({code:"23503"});
    expect(await withOrg(app,otherOrg,q => q.many("select * from funnel_imports"))).toEqual([]);
  });
});
describe("funnel state persistence and indicators", () => {
  it("checks every valid/invalid state pair and records actor, timestamp and prior/new stage", async () => {
    let n = 200;
    for (const from of FUNNEL_STAGES) for (const to of FUNNEL_STAGES) {
      if (from === "opt_out") continue;
      const id = await imported(`+553199999${String(n++).padStart(4,"0")}`,from);
      const change = () => withOrg(app,org,q => transitionFunnel(q,id,to,actor,at,"test reason"));
      if (canTransition(from,to)) {
        await change();
        const events = await withOrg(app,org,q => q.many("select actor_user_id,at,from_stage,to_stage from funnel_stage_events where opportunity_id=$1 order by event_no",[id]));
        expect(events).toHaveLength(2);
        expect(events[1]).toEqual({actor_user_id:actor,at,from_stage:from,to_stage:to});
      } else await expect(change()).rejects.toThrow("invalid_transition");
    }
  });
  it("reverses only the latest event with justification, keeps immutable audit and counts enrollment once", async () => {
    const id = await imported("+5531999990900","negotiating");
    await withOrg(app,org,q => transitionFunnel(q,id,"enrolled",actor,at,"school confirmed"));
    const event = await withOrg(app,org,q => q.one<{id:string}>("select id from funnel_stage_events where opportunity_id=$1 order by event_no desc limit 1",[id]));
    await expect(withOrg(app,org,q => transitionFunnel(q,id,"negotiating",actor,at,"",event!.id))).rejects.toThrow("invalid_reversal");
    await withOrg(app,org,q => transitionFunnel(q,id,"negotiating",actor,at,"Correction",event!.id));
    await expect(withOrg(app,org,q => transitionFunnel(q,id,"negotiating",actor,at,"stale",event!.id))).rejects.toThrow("invalid_reversal");
    await withOrg(app,org,q => transitionFunnel(q,id,"enrolled",actor,at,"school reconfirmed"));
    const report = await withOrg(app,org,q => funnelReport(q,{from:"2026-12-04",until:"2026-12-04",source:"site"}));
    expect(report.items.filter(o => o.id===id && o.stage==="enrolled")).toHaveLength(1);
    expect(await withOrg(app,org,q => q.one("select count(distinct opportunity_id)::int as n from funnel_stage_events where opportunity_id=$1 and to_stage='enrolled'",[id]))).toEqual({n:1});
    await expect(withOrg(app,org,q => q.exec("update funnel_stage_events set reason='rewrite' where id=$1",[event!.id]))).rejects.toMatchObject({code:"42501"});
    expect((await withOrg(app,org,q => funnelReport(q,{from:"2026-12-05"}))).items).toEqual([]);
    expect((await withOrg(app,org,q => funnelReport(q,{source:"missing"}))).items).toEqual([]);
    expect(report.csv).toContain('"Fictício"');
  });
  it("filtra os indicadores por campanha e unidade sem misturar organizações", async () => {
    const id = await imported("+5531999990999");
    await withOrg(app, org, q => q.exec("update funnel_opportunities set campaign = 'matriculas-2027', unit = 'Centro' where id = $1", [id]));
    expect((await withOrg(app, org, q => funnelReport(q, { campaign: "matriculas-2027", unit: "Centro" }))).items.map(item => item.id)).toEqual([id]);
    expect((await withOrg(app, org, q => funnelReport(q, { campaign: "outra" }))).items).toEqual([]);
    expect((await withOrg(app, otherOrg, q => funnelReport(q, { campaign: "matriculas-2027" }))).items).toEqual([]);
  });
  it("rejects foreign contacts and events even when the opportunity belongs to the caller", async () => {
    const foreignId = await imported("+5531999990902");
    const foreignContact = await withOrg(app,org,q => q.one<{contact_id:string}>("select contact_id from funnel_opportunities where id=$1",[foreignId]));
    await expect(withOrg(app,otherOrg,q => q.exec("insert into funnel_opportunities (organization_id,contact_id,source,created_at,updated_at) values ($1,$2,'test',$3,$3)",[otherOrg,foreignContact!.contact_id,at]))).rejects.toMatchObject({code:"23503"});
    await expect(withOrg(app,otherOrg,q => q.exec("insert into funnel_stage_events (organization_id,opportunity_id,actor_user_id,at,to_stage) values ($1,$2,$3,$4,'new')",[otherOrg,foreignId,actor,at]))).rejects.toMatchObject({code:"23503"});
  });
  it("makes opt-out persistent, refuses loss without reason and prevents cross-tenant references", async () => {
    const id = await imported("+5531999990901");
    await expect(withOrg(app,org,q => transitionFunnel(q,id,"lost",actor,at,""))).rejects.toThrow("loss_reason_required");
    await expect(withOrg(app,otherOrg,q => transitionFunnel(q,id,"contacted",actor,at,""))).rejects.toThrow("not_found");
    await withOrg(app,org,q => transitionFunnel(q,id,"opt_out",actor,at,"requested"));
    const event = await withOrg(app,org,q => q.one<{id:string}>("select id from funnel_stage_events where opportunity_id=$1 order by event_no desc limit 1",[id]));
    await expect(withOrg(app,org,q => transitionFunnel(q,id,"new",actor,at,"undo",event!.id))).rejects.toThrow("invalid_reversal");
    expect(await withOrg(app,org,q => q.one("select opted_out from funnel_contacts where phone_e164='+5531999990901'"))).toEqual({opted_out:true});
    expect(await withOrg(app,otherOrg,q => q.many("select * from funnel_stage_events where opportunity_id=$1",[id]))).toEqual([]);
  });
});
