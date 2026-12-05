import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrg } from "@ozavo/core";
import { NOW, call, createOrganization, createUser, startPanel } from "../../../../test/kit";
import { POST as createKey } from "./api-keys/route";
import { GET as overview, PUT as settings } from "./leads/route";
import { POST as retry } from "./leads/captures/retry/route";
import { POST as closeResponse } from "./leads/responses/[id]/route";
import { GET as formGet, POST as formPost } from "./forms/[slug]/route";
import { POST as confirmPost } from "./forms/confirm/[token]/route";
import { POST as hook } from "./hooks/[slug]/route";
import { POST as erase } from "./privacy/erasure/route";
import { POST as erasePreview } from "./privacy/erasure/preview/route";
import { POST as exportData } from "./privacy/export/route";

const panel = startPanel();
let org: string; let other: string;
let owner: string; let admin: string; let manager: string; let operator: string; let attendant: string; let finance: string; let outsider: string;
let slug: string; let key: string;
const config = { enabled: true, schoolName: "Escola Fictícia", units: ["Centro"], grades: ["1º ano"], interests: ["Matrícula 2027"], noticeVersion: "v1", noticeText: "Aviso de privacidade fictício." };
const form = { name: "Responsável Fictício", phone: "(31) 99999-0300", unit: "Centro", grade: "1º ano", interest: "Matrícula 2027", consent: true, noticeVersion: "v1" };
const PHONE = "+5531999990300";
let ipSeq = 0;
const ip = (): Record<string, string> => ({ "x-forwarded-for": `198.51.100.${++ipSeq}` });
const submit = (body: unknown, headers: Record<string, string> = ip(), at = slug) => call(formPost, { method: "POST", body, params: { slug: at }, headers });
const lead = (body: unknown, headers: Record<string, string> = {}, token = key) => call(hook, { method: "POST", body, params: { slug: "lead" }, headers: { authorization: `Bearer ${token}`, ...headers } });
const apiLead = { name: "Outra Pessoa Fictícia", phone: "+55 31 99999-0301", source: "meta", campaign: "matriculas-2027", utm: { source: "meta", medium: "cpc", campaign: "matriculas-2027" }, contactBasis: "formulário do parceiro v3", confirmContact: true, unit: "Centro" };
/** O link de confirmação mora no corpo do aviso de WhatsApp que a captura enfileira para o próprio contato. */
const confirmationToken = async (phone: string, nth = 0): Promise<string> => {
  const rows = await withOrg(panel.app, org, (q) => q.many<{ body: string }>("select body from notifications where channel = 'whatsapp' and target = $1 order by created_at, id", [phone]));
  return /\/forms\/confirm\/([\w-]+)/.exec(rows[nth]?.body ?? "")?.[1] ?? "";
};
const confirm = (token: string) => call(confirmPost, { method: "POST", body: {}, params: { token } });
const counts = () => withOrg(panel.app, org, async (q) => ({
  contacts: Number((await q.one<{ n: string }>("select count(*) as n from funnel_contacts"))?.n),
  opportunities: Number((await q.one<{ n: string }>("select count(*) as n from funnel_opportunities"))?.n),
  open: Number((await q.one<{ n: string }>("select count(*) as n from lead_responses where closed_at is null"))?.n),
  captures: Number((await q.one<{ n: string }>("select count(*) as n from lead_captures"))?.n),
}));

beforeAll(async () => {
  org = await createOrganization(panel.app, "Leads school");
  other = await createOrganization(panel.app, "Other leads school");
  owner = (await createUser(panel.app, org, "owner")).cookie;
  admin = (await createUser(panel.app, org, "admin")).cookie;
  manager = (await createUser(panel.app, org, "manager")).cookie;
  operator = (await createUser(panel.app, org, "operator")).cookie;
  attendant = (await createUser(panel.app, org, "attendant")).cookie;
  finance = (await createUser(panel.app, org, "finance")).cookie;
  outsider = (await createUser(panel.app, other, "owner")).cookie;
  key = ((await call(createKey, { method: "POST", cookie: owner, body: { name: "crm", scopes: ["hooks:inbound"] } })).data as { token: string }).token;
});
afterAll(() => panel.close());

