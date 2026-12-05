import { afterAll, describe, expect, it } from "vitest";
import {
  CAMPAIGN_PLAYBOOKS, CampaignError, approveCampaign, campaignDetail, createCampaign, optOutCampaignContact, previewCampaign, runCampaigns,
  saveCampaignSettings, scheduleCampaign, setCampaignPause, simulateCampaignEvent, updateCampaign, type CampaignInput, type CampaignSettingsInput,
} from "../src/campaigns";
import { countCallerData, eraseCaller } from "../src/erasures";
import { releaseHandoff, requestHandoff } from "../src/human-handoff";
import type { OrgQuery } from "../src/types";
import { withOrg } from "../src/with-org";
import { createOrganization, openTestDbs } from "./helpers";

const { app, owner } = openTestDbs();
afterAll(async () => { await app.close(); await owner.close(); });

// 12:00 em São Paulo (fuso padrão da janela), dentro da janela 09:00–18:00.
const T0 = new Date("2031-03-03T15:00:00Z");
const days = (n: number, from = T0): Date => new Date(from.getTime() + n * 86_400_000);

/** Contatos fictícios, um por situação do funil. O telefone é único por escola. */
const PEOPLE = {
  lead: { stage: "new", period: "" },
  qualified: { stage: "qualified", period: "1º ano" },
  noShow: { stage: "no_show", period: "" },
  visited: { stage: "visited", period: "" },
  enrolled: { stage: "enrolled", period: "" },
  lost: { stage: "lost", period: "" },
  referred: { stage: "new", period: "", source: "referral" },
  optedOut: { stage: "new", period: "", optedOut: true },
  blocked: { stage: "new", period: "", dnc: true },
} as const;
type Person = keyof typeof PEOPLE;
const phoneOf = (i: number): string => `+55319999907${String(i).padStart(2, "0")}`;

interface School { org: string; user: string; ids: Record<Person, string> }

async function school(label: string, settings: Partial<CampaignSettingsInput> = {}): Promise<School> {
  const org = await createOrganization(app, label);
  return withOrg(app, org, async (q) => {
    const user = (await q.one<{ id: string }>("insert into users (organization_id, email, name, password_hash, role) values ($1, $2, 'Dona', 'x', 'owner') returning id", [org, `dona-${org}@example.test`]))!.id;
    const ids = {} as Record<Person, string>;
    let i = 0;
    for (const [name, p] of Object.entries(PEOPLE) as [Person, (typeof PEOPLE)[Person]][]) {
      const phone = phoneOf(++i);
      const contact = (await q.one<{ id: string }>(
        "insert into funnel_contacts (organization_id, name, phone_e164, source, contact_basis, opted_out, created_at) values ($1,$2,$3,$4,'consent',$5,$6) returning id",
        [org, `Responsável ${name}`, phone, "source" in p ? p.source : "csv", "optedOut" in p, days(-30 + i)]))!.id;
      await q.exec("insert into funnel_opportunities (organization_id, contact_id, period, stage, source, created_at, updated_at) values ($1,$2,$3,$4,'csv',$5,$5)", [org, contact, p.period, p.stage, days(-30 + i)]);
      if ("dnc" in p) await q.exec("insert into do_not_call (organization_id, e164, reason) values ($1,$2,'pediu')", [org, phone]);
      ids[name] = contact;
    }
    await saveCampaignSettings(q, { enabled: true, ...settings }, user, T0);
    return { org, user, ids };
  });
}

const inOrg = <T>(s: School, fn: (q: OrgQuery) => Promise<T>): Promise<T> => withOrg(app, s.org, fn);
const codeOf = (promise: Promise<unknown>): Promise<string> => promise.then(() => "ok", (e: unknown) => (e instanceof CampaignError ? e.message : `unexpected: ${String(e)}`));
const nameOf = (s: School, id: string): Person => (Object.entries(s.ids).find(([, v]) => v === id)?.[0] ?? id) as Person;

