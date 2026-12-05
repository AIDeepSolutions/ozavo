import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { localDay, setPlanSubscription, withOrg } from "@ozavo/core";
import { call, createOrganization, createUser, startPanel } from "../../../../test/kit";
import { GET as overview, POST as create, PUT as settings } from "./campaigns/route";
import { GET as detail, PUT as update } from "./campaigns/[id]/route";
import { POST as preview } from "./campaigns/[id]/preview/route";
import { POST as approve } from "./campaigns/[id]/approve/route";
import { POST as schedule } from "./campaigns/[id]/schedule/route";
import { POST as run } from "./campaigns/run/route";
import { POST as pause } from "./campaigns/pause/route";
import { POST as optOut } from "./campaigns/opt-out/route";
import { POST as simulate } from "./campaigns/items/[id]/route";
import { POST as erase } from "./privacy/erasure/route";
import { POST as exportData } from "./privacy/export/route";

const panel = startPanel();
let org: string; let other: string;
let owner: string; let admin: string; let manager: string; let operator: string; let attendant: string; let finance: string; let auditor: string; let commercial: string; let outsider: string;
const PHONE = "+5531999990801";
const OTHER_PHONE = "+5531999990802";
const draft = { name: "Visita perdida — março", playbook: "missed_visit" };

beforeAll(async () => {
  org = await createOrganization(panel.app, "Campaigns school");
  other = await createOrganization(panel.app, "Other campaigns school");
  owner = (await createUser(panel.app, org, "owner")).cookie;
  admin = (await createUser(panel.app, org, "admin")).cookie;
  manager = (await createUser(panel.app, org, "manager")).cookie;
  operator = (await createUser(panel.app, org, "operator")).cookie;
  attendant = (await createUser(panel.app, org, "attendant")).cookie;
  finance = (await createUser(panel.app, org, "finance")).cookie;
  auditor = (await createUser(panel.app, org, "auditor")).cookie;
  commercial = (await createUser(panel.app, org, "commercial")).cookie;
  outsider = (await createUser(panel.app, other, "owner")).cookie;
  await withOrg(panel.app, org, async (q) => {
    for (const phone of [PHONE, OTHER_PHONE]) {
      const contact = await q.one<{ id: string }>("insert into funnel_contacts (organization_id, name, phone_e164, source, contact_basis, created_at) values ($1,'Responsável Fictício',$2,'csv','consent',$3) returning id", [org, phone, panel.clock.at]);
      await q.exec("insert into funnel_opportunities (organization_id, contact_id, stage, source, created_at, updated_at) values ($1,$2,'no_show','csv',$3,$3)", [org, contact!.id, panel.clock.at]);
    }
  });
});
afterAll(() => panel.close());