describe("lead capture (RF-02), test mode", () => {
  it("is off by default: no public form, API refuses, nothing stored", async () => {
    expect((await call(overview, { cookie: owner })).data).toMatchObject({ settings: { enabled: false, formSlug: null }, captures: [], responses: [] });
    const refused = await lead(apiLead);
    expect([refused.status, refused.code]).toEqual([409, "module_disabled"]);
    expect((await call(formGet, { params: { slug: "AAAAAAAAAAAAAAAAAAAA" } })).status).toBe(404);
    const noNotice = await call(settings, { method: "PUT", cookie: owner, body: { ...config, noticeVersion: "" } });
    expect([noNotice.status, noNotice.code]).toEqual([400, "notice_required"]);
    expect(await counts()).toEqual({ contacts: 0, opportunities: 0, open: 0, captures: 0 });
  });

  it("allows owner and admin to operate, manager to read, and denies the other roles", async () => {
    for (const cookie of [operator, attendant, finance]) {
      expect((await call(overview, { cookie })).status).toBe(403);
      expect((await call(settings, { method: "PUT", cookie, body: config })).status).toBe(403);
      expect((await call(retry, { method: "POST", cookie, body: {} })).status).toBe(403);
    }
    expect((await call(overview)).status).toBe(401);
    expect((await call(overview, { cookie: manager })).status).toBe(200);
    expect((await call(settings, { method: "PUT", cookie: manager, body: config })).status).toBe(403);
    expect((await call(retry, { method: "POST", cookie: manager, body: {} })).status).toBe(403);
    const saved = await call(settings, { method: "PUT", cookie: admin, body: config });
    expect(saved.status).toBe(200);
    slug = (saved.data as { formSlug: string }).formSlug;
    expect(slug).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
  });

  it("public form: shows the school form, requires authorization of the current notice, and creates ONE contact with origin", async () => {
    const shown = await call(formGet, { params: { slug } });
    expect(shown.data).toEqual({ schoolName: "Escola Fictícia", units: ["Centro"], grades: ["1º ano"], interests: ["Matrícula 2027"], noticeVersion: "v1", noticeText: "Aviso de privacidade fictício." });
    expect(shown.text).not.toContain(org);
    const { consent: _consent, ...withoutConsent } = form;
    expect((await submit(withoutConsent)).status).toBe(400);
    expect((await submit({ ...form, consent: false })).status).toBe(400);
    expect((await submit({ ...form, noticeVersion: "v0" })).code).toBe("notice_outdated");
    expect((await submit({ ...form, phone: "123" })).status).toBe(400);
    expect((await submit({ ...form, child: "Criança" })).status).toBe(400);
    expect((await submit(form, ip(), "BBBBBBBBBBBBBBBBBBBB")).status).toBe(404);
    expect(await counts()).toMatchObject({ contacts: 0, captures: 0 });

    const sent = await submit({ ...form, utm: { source: "instagram", medium: "social", campaign: "open-house" } });
    expect([sent.status, sent.data]).toEqual([200, { received: true }]);
    const start = panel.clock.at;
    // Um segundo entre os envios: a ordem dos pedidos de confirmação fica determinística.
    panel.clock.at = new Date(start.getTime() + 1000);
    // Mesmo adulto, telefone em outro formato: cada envio espera a própria confirmação.
    expect((await submit({ ...form, phone: "+55 31 99999 0300" })).data).toEqual({ received: true });
    panel.clock.at = new Date(start.getTime() + 2000);
    expect((await submit({ ...form, phone: "031999990300" })).data).toEqual({ received: true });
    panel.clock.at = start;
    // Double opt-in: até o contato confirmar, nada vira contato, oportunidade nem resposta.
    expect(await counts()).toEqual({ contacts: 0, opportunities: 0, open: 0, captures: 3 });
    const waiting = await withOrg(panel.app, org, (q) => q.many<{ status: string; confirmedAt: Date | null; payload: unknown }>("select status, confirmed_at as \"confirmedAt\", payload from lead_captures"));
    expect(waiting.map((c) => [c.status, c.confirmedAt, c.payload !== null])).toEqual([["awaiting_confirmation", null, true], ["awaiting_confirmation", null, true], ["awaiting_confirmation", null, true]]);
    // A equipe não destrava uma captura que espera o contato.
    const stuck = await withOrg(panel.app, org, (q) => q.one<{ id: string }>("select id from lead_captures order by received_at, id limit 1"));
    const manual = await call(retry, { method: "POST", cookie: owner, body: { id: stuck!.id } });
    expect([manual.status, manual.code]).toEqual([409, "awaiting_confirmation"]);
    expect(await counts()).toMatchObject({ contacts: 0 });
    const tokens = [await confirmationToken(PHONE, 0), await confirmationToken(PHONE, 1), await confirmationToken(PHONE, 2)];
    expect(tokens.every((t) => t.length >= 40)).toBe(true);
    // Link inventado, só com o começo do token ou vindo de outra escola: nada acontece.
    expect((await confirm("x".repeat(43))).status).toBe(404);
    expect((await confirm(tokens[0]!.slice(0, 20))).status).toBe(404);
    expect(await counts()).toMatchObject({ contacts: 0 });
    for (const token of tokens) expect([(await confirm(token)).status, (await confirm(token)).status]).toEqual([200, 404]);
    expect(await counts()).toEqual({ contacts: 1, opportunities: 1, open: 1, captures: 3 });
    const contact = await withOrg(panel.app, org, (q) => q.one<{ phone: string; source: string; basis: string }>("select phone_e164 as phone, source, contact_basis as basis from funnel_contacts"));
    expect(contact).toEqual({ phone: PHONE, source: "instagram", basis: "consent:v1" });
    const captures = await withOrg(panel.app, org, (q) => q.many<{ outcome: string; utm: unknown; campaign: string; consent: string; payload: unknown }>("select outcome, utm, campaign, consent_version as consent, payload from lead_captures order by received_at, outcome desc"));
    expect(captures.map((c) => c.outcome).sort()).toEqual(["existing_contact", "existing_contact", "new_contact"]);
    const via = await withOrg(panel.app, org, (q) => q.many<{ via: string }>("select confirmed_via as via from lead_captures"));
    expect(via.map((c) => c.via)).toEqual(["contact", "contact", "contact"]);
    expect(captures.find((c) => c.outcome === "new_contact")).toMatchObject({ utm: { source: "instagram", medium: "social", campaign: "open-house" }, campaign: "open-house", consent: "v1", payload: null });
  });

  it("public form: honeypot is accepted silently and stores nothing; more than 10 per IP in 10 minutes is 429", async () => {
    const before = await counts();
    expect((await submit({ ...form, phone: "31999990399", website: "http://spam.example" })).data).toEqual({ received: true });
    expect(await counts()).toEqual(before);
    const same = ip();
    // Conta todo envio bem formado que chega ao formulário, aceito ou recusado.
    for (let i = 0; i < 10; i++) expect((await submit({ ...form, noticeVersion: "v0" }, same)).code).toBe("notice_outdated");
    const limited = await submit(form, same);
    expect([limited.status, limited.code]).toEqual([429, "too_many_attempts"]);
  });

  it("API: Idempotency-Key repeats the same capture; without it, the same phone never duplicates contact or reply", async () => {
    const first = await lead(apiLead, { "idempotency-key": "crm-1" });
    expect(first.status).toBe(202);
    expect(first.data).toMatchObject({ status: "processed", repeated: false, outcome: "new_contact" });
    const again = await lead(apiLead, { "idempotency-key": "crm-1" });
    expect(again.status).toBe(200);
    expect(again.data).toMatchObject({ captureId: (first.data as { captureId: string }).captureId, repeated: true, responseId: (first.data as { responseId: string }).responseId });
    const noKey = await lead({ ...apiLead, phone: "31 999990301" });
    expect(noKey.data).toMatchObject({ repeated: false, outcome: "existing_contact", contactId: (first.data as { contactId: string }).contactId, responseId: (first.data as { responseId: string }).responseId });
    expect(await counts()).toEqual({ contacts: 2, opportunities: 2, open: 2, captures: 5 });
    const stored = await withOrg(panel.app, org, (q) => q.one<{ source: string; campaign: string; utm: unknown }>("select source, campaign, utm from lead_captures where request_key = 'crm-1'"));
    expect(stored).toEqual({ source: "meta", campaign: "matriculas-2027", utm: { source: "meta", medium: "cpc", campaign: "matriculas-2027" } });
    expect((await lead({ ...apiLead, extra: 1 })).status).toBe(400);
    expect((await lead({ ...apiLead, contactBasis: "" })).status).toBe(400);
    expect((await lead({ ...apiLead, phone: "abc" })).status).toBe(400);
  });

  it("API without the integrator's confirmContact declaration waits for the contact, and an expired link confirms nothing", async () => {
    const { confirmContact: _declared, ...undeclared } = apiLead;
    const phone = "+5531999990311";
    const before = await counts();
    const waiting = await lead({ ...undeclared, phone });
    expect([waiting.status, waiting.data]).toMatchObject([202, { status: "awaiting_confirmation", outcome: null, contactId: null }]);
    expect(JSON.stringify(waiting.data)).not.toContain(await confirmationToken(phone));
    expect(await counts()).toEqual({ ...before, captures: before.captures + 1 });
    const token = await confirmationToken(phone);
    const start = panel.clock.at;
    panel.clock.at = new Date(start.getTime() + 49 * 60 * 60_000);
    try {
      expect((await confirm(token)).status).toBe(404);
    } finally {
      panel.clock.at = start;
    }
    expect(await counts()).toEqual({ ...before, captures: before.captures + 1 });
    expect((await confirm(token)).status).toBe(200);
    expect(await counts()).toEqual({ contacts: before.contacts + 1, opportunities: before.opportunities + 1, open: before.open + 1, captures: before.captures + 1 });
  });

  it("records a failure and reprocesses it after the fix, without a second contact", async () => {
    const failed = await lead({ ...apiLead, phone: "31999990302", unit: "Unidade Nova" });
    expect(failed.data).toMatchObject({ status: "failed", error: "unknown_unit", contactId: null });
    // Reenvio do mesmo lead com falha: outra captura com falha, ainda nenhum contato.
    await lead({ ...apiLead, phone: "31999990302", unit: "Unidade Nova" });
    expect((await call(overview, { cookie: owner })).data).toMatchObject({ failed: 2 });
    expect(await counts()).toMatchObject({ contacts: 3 });
    expect((await call(retry, { method: "POST", cookie: owner, body: {} })).data).toEqual({ processed: 0, failed: 2 });
    expect((await call(settings, { method: "PUT", cookie: owner, body: { ...config, units: ["Centro", "Unidade Nova"] } })).status).toBe(200);
    expect((await call(retry, { method: "POST", cookie: owner, body: {} })).data).toEqual({ processed: 2, failed: 0 });
    expect(await counts()).toEqual({ contacts: 4, opportunities: 4, open: 4, captures: 8 });
    const processed = await withOrg(panel.app, org, (q) => q.one<{ id: string }>("select id from lead_captures where phone_e164 = '+5531999990302' limit 1"));
    expect((await call(retry, { method: "POST", cookie: owner, body: { id: processed!.id } })).code).toBe("already_processed");
    expect((await call(retry, { method: "POST", cookie: owner, body: {} })).data).toEqual({ processed: 0, failed: 0 });
    expect(await counts()).toMatchObject({ contacts: 4, open: 4 });
  });

  it("the simulated reply respects priority and window, and a closed item reopens only on a new arrival", async () => {
    expect((await call(settings, { method: "PUT", cookie: owner, body: { ...config, responsePriority: "high", responseWindowStart: "08:00", responseWindowEnd: "18:00" } })).status).toBe(200);
    // 20:30 em São Paulo: fora da janela, vence na abertura do dia seguinte (08:00 = 11:00Z).
    panel.clock.at = new Date("2026-03-01T23:30:00Z");
    const late = await lead({ ...apiLead, phone: "31999990303" });
    // 06:00 em São Paulo: antes da janela, vence às 08:00 do mesmo dia.
    panel.clock.at = new Date("2026-03-01T09:00:00Z");
    const early = await lead({ ...apiLead, phone: "31999990304" });
    panel.clock.at = NOW;
    const due = async (id: string) => withOrg(panel.app, org, (q) => q.one<{ due: Date; priority: string; channel: string }>("select due_at as due, priority, channel from lead_responses where id = $1", [id]));
    expect(await due((late.data as { responseId: string }).responseId)).toEqual({ due: new Date("2026-03-02T11:00:00Z"), priority: "high", channel: "simulated" });
    expect(await due((early.data as { responseId: string }).responseId)).toEqual({ due: new Date("2026-03-01T11:00:00Z"), priority: "high", channel: "simulated" });
    const queue = (await call(overview, { cookie: manager })).data as { responses: Array<{ id: string; priority: string }> };
    expect(queue.responses[0]?.priority).toBe("high");
    const id = (late.data as { responseId: string }).responseId;
    expect((await call(closeResponse, { method: "POST", cookie: manager, params: { id } })).status).toBe(403);
    expect((await call(closeResponse, { method: "POST", cookie: owner, params: { id } })).status).toBe(200);
    expect((await call(closeResponse, { method: "POST", cookie: owner, params: { id } })).status).toBe(404);
    const reopened = await lead({ ...apiLead, phone: "31999990303" });
    expect((reopened.data as { responseId: string }).responseId).not.toBe(id);
    // Nada saiu da instalação: nem processo de voz, nem tarefa, nem aviso (só os pedidos de confirmação aguardando o portão de envio).
    expect(panel.voice.requests).toEqual([]);
    const side = await withOrg(panel.app, org, async (q) => ({
      tasks: Number((await q.one<{ n: string }>("select count(*) as n from tasks where kind <> 'deliver_notification'"))?.n),
      notifications: Number((await q.one<{ n: string }>("select count(*) as n from notifications where body not like '%/forms/confirm/%'"))?.n),
      calls: Number((await q.one<{ n: string }>("select count(*) as n from calls"))?.n),
    }));
    expect(side).toEqual({ tasks: 0, notifications: 0, calls: 0 });
  });

  it("does not contact who opted out: no contact update, no opportunity, no reply", async () => {
    await withOrg(panel.app, org, (q) => q.exec("insert into do_not_call (organization_id, e164, reason) values ($1, '+5531999990305', 'opt_out')", [org]));
    const blocked = await lead({ ...apiLead, phone: "31999990305" });
    expect(blocked.data).toMatchObject({ status: "processed", outcome: "excluded", contactId: null, responseId: null });
    expect(await withOrg(panel.app, org, (q) => q.many("select 1 from funnel_contacts where phone_e164 = '+5531999990305'"))).toEqual([]);
    const exported = await call(exportData, { method: "POST", cookie: owner, body: { phone: "+5531999990305" } });
    expect(exported.data).toMatchObject({ counts: { leadCaptures: 1 } });
  });

  it("is isolated per company", async () => {
    expect((await call(overview, { cookie: outsider })).data).toMatchObject({ settings: { enabled: false }, captures: [], responses: [], failed: 0 });
    const id = (await withOrg(panel.app, org, (q) => q.one<{ id: string }>("select id from lead_responses where closed_at is null limit 1")))!.id;
    expect((await call(closeResponse, { method: "POST", cookie: outsider, params: { id } })).status).toBe(404);
  });

  it("exports and erases the contact of the data subject, with captures and replies", async () => {
    const exported = await call(exportData, { method: "POST", cookie: owner, body: { phone: PHONE } });
    expect(exported.data).toMatchObject({ counts: { contacts: 1, leadCaptures: 3 } });
    expect(exported.text).toContain("funnel_contact"); expect(exported.text).toContain("Responsável Fictício"); expect(exported.text).toContain("instagram");
    expect((await call(erasePreview, { method: "POST", cookie: owner, body: { phone: PHONE } })).data).toMatchObject({ contacts: 1 });
    const before = await counts();
    expect((await call(erase, { method: "POST", cookie: owner, body: { phone: PHONE } })).data).toMatchObject({ contacts: 1 });
    expect(await counts()).toEqual({ contacts: before.contacts - 1, opportunities: before.opportunities - 1, open: before.open - 1, captures: before.captures - 3 });
    const left = await withOrg(panel.app, org, async (q) => [
      ...(await q.many("select 1 from funnel_contacts where phone_e164 = $1", [PHONE])),
      ...(await q.many("select 1 from lead_captures where phone_e164 = $1", [PHONE])),
    ]);
    expect(left).toEqual([]);
    expect((await call(exportData, { method: "POST", cookie: owner, body: { phone: PHONE } })).text).not.toContain("Responsável Fictício");
  });
});
