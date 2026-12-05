// Captura digital de leads (RF-02), modo teste. Formulário público por escola e entrada por API
// criam o contato do funil (um por telefone na empresa) e a oportunidade dele, com origem, campanha
// e UTM. A resposta rápida é só um item na fila SIMULADA (`lead_responses`): este módulo não
// enfileira tarefa, não notifica, não liga e não envia nada (cerca `leads-send-nothing`).
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { hashToken } from "./password";
import { toE164 } from "./phone";
import type { Db, OrgQuery } from "./types";
import { requestLeadConfirmation } from "./lead-confirmation";
import { withOrg, withSystem } from "./with-org";

export class LeadError extends Error {}
export const LEAD_PRIORITIES = ["high", "normal", "low"] as const;
export type LeadPriority = (typeof LEAD_PRIORITIES)[number];
export type LeadChannel = "form" | "api";

const word = z.string().trim().min(1).max(120);
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

// --- configuração -----------------------------------------------------------------------------

export const leadSettingsSchema = z.object({
  enabled: z.boolean(),
  schoolName: z.string().trim().max(200).default(""),
  units: z.array(word).max(50).default([]),
  grades: z.array(word).max(50).default([]),
  interests: z.array(word).max(50).default([]),
  noticeVersion: z.string().trim().max(40).default(""),
  noticeText: z.string().trim().max(4000).default(""),
  responsePriority: z.enum(LEAD_PRIORITIES).default("normal"),
  responseWindowStart: hhmm.default("08:00"),
  responseWindowEnd: hhmm.default("18:00"),
}).refine((v) => v.responseWindowStart < v.responseWindowEnd, { message: "window_start_must_precede_end", path: ["responseWindowEnd"] });
export type LeadSettingsInput = z.input<typeof leadSettingsSchema>;
export type LeadSettings = z.output<typeof leadSettingsSchema> & { formSlug: string | null };

const SETTINGS_SQL = `select enabled, form_slug as "formSlug", school_name as "schoolName", units, grades, interests,
  notice_version as "noticeVersion", notice_text as "noticeText", response_priority as "responsePriority",
  to_char(response_window_start, 'HH24:MI') as "responseWindowStart", to_char(response_window_end, 'HH24:MI') as "responseWindowEnd"
  from lead_capture_settings`;
const DEFAULTS: LeadSettings = { enabled: false, formSlug: null, schoolName: "", units: [], grades: [], interests: [], noticeVersion: "", noticeText: "", responsePriority: "normal", responseWindowStart: "08:00", responseWindowEnd: "18:00" };

export async function leadSettings(q: OrgQuery): Promise<LeadSettings> {
  return (await q.one<LeadSettings>(SETTINGS_SQL)) ?? DEFAULTS;
}

/** Ligar exige aviso de privacidade com versão; o endereço público nasce na primeira vez e não muda. */
export async function saveLeadSettings(q: OrgQuery, input: LeadSettingsInput, actorId: string, at: Date): Promise<LeadSettings> {
  const v = leadSettingsSchema.parse(input);
  if (v.enabled && (v.noticeVersion === "" || v.noticeText === "")) throw new LeadError("notice_required");
  await lock(q);
  const current = await q.one<{ formSlug: string | null }>(`select form_slug as "formSlug" from lead_capture_settings`);
  const slug = current?.formSlug ?? (v.enabled ? randomBytes(16).toString("base64url") : null);
  const values = [v.enabled, slug, v.schoolName, v.units, v.grades, v.interests, v.noticeVersion, v.noticeText, v.responsePriority, v.responseWindowStart, v.responseWindowEnd, at, actorId];
  await q.exec(
    `insert into lead_capture_settings (enabled, form_slug, school_name, units, grades, interests, notice_version, notice_text, response_priority,
       response_window_start, response_window_end, updated_at, updated_by, organization_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     on conflict (organization_id) do update set enabled=$1, form_slug=$2, school_name=$3, units=$4, grades=$5, interests=$6, notice_version=$7,
       notice_text=$8, response_priority=$9, response_window_start=$10, response_window_end=$11, updated_at=$12, updated_by=$13`,
    [...values, q.organizationId]);
  return leadSettings(q);
}