/** Cria, confere que agendar/aprovar fora de ordem é recusado, faz a prévia, aprova, agenda e dispara. */
async function launch(s: School, input: CampaignInput, at = T0) {
  const campaign = await inOrg(s, (q) => createCampaign(q, input, s.user, at));
  expect(await codeOf(inOrg(s, (q) => scheduleCampaign(q, campaign.id, at)))).toBe("approval_required");
  expect(await codeOf(inOrg(s, (q) => approveCampaign(q, campaign.id, s.user, at)))).toBe("preview_required");
  const preview = await inOrg(s, (q) => previewCampaign(q, campaign.id, at));
  expect(await codeOf(inOrg(s, (q) => scheduleCampaign(q, campaign.id, at)))).toBe("approval_required");
  await inOrg(s, (q) => approveCampaign(q, campaign.id, s.user, at));
  await inOrg(s, (q) => scheduleCampaign(q, campaign.id, at));
  const run = await inOrg(s, (q) => runCampaigns(q, at));
  const detail = await inOrg(s, (q) => campaignDetail(q, campaign.id));
  return {
    id: campaign.id,
    run,
    detail,
    included: Object.fromEntries(preview.included.map((r) => [nameOf(s, r.contactId), r.reason])),
    excluded: Object.fromEntries(preview.excluded.map((r) => [nameOf(s, r.contactId), r.skipReason])),
    item: (who: Person) => detail.items.find((i) => i.contactId === s.ids[who])!,
  };
}

/** Uma saída de outro playbook é recusada; a própria encerra o item e, sem itens abertos, a campanha. */
async function stopsWith(s: School, launched: Awaited<ReturnType<typeof launch>>, who: Person, stop: string, foreign: string) {
  const item = launched.item(who);
  expect(await codeOf(inOrg(s, (q) => simulateCampaignEvent(q, item.id, foreign, T0)))).toBe("invalid_outcome");
  expect(await inOrg(s, (q) => simulateCampaignEvent(q, item.id, "delivered", T0))).toEqual({ status: "sent", stopReason: null });
  expect(await inOrg(s, (q) => simulateCampaignEvent(q, item.id, stop, T0))).toEqual({ status: "stopped", stopReason: stop });
}