describe("campaigns (RF-06) routes, test mode", () => {
  it("is off by default: creating is refused and nothing is stored", async () => {
    expect((await call(overview, { cookie: owner })).data).toMatchObject({ settings: { enabled: false, paused: false }, campaigns: [] });
    const refused = await call(create, { method: "POST", cookie: owner, body: draft });
    expect([refused.status, refused.code]).toEqual([409, "module_disabled"]);
    expect((await call(settings, { method: "PUT", cookie: owner, body: { enabled: true } })).data).toMatchObject({ enabled: true, maxTouchesPerPeriod: 2, periodDays: 7 });
  });

  it("only owner and admin operate; the manager sees and approves; every other role is 403", async () => {
    expect((await call(overview)).status).toBe(401);
    for (const cookie of [operator, attendant, finance, auditor, commercial]) {
      expect((await call(overview, { cookie })).status).toBe(403);
      expect((await call(create, { method: "POST", cookie, body: draft })).status).toBe(403);
      expect((await call(settings, { method: "PUT", cookie, body: { enabled: false } })).status).toBe(403);
      expect((await call(pause, { method: "POST", cookie, body: { paused: true } })).status).toBe(403);
      expect((await call(run, { method: "POST", cookie })).status).toBe(403);
      expect((await call(optOut, { method: "POST", cookie, body: { phone: PHONE } })).status).toBe(403);
    }
    expect((await call(overview, { cookie: manager })).status).toBe(200);
    for (const [handler, body] of [[create, draft], [settings, { enabled: true }], [pause, { paused: true }], [optOut, { phone: PHONE }]] as const) {
      expect((await call(handler, { method: handler === settings ? "PUT" : "POST", cookie: manager, body })).status).toBe(403);
    }
    expect((await call(run, { method: "POST", cookie: manager })).status).toBe(403);
  });

  it("draft → preview → approval → schedule → simulated run, with approval by the manager and 403 for the others", async () => {
    const created = await call(create, { method: "POST", cookie: admin, body: draft });
    expect(created.data).toMatchObject({ status: "draft", playbook: "missed_visit", channel: "text" });
    const id = (created.data as { id: string }).id;
    const params = { id };
    // Fora de ordem: agendar sem aprovação e aprovar sem prévia são recusados.
    expect((await call(schedule, { method: "POST", cookie: owner, params, body: {} })).code).toBe("approval_required");
    expect((await call(approve, { method: "POST", cookie: manager, params })).code).toBe("preview_required");
    const shown = await call(preview, { method: "POST", cookie: admin, params });
    expect((shown.data as { included: { phone: string; reason: string }[] }).included.map((r) => [r.phone, r.reason]).sort()).toEqual([[PHONE, "stage:no_show"], [OTHER_PHONE, "stage:no_show"]].sort());
    expect((await call(preview, { method: "POST", cookie: manager, params })).status).toBe(403);
    for (const cookie of [operator, attendant, finance, auditor, commercial]) expect((await call(approve, { method: "POST", cookie, params })).status).toBe(403);
    // Outra escola: com o módulo dela desligado, 409; ligado, a campanha daqui simplesmente não existe.
    expect((await call(approve, { method: "POST", cookie: outsider, params })).code).toBe("module_disabled");
    await call(settings, { method: "PUT", cookie: outsider, body: { enabled: true } });
    expect((await call(approve, { method: "POST", cookie: outsider, params })).status).toBe(404);
    expect((await call(preview, { method: "POST", cookie: outsider, params })).status).toBe(404);
    expect((await call(approve, { method: "POST", cookie: manager, params })).data).toMatchObject({ status: "approved" });
    expect((await call(schedule, { method: "POST", cookie: manager, params, body: {} })).status).toBe(403);
    expect((await call(schedule, { method: "POST", cookie: owner, params, body: {} })).data).toMatchObject({ status: "scheduled" });
    // Plano de escola com franquia mínima (2 textos, 2 envios): o run simulado é o único alimentador do contador.
    await withOrg(panel.app, org, async (q) => {
      const { day } = await localDay(q, panel.clock.at);
      await setPlanSubscription(q, { plan: "essencial", overageRule: "pause_outbound", overagePriceCentsPerMinute: 0 }, panel.clock.at, day);
      await q.exec("update plan_subscriptions set included_text_credits = 2, included_sends = 2 where organization_id = $1", [org]);
    });
    expect((await call(run, { method: "POST", cookie: owner })).data).toEqual({ paused: false, sent: 2, textSent: 2, deferred: 0, cancelled: 0, stopped: 0 });
    // O alerta de 80% e 100% nasce pela rota, por métrica, uma vez só.
    expect(await withOrg(panel.app, org, (q) => q.many("select metric, threshold from plan_message_usage_alerts order by metric, threshold"))).toEqual([
      { metric: "sends", threshold: 80 }, { metric: "sends", threshold: 100 }, { metric: "text_credits", threshold: 80 }, { metric: "text_credits", threshold: 100 },
    ]);
    expect(await withOrg(panel.app, org, (q) => q.many("select payload->>'metric' as metric, payload->>'threshold' as threshold from organization_events where kind = 'plan_usage_alert' order by 1, 2"))).toHaveLength(4);
    const items = (await call(detail, { cookie: manager, params })).data as { items: { id: string; phone: string; status: string }[] };
    expect(items.items.map((i) => i.status)).toEqual(["sent", "sent"]);
    expect((await call(detail, { cookie: outsider, params })).status).toBe(404);
    const item = items.items.find((i) => i.phone === OTHER_PHONE)!;
    expect((await call(simulate, { method: "POST", cookie: owner, params: { id: item.id }, body: { event: "enrolled" } })).code).toBe("invalid_outcome");
    expect((await call(simulate, { method: "POST", cookie: owner, params: { id: item.id }, body: { event: "rescheduled" } })).data).toEqual({ status: "stopped", stopReason: "rescheduled" });
    // Nada saiu: o processo de voz não recebeu pedido algum.
    expect(panel.voice.requests).toEqual([]);
  });

  it("rejects params about a child or the family's income, and editing drops the approval", async () => {
    const bad = await call(create, { method: "POST", cookie: owner, body: { name: "Vagas", playbook: "grade_vacancy", params: { grade: "1º ano", conditions: "ok", child: "Criança Fictícia" } } });
    expect(bad.status).toBe(400);
    const id = ((await call(create, { method: "POST", cookie: owner, body: { name: "Pós-visita", playbook: "post_visit" } })).data as { id: string }).id;
    expect((await call(update, { method: "PUT", cookie: owner, params: { id }, body: { name: "Pós-visita 2", playbook: "post_visit" } })).data).toMatchObject({ status: "draft" });
    expect((await call(update, { method: "PUT", cookie: manager, params: { id }, body: { name: "x", playbook: "post_visit" } })).status).toBe(403);
  });

  it("global pause and opt-out through the panel", async () => {
    expect((await call(pause, { method: "POST", cookie: owner, body: { paused: true } })).data).toMatchObject({ paused: true });
    expect((await call(run, { method: "POST", cookie: owner })).data).toMatchObject({ paused: true, sent: 0 });
    expect((await call(pause, { method: "POST", cookie: owner, body: { paused: false } })).data).toMatchObject({ paused: false });
    expect((await call(optOut, { method: "POST", cookie: owner, body: { phone: "(31) 99999-0801" } })).data).toMatchObject({ cancelled: 1 });
    // Número que não é contato: o pedido não se perde, entra em do_not_call.
    expect((await call(optOut, { method: "POST", cookie: owner, body: { phone: "+5531999990899" } })).data).toEqual({ contactId: null, cancelled: 0 });
    const listed = await withOrg(panel.app, org, (q) => q.many<{ e164: string }>("select e164 from do_not_call where e164 in ($1, '+5531999990899') order by e164", [PHONE]));
    expect(listed.map((r) => r.e164)).toEqual([PHONE, "+5531999990899"]);
    const flag = await withOrg(panel.app, org, (q) => q.one<{ optedOut: boolean }>(`select opted_out as "optedOut" from funnel_contacts where phone_e164 = $1`, [PHONE]));
    expect(flag).toEqual({ optedOut: true });
  });

  it("exports and erases the campaign items of the data subject", async () => {
    const exported = await call(exportData, { method: "POST", cookie: owner, body: { phone: PHONE } });
    const lines = ((exported.data as { content: string }).content).trim().split("\n").map((l) => JSON.parse(l) as { type: string; campaigns?: unknown[] });
    expect(lines.find((l) => l.type === "funnel_contact")?.campaigns).toEqual([expect.objectContaining({
      campaign: "Visita perdida — março", playbook: "missed_visit", status: "cancelled", stopReason: "opt_out", attempts: 1,
      // O opt-out veio pela recepção, não como retorno do toque: o toque fica sem retorno.
      touches: [expect.objectContaining({ channel: "text", simulated: true, result: null })],
    })]);
    expect((await call(erase, { method: "POST", cookie: owner, body: { phone: PHONE } })).data).toMatchObject({ contacts: 1 });
    const left = await withOrg(panel.app, org, async (q) => ({
      items: Number((await q.one<{ n: string }>("select count(*) as n from campaign_items i join funnel_contacts c on c.id = i.contact_id where c.phone_e164 = $1", [PHONE]))?.n),
      orphanTouches: Number((await q.one<{ n: string }>("select count(*) as n from campaign_touches t where not exists (select 1 from funnel_contacts c where c.id = t.contact_id)"))?.n),
      allItems: Number((await q.one<{ n: string }>("select count(*) as n from campaign_items"))?.n),
    }));
    expect(left).toEqual({ items: 0, orphanTouches: 0, allItems: 1 });
    expect((await call(exportData, { method: "POST", cookie: owner, body: { phone: PHONE } })).text).not.toContain("Visita perdida");
  });
});