export interface PublicLeadForm { organizationId: string; schoolName: string; units: string[]; grades: string[]; interests: string[]; noticeVersion: string; noticeText: string }

/** O formulário público pelo endereço, antes de existir organização: só o de módulo ligado. */
export function findLeadForm(db: Db, slug: string): Promise<PublicLeadForm | null> {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(slug)) return Promise.resolve(null);
  return withSystem(db, (q) => q.one<PublicLeadForm>(
    `select organization_id as "organizationId", school_name as "schoolName", units, grades, interests, notice_version as "noticeVersion", notice_text as "noticeText"
       from lead_capture_settings where form_slug = $1 and enabled`, [slug]));
}

// --- entrada ----------------------------------------------------------------------------------

const optional = (max: number) => z.string().trim().max(max).optional().transform((v) => (v ? v : undefined));
const phoneField = z.string().max(40).transform((raw, ctx) => {
  const phone = toE164(raw);
  if (phone === null) { ctx.addIssue({ code: "custom", message: "invalid_phone" }); return z.NEVER; }
  return phone;
});
const utmSchema = z.object({ source: optional(200), medium: optional(200), campaign: optional(200), term: optional(200), content: optional(200) }).strict();

const contactFields = {
  name: z.string().trim().min(1).max(200),
  phone: phoneField,
  email: z.union([z.email().max(200), z.literal("")]).optional().transform((v) => (v ? v : undefined)),
  interest: optional(120),
  unit: optional(120),
  grade: optional(120),
};

/** Corpo do formulário público. A autorização é obrigatória e diz a versão do aviso lida. */
export const leadFormSchema = z.object({
  ...contactFields,
  consent: z.literal(true),
  noticeVersion: z.string().trim().min(1).max(40),
  campaign: optional(200),
  utm: utmSchema.optional(),
  // Armadilha para robô: campo escondido na tela. Preenchido, o pedido é descartado sem erro.
  website: z.string().max(500).optional(),
}).strict();

/** Corpo do `POST /api/v1/hooks/lead`. Quem integra declara a base de contato que tem. */
export const leadApiSchema = z.object({
  ...contactFields,
  /** O integrador declara que o contato já confirmou o interesse no sistema dele; sem isto, o contato confirma por mensagem. */
  confirmContact: z.literal(true).optional(),
  source: z.string().trim().min(1).max(200),
  campaign: optional(200),
  utm: utmSchema.optional(),
  contactBasis: z.string().trim().min(1).max(200),
  noticeVersion: optional(40),
  requestKey: z.string().trim().min(1).max(200).optional(),
}).strict();

export interface LeadPayload { name: string; phone: string; email?: string; interest?: string; unit?: string; grade?: string }
export interface LeadArrival { channel: LeadChannel; requestKey?: string; payload: LeadPayload; source: string; campaign?: string; utm: Record<string, string | undefined>; contactBasis: string; consentVersion?: string; confirmedBy?: "integrator"; confirmationLink?: (token: string) => string }
export interface LeadResult { captureId: string; status: "processed" | "failed" | "awaiting_confirmation"; repeated: boolean; outcome: "new_contact" | "existing_contact" | "excluded" | null; contactId: string | null; responseId: string | null; error: string | null }

