import { afterAll, describe, expect, it } from "vitest";
import { countCallerData, eraseCaller } from "../src/erasures";
import { captureLead, saveLeadSettings } from "../src/leads";
import { withOrg, withSystem } from "../src/with-org";
import { createOrganization, openTestDbs } from "./helpers";

const { app, owner } = openTestDbs();
afterAll(async () => { await app.close(); await owner.close(); });
const at = new Date("2026-03-01T15:00:00Z");
const PHONE = "+5531999990400";

async function school(label: string): Promise<{ org: string; user: string }> {
  const org = await createOrganization(app, label);
  const user = (await withOrg(app, org, (q) => q.one<{ id: string }>("insert into users (organization_id, email, name, password_hash, role) values ($1, $2, 'Dona', 'x', 'owner') returning id", [org, `${label.replace(/\W/g, "")}-${org}@example.test`])))!.id;
  await withOrg(app, org, (q) => saveLeadSettings(q, { enabled: true, noticeVersion: "v1", noticeText: "Aviso fictício." }, user, at));
  return { org, user };
}

describe("erase_funnel_contact", () => {
  it("removes the contact with opportunities, stage history, captures and replies, only in the company of the transaction", async () => {
    const a = await school("Leads erase A");
    const b = await school("Leads erase B");
    for (const s of [a, b]) {
      await withOrg(app, s.org, async (q) => {
        await captureLead(q, { channel: "api", confirmedBy: "integrator", payload: { name: "Pessoa Fictícia", phone: PHONE, unit: "Centro" }, source: "test", utm: {}, contactBasis: "consent" }, at);
        const opp = await q.one<{ id: string }>("select id from funnel_opportunities");
        // Histórico de etapa vindo do funil (t767): só a função do banco o apaga.
        await q.exec("insert into funnel_stage_events (organization_id, opportunity_id, actor_user_id, at, from_stage, to_stage) values ($1,$2,$3,$4,'new','contacted')", [s.org, opp!.id, s.user, at]);
      });
    }
    // A aplicação não apaga o histórico por conta própria.
    await expect(withOrg(app, a.org, (q) => q.exec("delete from funnel_stage_events"))).rejects.toMatchObject({ code: "42501" });
    expect(await withOrg(app, a.org, (q) => countCallerData(q, { dir: "/nonexistent", phoneE164: PHONE }))).toMatchObject({ contacts: 1 });
    expect(await withOrg(app, a.org, (q) => eraseCaller(q, { dir: "/nonexistent", phoneE164: PHONE, now: at }))).toMatchObject({ contacts: 1 });
    const left = (org: string) => withOrg(app, org, async (q) => Object.fromEntries(await Promise.all(
      ["funnel_contacts", "funnel_opportunities", "funnel_stage_events", "lead_captures", "lead_responses"].map(async (t) => [t, Number((await q.one<{ n: string }>(`select count(*) as n from ${t}`))?.n)] as const))));
    expect(await left(a.org)).toEqual({ funnel_contacts: 0, funnel_opportunities: 0, funnel_stage_events: 0, lead_captures: 0, lead_responses: 0 });
    expect(await left(b.org)).toEqual({ funnel_contacts: 1, funnel_opportunities: 1, funnel_stage_events: 1, lead_captures: 1, lead_responses: 1 });
    // Fora de uma organização a função recusa, em vez de alcançar todas.
    await expect(withSystem(app, (q) => q.one("select erase_funnel_contact($1)", [PHONE]))).rejects.toThrow(/withOrg/);
  });
});