describe("campaigns (RF-06), test mode: the 6 playbooks of the PDF", () => {
  it("human handoff (RF-04): a contact being attended by a person is not touched, and the item resumes after the return", async () => {
    const s = await school("Campanha com atendimento humano");
    const campaign = await inOrg(s, (q) => createCampaign(q, { name: "Retomar interesse", playbook: "historical_lead" }, s.user, T0));
    await inOrg(s, (q) => previewCampaign(q, campaign.id, T0));
    await inOrg(s, (q) => approveCampaign(q, campaign.id, s.user, T0));
    await inOrg(s, (q) => scheduleCampaign(q, campaign.id, T0));
    const handoff = await inOrg(s, (q) => requestHandoff(q, { phone: phoneOf(1), reason: "Pediu uma pessoa", summary: "Quer falar com a coordenação", requestedBy: "staff" }, T0, s.user));
    expect(await inOrg(s, (q) => runCampaigns(q, T0))).toMatchObject({ sent: 1 });
    const touched = async (who: Person) => (await inOrg(s, (q) => q.one<{ n: number }>("select count(*)::int as n from campaign_touches where contact_id = $1", [s.ids[who]])))!.n;
    expect([await touched("lead"), await touched("qualified")]).toEqual([0, 1]);
    await inOrg(s, (q) => releaseHandoff(q, "handoff" in handoff ? handoff.handoff.id : "", { userId: s.user, note: null, force: true }, T0));
    expect(await inOrg(s, (q) => runCampaigns(q, T0))).toMatchObject({ sent: 1 });
    expect(await touched("lead")).toBe(1);
  });

  it("module is off by default: nothing is created", async () => {
    const org = await createOrganization(app, "Campanhas desligadas");
    expect(await codeOf(withOrg(app, org, (q) => createCampaign(q, { name: "x", playbook: "missed_visit" }, "00000000-0000-4000-8000-000000000000", T0)))).toBe("module_disabled");
    expect(await codeOf(withOrg(app, org, (q) => runCampaigns(q, T0)))).toBe("module_disabled");
  });

  it("the table of the PDF: trigger, channel and exits per playbook", () => {
    expect(Object.keys(CAMPAIGN_PLAYBOOKS).sort()).toEqual(["grade_vacancy", "historical_lead", "missed_visit", "post_visit", "re_enrollment", "referral_event"]);
    expect(CAMPAIGN_PLAYBOOKS.historical_lead).toMatchObject({ channels: ["text", "call"], stops: ["replied", "visit_scheduled", "not_interested"] });
    expect(CAMPAIGN_PLAYBOOKS.missed_visit).toMatchObject({ stages: ["no_show"], stops: ["rescheduled", "declined", "human_task"] });
    expect(CAMPAIGN_PLAYBOOKS.post_visit).toMatchObject({ stages: ["visited"], stops: ["enrolled", "human_negotiation", "closed"] });
    expect(CAMPAIGN_PLAYBOOKS.referral_event).toMatchObject({ stages: ["enrolled"], stops: ["new_interest", "closed"] });
    expect(CAMPAIGN_PLAYBOOKS.grade_vacancy).toMatchObject({ stops: ["visit_scheduled", "interest_registered", "closed"] });
    expect(CAMPAIGN_PLAYBOOKS.re_enrollment).toMatchObject({ stages: null, stops: ["reenrolled", "leaving_intent", "referred_to_human"] });
  });

  it("historical lead: open funnel base, excludes opt-out, do-not-call and referral without voluntary interest; stops on reply", async () => {
    const s = await school("Playbook lead histórico");
    const c = await launch(s, { name: "Retomar interesse", playbook: "historical_lead" });
    expect(c.included).toEqual({ lead: "stage:new", qualified: "stage:qualified" });
    expect(c.excluded).toEqual({ referred: "no_voluntary_interest", optedOut: "opt_out", blocked: "do_not_call" });
    expect(c.run).toEqual({ paused: false, sent: 2, textSent: 2, deferred: 0, cancelled: 0, stopped: 0 });
    await stopsWith(s, c, "lead", "replied", "reenrolled");
    await stopsWith(s, c, "qualified", "not_interested", "rescheduled");
    expect((await inOrg(s, (q) => campaignDetail(q, c.id))).campaign.status).toBe("finished");
    // Ligar só com a política de saída ligada (regra de canal); os outros playbooks nem aceitam ligar.
    const call = await inOrg(s, (q) => createCampaign(q, { name: "Ligar", playbook: "historical_lead", channel: "call" }, s.user, T0));
    await inOrg(s, (q) => previewCampaign(q, call.id, T0));
    await inOrg(s, (q) => approveCampaign(q, call.id, s.user, T0));
    expect(await codeOf(inOrg(s, (q) => scheduleCampaign(q, call.id, T0)))).toBe("call_not_allowed");
    expect(await codeOf(inOrg(s, (q) => createCampaign(q, { name: "x", playbook: "missed_visit", channel: "call" }, s.user, T0)))).toBe("channel_not_allowed");
  });

  it("missed visit: only confirmed no-shows; stops on reschedule", async () => {
    const s = await school("Playbook visita perdida");
    const c = await launch(s, { name: "Novo horário", playbook: "missed_visit" });
    expect([c.included, c.excluded]).toEqual([{ noShow: "stage:no_show" }, {}]);
    expect(c.run.sent).toBe(1);
    await stopsWith(s, c, "noShow", "rescheduled", "enrolled");
  });

  it("post visit: visited without enrollment; stops on enrollment", async () => {
    const s = await school("Playbook pós-visita");
    const c = await launch(s, { name: "Objeções", playbook: "post_visit" });
    expect([c.included, c.excluded]).toEqual([{ visited: "stage:visited" }, {}]);
    await stopsWith(s, c, "visited", "enrolled", "replied");
  });

  it("referral / event: enrolled families get the link; never the referred person", async () => {
    const s = await school("Playbook indicação");
    expect(await codeOf(inOrg(s, (q) => createCampaign(q, { name: "Indique", playbook: "referral_event", params: { link: "http://inseguro.example" } }, s.user, T0)))).toMatch(/unexpected: .*ZodError|unexpected/);
    const c = await launch(s, { name: "Indique", playbook: "referral_event", params: { link: "https://escola.example/forms/abc", eventName: "Portas abertas" } });
    expect([c.included, c.excluded]).toEqual([{ enrolled: "stage:enrolled" }, {}]);
    await stopsWith(s, c, "enrolled", "new_interest", "replied");
  });

  it("grade vacancy: open base of the grade with approved conditions; stops on visit", async () => {
    const s = await school("Playbook vagas por série");
    const c = await launch(s, { name: "Vagas 1º ano", playbook: "grade_vacancy", params: { grade: "1º ano", conditions: "Condições aprovadas pela direção." } });
    expect([c.included, c.excluded]).toEqual([{ qualified: "stage:qualified" }, {}]);
    await stopsWith(s, c, "qualified", "visit_scheduled", "reenrolled");
  });

  it("re-enrollment: the pending list and the deadline given by the school; stops on re-enrollment; past the deadline it stops", async () => {
    const s = await school("Playbook rematrícula");
    const params = { deadline: "2031-03-20", contactIds: [] as string[] };
    params.contactIds = [s.ids.enrolled, s.ids.visited, s.ids.optedOut];
    const c = await launch(s, { name: "Rematrícula 2032", playbook: "re_enrollment", params });
    expect([c.included, c.excluded]).toEqual([{ visited: "pending_list", enrolled: "pending_list" }, { optedOut: "opt_out" }]);
    await stopsWith(s, c, "enrolled", "reenrolled", "replied");
    // Sem resposta: a cadência volta o item para a fila; depois do prazo, ele para sem disparo.
    await inOrg(s, (q) => simulateCampaignEvent(q, c.item("visited").id, "no_reply", T0));
    expect(await inOrg(s, (q) => runCampaigns(q, days(30)))).toMatchObject({ sent: 0, stopped: 1 });
    expect((await inOrg(s, (q) => campaignDetail(q, c.id))).items.find((i) => i.contactId === s.ids.visited)).toMatchObject({ status: "stopped", stopReason: "deadline_passed" });
    // Lista com contato que não existe nesta escola, e prévia depois do prazo, são recusadas.
    const unknown = await inOrg(s, (q) => createCampaign(q, { name: "x", playbook: "re_enrollment", params: { deadline: "2031-03-20", contactIds: ["00000000-0000-4000-8000-000000000000"] } }, s.user, T0));
    expect(await codeOf(inOrg(s, (q) => previewCampaign(q, unknown.id, T0)))).toBe("unknown_contacts");
    const late = await inOrg(s, (q) => createCampaign(q, { name: "x", playbook: "re_enrollment", params }, s.user, T0));
    expect(await codeOf(inOrg(s, (q) => previewCampaign(q, late.id, days(30))))).toBe("deadline_passed");
  });

  it("editing an approved campaign drops preview and approval; params never take child or socioeconomic data", async () => {
    const s = await school("Edição de campanha");
    const k = await inOrg(s, (q) => createCampaign(q, { name: "Objeções", playbook: "post_visit" }, s.user, T0));
    await inOrg(s, (q) => previewCampaign(q, k.id, T0));
    await inOrg(s, (q) => approveCampaign(q, k.id, s.user, T0));
    const edited = await inOrg(s, (q) => updateCampaign(q, k.id, { name: "Objeções v2", playbook: "post_visit" }, T0));
    expect(edited).toMatchObject({ status: "draft", approvedAt: null, previewedAt: null });
    expect(await codeOf(inOrg(s, (q) => scheduleCampaign(q, k.id, T0)))).toBe("approval_required");
    expect(await codeOf(inOrg(s, (q) => updateCampaign(q, k.id, { name: "x", playbook: "missed_visit" }, T0)))).toBe("playbook_immutable");
    for (const params of [{ grade: "1º ano", conditions: "ok", childName: "Criança" }, { grade: "1º ano", conditions: "ok", income: "baixa" }]) {
      expect(await codeOf(inOrg(s, (q) => createCampaign(q, { name: "x", playbook: "grade_vacancy", params } as CampaignInput, s.user, T0)))).toMatch(/^unexpected/);
    }
  });
});