async function lock(q: OrgQuery): Promise<void> {
  await q.exec("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`leads:${q.organizationId}`]);
}

/**
 * Registra a chegada e a processa, dentro de `withOrg`. Com a mesma chave de idempotência devolve a
 * captura de antes. Sem chave, o mesmo telefone cai no mesmo contato e não abre segunda resposta.
 * Falha do processamento fica registrada (`failed`) e não desfaz o registro da chegada.
 */
export async function captureLead(q: OrgQuery, arrival: LeadArrival, at: Date): Promise<LeadResult> {
  await lock(q);
  const settings = await leadSettings(q);
  if (!settings.enabled) throw new LeadError("module_disabled");
  if (arrival.requestKey) {
    const prior = await q.one<{ id: string }>("select id from lead_captures where channel = $1 and request_key = $2", [arrival.channel, arrival.requestKey]);
    if (prior) return { ...(await resultOf(q, prior.id)), repeated: true };
  }
  const utm = Object.fromEntries(Object.entries(arrival.utm).filter(([, v]) => v !== undefined));
  // Double opt-in: sem a declaração do integrador, a captura espera o próprio contato confirmar pelo link enviado.
  const awaiting = arrival.confirmedBy === undefined;
  if (awaiting && !arrival.confirmationLink) throw new LeadError("confirmation_link_required");
  const token = awaiting ? randomBytes(32).toString("base64url") : null;
  const row = await q.one<{ id: string }>(
    `insert into lead_captures (organization_id, channel, request_key, status, payload, phone_e164, source, campaign, utm, contact_basis, consent_version, received_at, confirmation_token_hash, confirmed_at, confirmed_via)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) returning id`,
    [q.organizationId, arrival.channel, arrival.requestKey ?? null, awaiting ? "awaiting_confirmation" : "pending", JSON.stringify(arrival.payload), arrival.payload.phone, arrival.source, arrival.campaign ?? null, JSON.stringify(utm), arrival.contactBasis, arrival.consentVersion ?? null, at,
      token ? hashToken(token) : null, awaiting ? null : at, awaiting ? null : "integrator"]);
  if (!row) throw new LeadError("capture_failed");
  if (token && arrival.confirmationLink) {
    await requestLeadConfirmation(q, arrival.payload.phone, arrival.confirmationLink(token), at);
    return resultOf(q, row.id);
  }
  await processCapture(q, row.id, settings, at);
  return resultOf(q, row.id);
}

/** Prazo do link de confirmação enviado ao contato. */
export const LEAD_CONFIRMATION_TTL_MS = 48 * 60 * 60_000;

/**
 * O contato confirmou pelo link: só aqui a captura vira contato ativo. Token desconhecido, já usado
 * ou vencido é `not_found`, sem dizer qual. Rota pública, sem sessão.
 */
export async function confirmLeadCapture(db: Db, token: string, at: Date): Promise<{ confirmed: true }> {
  const found = await withSystem(db, (q) => q.one<{ organizationId: string; id: string; receivedAt: Date }>(
    `select organization_id as "organizationId", id, received_at as "receivedAt" from lead_captures where confirmation_token_hash = $1 and status = 'awaiting_confirmation'`, [hashToken(token)]));
  if (!found || at.getTime() - found.receivedAt.getTime() > LEAD_CONFIRMATION_TTL_MS) throw new LeadError("not_found");
  await withOrg(db, found.organizationId, async (q) => {
    await lock(q);
    const settings = await leadSettings(q);
    if (!settings.enabled) throw new LeadError("not_found");
    const claimed = await q.exec(
      "update lead_captures set status = 'pending', confirmed_at = $2, confirmed_via = 'contact', confirmation_token_hash = null where id = $1 and status = 'awaiting_confirmation'", [found.id, at]);
    if (claimed === 0) throw new LeadError("not_found");
    await processCapture(q, found.id, settings, at);
  });
  return { confirmed: true };
}

/** Reprocessa capturas com falha: sem `id`, todas. O contato é o mesmo do telefone, nunca um segundo. */
export async function retryLeadCaptures(q: OrgQuery, at: Date, id?: string): Promise<{ processed: number; failed: number }> {
  await lock(q);
  const settings = await leadSettings(q);
  if (!settings.enabled) throw new LeadError("module_disabled");
  const rows = await q.many<{ id: string; status: string }>(`select id, status from lead_captures where ${id ? "id = $1" : "status = 'failed'"} order by received_at, id for update`, id ? [id] : []);
  if (id && rows.length === 0) throw new LeadError("not_found");
  if (id && rows[0]?.status === "processed") throw new LeadError("already_processed");
  // Só o próprio contato libera uma captura que espera confirmação: a equipe não a processa à mão.
  if (id && rows[0]?.status === "awaiting_confirmation") throw new LeadError("awaiting_confirmation");
  let processed = 0;
  for (const row of rows) if (await processCapture(q, row.id, settings, at)) processed++;
  return { processed, failed: rows.length - processed };
}

const KNOWN_ERRORS = new Set(["unknown_unit", "unknown_grade", "unknown_interest"]);

/** Processa uma captura num savepoint: o erro volta só o que ela tentou e fica gravado nela. */
async function processCapture(q: OrgQuery, id: string, settings: LeadSettings, at: Date): Promise<boolean> {
  await q.exec("savepoint lead_capture");
  try {
    await apply(q, id, settings, at);
    await q.exec("release savepoint lead_capture");
    return true;
  } catch (error) {
    await q.exec("rollback to savepoint lead_capture");
    const code = error instanceof LeadError && KNOWN_ERRORS.has(error.message) ? error.message : "processing_error";
    await q.exec("update lead_captures set status = 'failed', error = $2, attempts = attempts + 1 where id = $1", [id, code]);
    return false;
  }
}

async function apply(q: OrgQuery, id: string, settings: LeadSettings, at: Date): Promise<void> {
  const capture = await q.one<{ payload: LeadPayload; source: string; campaign: string | null; contactBasis: string; receivedAt: Date }>(
    `select payload, source, campaign, contact_basis as "contactBasis", received_at as "receivedAt" from lead_captures where id = $1 and status <> 'processed'`, [id]);
  if (!capture) return;
  const p = capture.payload;
  // A lista configurada vale quando existe: valor fora dela é falha a reprocessar depois de corrigir.
  if (p.unit && settings.units.length > 0 && !settings.units.includes(p.unit)) throw new LeadError("unknown_unit");
  if (p.grade && settings.grades.length > 0 && !settings.grades.includes(p.grade)) throw new LeadError("unknown_grade");
  if (p.interest && settings.interests.length > 0 && !settings.interests.includes(p.interest)) throw new LeadError("unknown_interest");

  const existing = await q.one<{ id: string; optedOut: boolean }>(`select id, opted_out as "optedOut" from funnel_contacts where phone_e164 = $1`, [p.phone]);
  const blocked = existing?.optedOut === true || (await q.one("select 1 from do_not_call where e164 = $1", [p.phone])) !== null;
  if (blocked) {
    // Quem pediu para não ser contatado não ganha contato novo, oportunidade nem resposta.
    await finish(q, id, "excluded", existing?.id ?? null, null, at);
    return;
  }
  let contactId = existing?.id;
  if (!contactId) {
    const created = await q.one<{ id: string }>(
      `insert into funnel_contacts (organization_id, name, phone_e164, email, source, contact_basis, created_at) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
      [q.organizationId, p.name, p.phone, p.email ?? null, capture.source, capture.contactBasis, at]);
    if (!created) throw new LeadError("contact_failed");
    contactId = created.id;
  } else if (p.email) {
    await q.exec("update funnel_contacts set email = coalesce(email, $2) where id = $1", [contactId, p.email]);
  }
  await q.exec(
    `insert into funnel_opportunities (organization_id, contact_id, unit, period, interest, campaign, stage, source, created_at, updated_at)
     values ($1,$2,$3,$4,$5,$6,'new',$7,$8,$8) on conflict (organization_id, contact_id, unit, period, interest) do nothing`,
    [q.organizationId, contactId, p.unit ?? "", p.grade ?? "", p.interest ?? "", capture.campaign ?? "", capture.source, at]);
  const opportunity = await q.one<{ id: string }>("select id from funnel_opportunities where contact_id = $1 and unit = $2 and period = $3 and interest = $4", [contactId, p.unit ?? "", p.grade ?? "", p.interest ?? ""]);
  // Resposta rápida simulada: vence agora dentro da janela, ou na próxima abertura dela.
  await q.exec(
    `insert into lead_responses (organization_id, contact_id, capture_id, priority, due_at, created_at)
     select $1, $2, $3, $4, case
         when l.t::time >= $5::time and l.t::time < $6::time then $7::timestamptz
         when l.t::time < $5::time then (l.t::date + $5::time) at time zone l.tz
         else (l.t::date + 1 + $5::time) at time zone l.tz end, $7
       from (select $7::timestamptz at time zone tz as t, tz from (select coalesce((select timezone from outbound_policy limit 1), 'America/Sao_Paulo') as tz) z) l
     on conflict (organization_id, contact_id) where closed_at is null do nothing`,
    [q.organizationId, contactId, id, settings.responsePriority, settings.responseWindowStart, settings.responseWindowEnd, at]);
  await finish(q, id, existing ? "existing_contact" : "new_contact", contactId, opportunity?.id ?? null, at);
}

async function finish(q: OrgQuery, id: string, outcome: string, contactId: string | null, opportunityId: string | null, at: Date): Promise<void> {
  await q.exec(
    `update lead_captures set status = 'processed', payload = null, error = null, attempts = attempts + 1, outcome = $2, contact_id = $3, opportunity_id = $4, processed_at = $5 where id = $1`,
    [id, outcome, contactId, opportunityId, at]);
}

async function resultOf(q: OrgQuery, id: string): Promise<LeadResult> {
  const row = await q.one<{ status: "pending" | "awaiting_confirmation" | "processed" | "failed"; outcome: LeadResult["outcome"]; contactId: string | null; responseId: string | null; error: string | null }>(
    `select c.status, c.outcome, c.contact_id as "contactId", c.error,
            (select r.id from lead_responses r where r.contact_id = c.contact_id order by r.closed_at is null desc, r.created_at desc limit 1) as "responseId"
       from lead_captures c where c.id = $1`, [id]);
  if (!row) throw new LeadError("not_found");
  return { captureId: id, status: row.status === "processed" ? "processed" : row.status === "awaiting_confirmation" ? "awaiting_confirmation" : "failed", repeated: false, outcome: row.outcome, contactId: row.contactId, responseId: row.responseId, error: row.error };
}

// --- painel -----------------------------------------------------------------------------------

export interface LeadCaptureRow { id: string; channel: LeadChannel; status: string; error: string | null; attempts: number; source: string; campaign: string | null; utm: Record<string, string>; outcome: string | null; name: string | null; phone: string; receivedAt: Date }
export interface LeadResponseRow { id: string; contactId: string; name: string; phone: string; priority: LeadPriority; dueAt: Date; createdAt: Date }

/** Contatos novos com origem, falhas e a fila simulada. Sem o módulo ligado, só a configuração. */
export async function leadOverview(q: OrgQuery): Promise<{ settings: LeadSettings; captures: LeadCaptureRow[]; responses: LeadResponseRow[]; failed: number }> {
  const settings = await leadSettings(q);
  const captures = await q.many<LeadCaptureRow>(
    `select c.id, c.channel, c.status, c.error, c.attempts, c.source, c.campaign, c.utm, c.outcome, coalesce(f.name, c.payload->>'name') as name, c.phone_e164 as phone, c.received_at as "receivedAt"
       from lead_captures c left join funnel_contacts f on f.id = c.contact_id order by c.received_at desc, c.id limit 200`);
  const responses = await q.many<LeadResponseRow>(
    `select r.id, r.contact_id as "contactId", f.name, f.phone_e164 as phone, r.priority, r.due_at as "dueAt", r.created_at as "createdAt"
       from lead_responses r join funnel_contacts f on f.id = r.contact_id where r.closed_at is null
      order by case r.priority when 'high' then 0 when 'normal' then 1 else 2 end, r.due_at, r.id`);
  const failed = Number((await q.one<{ n: string }>("select count(*) as n from lead_captures where status = 'failed'"))?.n ?? 0);
  return { settings, captures, responses, failed };
}

/** Uma pessoa da equipe atendeu: o item simulado sai da fila. */
export async function closeLeadResponse(q: OrgQuery, id: string, actorId: string, at: Date): Promise<void> {
  const closed = await q.exec("update lead_responses set closed_at = $2, closed_by = $3 where id = $1 and closed_at is null", [id, at, actorId]);
  if (closed === 0) throw new LeadError("not_found");
}