describe("campaigns (RF-06): limits, dedupe, global pause and opt-out", () => {
  it("frequency limit per contact and period, across campaigns", async () => {
    const s = await school("Limite de frequência", { maxTouchesPerPeriod: 1, periodDays: 7 });
    const first = await launch(s, { name: "Objeções", playbook: "post_visit" });
    await inOrg(s, (q) => simulateCampaignEvent(q, first.item("visited").id, "closed", T0));
    // Mesmo contato, outra campanha, no mesmo período: espera o toque de antes sair da janela de 7 dias.
    const second = await launch(s, { name: "Rematrícula", playbook: "re_enrollment", params: { deadline: "2031-04-30", contactIds: [s.ids.visited] } }, days(1));
    expect(second.run).toMatchObject({ sent: 0, deferred: 1 });
    expect(second.item("visited")).toMatchObject({ status: "queued", dueAt: days(7) });
    expect(await inOrg(s, (q) => runCampaigns(q, days(6)))).toMatchObject({ sent: 0 });
    expect(await inOrg(s, (q) => runCampaigns(q, days(7)))).toMatchObject({ sent: 1 });
    // O limite conta por período, não para sempre: o primeiro toque saiu da janela e o segundo foi.
    expect(Number((await inOrg(s, (q) => q.one<{ n: string }>("select count(*) as n from campaign_touches where contact_id = $1", [s.ids.visited])))?.n)).toBe(2);
  });

  it("dedupe between campaigns: a contact in progress in one campaign is left out of the other", async () => {
    const s = await school("Deduplicação");
    const a = await inOrg(s, (q) => createCampaign(q, { name: "A", playbook: "historical_lead" }, s.user, T0));
    const b = await inOrg(s, (q) => createCampaign(q, { name: "B", playbook: "re_enrollment", params: { deadline: "2031-04-30", contactIds: [s.ids.lead, s.ids.enrolled] } }, s.user, T0));
    for (const k of [a, b]) {
      await inOrg(s, (q) => previewCampaign(q, k.id, T0));
      await inOrg(s, (q) => approveCampaign(q, k.id, s.user, T0));
    }
    await inOrg(s, (q) => scheduleCampaign(q, a.id, T0));
    // B foi pré-visualizada antes de A entrar na fila: no agendamento, o contato em andamento sai.
    await inOrg(s, (q) => scheduleCampaign(q, b.id, T0));
    const items = (await inOrg(s, (q) => campaignDetail(q, b.id))).items;
    expect(Object.fromEntries(items.map((i) => [nameOf(s, i.contactId), [i.status, i.skipReason]]))).toEqual({ lead: ["skipped", "other_campaign"], enrolled: ["queued", null] });
    // E uma prévia nova já mostra o motivo.
    const c = await inOrg(s, (q) => createCampaign(q, { name: "C", playbook: "re_enrollment", params: { deadline: "2031-04-30", contactIds: [s.ids.lead] } }, s.user, T0));
    expect((await inOrg(s, (q) => previewCampaign(q, c.id, T0))).excluded.map((r) => r.skipReason)).toEqual(["other_campaign"]);
    // O banco também barra: no máximo um item em andamento por contato.
    await expect(inOrg(s, (q) => q.exec("update campaign_items set status = 'queued', due_at = $2 where campaign_id = $1", [c.id, T0]))).rejects.toMatchObject({ code: "23505" });
  });

  it("global pause: nothing fires while paused; outside the allowed hours the item waits", async () => {
    const s = await school("Pausa global");
    const k = await inOrg(s, (q) => createCampaign(q, { name: "Visita perdida", playbook: "missed_visit" }, s.user, T0));
    await inOrg(s, (q) => previewCampaign(q, k.id, T0));
    await inOrg(s, (q) => approveCampaign(q, k.id, s.user, T0));
    await inOrg(s, (q) => scheduleCampaign(q, k.id, T0));
    expect(await inOrg(s, (q) => setCampaignPause(q, true, s.user, T0))).toMatchObject({ paused: true, pausedAt: T0 });
    expect(await inOrg(s, (q) => runCampaigns(q, T0))).toEqual({ paused: true, sent: 0, textSent: 0, deferred: 0, cancelled: 0, stopped: 0 });
    expect((await inOrg(s, (q) => campaignDetail(q, k.id))).items[0]).toMatchObject({ status: "queued", attempts: 0 });
    expect(await inOrg(s, (q) => setCampaignPause(q, false, s.user, T0))).toMatchObject({ paused: false, pausedAt: null });
    // 23:00 em São Paulo: fora da janela, o item vai para as 09:00 do dia seguinte (12:00Z).
    const night = new Date("2031-03-04T02:00:00Z");
    expect(await inOrg(s, (q) => runCampaigns(q, night))).toMatchObject({ sent: 0, deferred: 1 });
    expect((await inOrg(s, (q) => campaignDetail(q, k.id))).items[0]?.dueAt).toEqual(new Date("2031-03-04T12:00:00Z"));
    expect(await inOrg(s, (q) => runCampaigns(q, new Date("2031-03-04T12:00:00Z")))).toMatchObject({ sent: 1 });
  });

  it("cadence follows the attempt limit; errors and no reply retry after the interval", async () => {
    const s = await school("Cadência", { maxAttempts: 2, retryAfterDays: 2 });
    const c = await launch(s, { name: "Objeções", playbook: "post_visit" });
    const id = c.item("visited").id;
    expect(await inOrg(s, (q) => simulateCampaignEvent(q, id, "error", T0))).toEqual({ status: "queued", stopReason: null });
    expect(await inOrg(s, (q) => runCampaigns(q, days(1)))).toMatchObject({ sent: 0 });
    expect(await inOrg(s, (q) => runCampaigns(q, days(2)))).toMatchObject({ sent: 1 });
    expect(await inOrg(s, (q) => simulateCampaignEvent(q, id, "no_reply", days(2)))).toEqual({ status: "stopped", stopReason: "attempts_limit" });
    const touches = await inOrg(s, (q) => q.many<{ result: string; simulated: boolean }>("select result, simulated from campaign_touches where item_id = $1 order by at", [id]));
    expect(touches).toEqual([{ result: "error", simulated: true }, { result: "no_reply", simulated: true }]);
  });

  it("opt-out cancels the cadence in every campaign and persists: a new preview leaves the contact out", async () => {
    const s = await school("Opt-out");
    const a = await launch(s, { name: "Retomar", playbook: "historical_lead" });
    // A pessoa pede para sair na resposta: a cadência dela acaba aqui.
    await inOrg(s, (q) => simulateCampaignEvent(q, a.item("lead").id, "error", T0));
    expect(await inOrg(s, (q) => simulateCampaignEvent(q, a.item("lead").id, "opt_out", T0))).toEqual({ status: "cancelled", stopReason: "opt_out" });
    expect(await inOrg(s, (q) => runCampaigns(q, days(5)))).toMatchObject({ sent: 0 });
    // Opt-out pedido por outro canal (recepção): também cancela o que estava em andamento.
    expect(await inOrg(s, (q) => optOutCampaignContact(q, "(31) 99999-0702", T0))).toEqual({ contactId: s.ids.qualified, cancelled: 1 });
    const contacts = await inOrg(s, (q) => q.many<{ id: string }>("select id from funnel_contacts where opted_out order by created_at"));
    expect(contacts.map((r) => nameOf(s, r.id))).toEqual(["lead", "qualified", "optedOut"]);
    const again = await inOrg(s, (q) => createCampaign(q, { name: "De novo", playbook: "historical_lead" }, s.user, days(10)));
    const preview = await inOrg(s, (q) => previewCampaign(q, again.id, days(10)));
    expect(preview.included).toEqual([]);
    expect(Object.fromEntries(preview.excluded.map((r) => [nameOf(s, r.contactId), r.skipReason]))).toMatchObject({ lead: "opt_out", qualified: "opt_out" });
    expect(await codeOf(inOrg(s, (q) => approveCampaign(q, again.id, s.user, days(10))))).toBe("empty_preview");
  });

  it("opt-out also lands in do_not_call, the only list the real call and collection read; an unknown number is not lost", async () => {
    const s = await school("Opt-out DNC");
    const a = await launch(s, { name: "Retomar", playbook: "historical_lead" });
    const dnc = (phone: string) => inOrg(s, async (q) => (await q.one<{ n: number }>("select count(*)::int n from do_not_call where e164 = $1", [phone]))?.n);
    expect(await dnc(phoneOf(1))).toBe(0);
    // Pela resposta do toque (a própria pessoa pede para sair).
    await inOrg(s, (q) => simulateCampaignEvent(q, a.item("lead").id, "opt_out", T0));
    expect(await dnc(phoneOf(1))).toBe(1);
    // Pela recepção, contato conhecido.
    await inOrg(s, (q) => optOutCampaignContact(q, "(31) 99999-0702", T0));
    expect(await dnc(phoneOf(2))).toBe(1);
    // Número ainda desconhecido: sem 404, entra na lista, nada a cancelar; repetir não duplica nem falha.
    expect(await inOrg(s, (q) => optOutCampaignContact(q, "(31) 98888-0000", T0))).toEqual({ contactId: null, cancelled: 0 });
    expect(await inOrg(s, (q) => optOutCampaignContact(q, "(31) 98888-0000", T0))).toEqual({ contactId: null, cancelled: 0 });
    expect(await dnc("+5531988880000")).toBe(1);
    expect(await codeOf(inOrg(s, (q) => optOutCampaignContact(q, "abc", T0)))).toBe("invalid_phone");
  });

  it("the run guards on opted_out alone: a flagged contact with an item in the queue is cancelled, not sent", async () => {
    const s = await school("Opt-out marcado");
    const k = await inOrg(s, (q) => createCampaign(q, { name: "Retomar", playbook: "historical_lead" }, s.user, T0));
    await inOrg(s, (q) => previewCampaign(q, k.id, T0));
    await inOrg(s, (q) => approveCampaign(q, k.id, s.user, T0));
    await inOrg(s, (q) => scheduleCampaign(q, k.id, T0));
    // Marca direto, sem do_not_call e sem passar pelo opt-out da campanha.
    await inOrg(s, (q) => q.exec("update funnel_contacts set opted_out = true where id = $1", [s.ids.lead]));
    expect(await inOrg(s, (q) => q.one("select 1 from do_not_call where e164 = $1", [phoneOf(1)]))).toBeNull();
    const run = await inOrg(s, (q) => runCampaigns(q, T0));
    expect(run.cancelled).toBeGreaterThanOrEqual(1);
    const item = (await inOrg(s, (q) => campaignDetail(q, k.id))).items.find((i) => i.contactId === s.ids.lead)!;
    expect(item).toMatchObject({ status: "cancelled", stopReason: "opt_out" });
  });

  it("nothing leaves: no task, notification, call or follow-up; every touch is simulated", async () => {
    const s = await school("Nada envia");
    await launch(s, { name: "Retomar", playbook: "historical_lead" });
    const side = await inOrg(s, async (q) => {
      const counts: Record<string, number> = {};
      for (const t of ["tasks", "notifications", "calls", "follow_ups"]) counts[t] = Number((await q.one<{ n: string }>(`select count(*) as n from ${t}`))?.n);
      return counts;
    });
    expect(side).toEqual({ tasks: 0, notifications: 0, calls: 0, follow_ups: 0 });
    expect(await inOrg(s, (q) => q.many("select 1 from campaign_touches where not simulated"))).toEqual([]);
  });
});

describe("campaigns (RF-06): erasure of the data subject", () => {
  it("removes campaign items and touches with the contact, scrubs the pending list, only in the company of the transaction", async () => {
    const a = await school("Apagar campanhas A");
    const b = await school("Apagar campanhas B");
    for (const s of [a, b]) await launch(s, { name: "Rematrícula", playbook: "re_enrollment", params: { deadline: "2031-04-30", contactIds: [s.ids.enrolled, s.ids.visited] } });
    const phone = phoneOf(5); // enrolled
    expect(await withOrg(app, a.org, (q) => countCallerData(q, { dir: "/nonexistent", phoneE164: phone }))).toMatchObject({ contacts: 1 });
    expect(await withOrg(app, a.org, (q) => eraseCaller(q, { dir: "/nonexistent", phoneE164: phone, now: T0 }))).toMatchObject({ contacts: 1 });
    const left = (s: School) => inOrg(s, async (q) => ({
      items: Number((await q.one<{ n: string }>("select count(*) as n from campaign_items where contact_id = $1", [s.ids.enrolled]))?.n),
      touches: Number((await q.one<{ n: string }>("select count(*) as n from campaign_touches where contact_id = $1", [s.ids.enrolled]))?.n),
      list: (await q.one<{ ids: string[] }>("select params->'contactIds' as ids from campaigns"))?.ids,
    }));
    expect(await left(a)).toEqual({ items: 0, touches: 0, list: [a.ids.visited] });
    expect(await left(b)).toEqual({ items: 1, touches: 1, list: [b.ids.enrolled, b.ids.visited] });
  });
});
