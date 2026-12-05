// Orquestração de campanhas (RF-06), modo teste. Os 6 playbooks do PDF sobre o contato do funil,
// com o ciclo rascunho → prévia → aprovação → agendamento na janela permitida, limite de frequência
// por contato e período, deduplicação entre campanhas, pausa global e opt-out persistente.
// A execução é SIMULADA: o disparo grava um toque (`campaign_touches.simulated`) e o retorno
// (entrega, resposta, erro) é informado à mão. Este módulo não enfileira tarefa, não notifica, não
// liga e não envia nada (cerca `campaigns-send-nothing`).
import { z } from "zod";
import { toE164 } from "./phone";
import type { OrgQuery } from "./types";

export class CampaignError extends Error {}

export const CAMPAIGN_PLAYBOOK_IDS = ["historical_lead", "missed_visit", "post_visit", "referral_event", "grade_vacancy", "re_enrollment"] as const;
export type CampaignPlaybookId = (typeof CAMPAIGN_PLAYBOOK_IDS)[number];
export type CampaignChannel = "text" | "call";
export type CampaignStatus = "draft" | "previewed" | "approved" | "scheduled" | "running" | "finished" | "cancelled";
export type CampaignItemStatus = "preview" | "skipped" | "queued" | "sent" | "stopped" | "cancelled";
export type CampaignSkipReason = "opt_out" | "do_not_call" | "other_campaign" | "no_voluntary_interest";

/** Etapas do funil abertas: ainda não houve visita, matrícula nem perda. */
const OPEN_STAGES = ["new", "contacted", "qualified", "no_response"] as const;

export interface CampaignPlaybook {
  /** Gatilho: etapas do funil que tornam o contato elegível. `null` = lista de pendentes fornecida pela escola. */
  stages: readonly string[] | null;
  /** Canais permitidos. Ligar só no lead histórico ("ligar quando permitido e prioritário"). */
  channels: readonly CampaignChannel[];
  /** Saídas do playbook (coluna "Saída / parada" do PDF). Opt-out e limite de tentativas valem para todos. */
  stops: readonly string[];
}

/** A tabela do RF-06 (PDF, linhas 76-88). Único lugar que decide gatilho, canal e parada. */
export const CAMPAIGN_PLAYBOOKS: Readonly<Record<CampaignPlaybookId, CampaignPlaybook>> = {
  // Base elegível: retomar interesse por texto; ligar quando permitido e prioritário.
  historical_lead: { stages: OPEN_STAGES, channels: ["text", "call"], stops: ["replied", "visit_scheduled", "not_interested"] },
  // Não comparecimento confirmado: convidar para novo horário.
  missed_visit: { stages: ["no_show"], channels: ["text"], stops: ["rescheduled", "declined", "human_task"] },
  // Visita realizada sem matrícula: perguntar objeção e oferecer próximo passo.
  post_visit: { stages: ["visited"], channels: ["text"], stops: ["enrolled", "human_negotiation", "closed"] },
  // Responsáveis elegíveis (famílias matriculadas): compartilhar link/formulário ou convite de evento.
  // Quem foi indicado nunca é contatado: entra só pela manifestação voluntária (formulário do RF-02).
  referral_event: { stages: ["enrolled"], channels: ["text"], stops: ["new_interest", "closed"] },
  // Base elegível com vaga e condições aprovadas, na série da vaga.
  grade_vacancy: { stages: OPEN_STAGES, channels: ["text"], stops: ["visit_scheduled", "interest_registered", "closed"] },
  // Lista de pendentes e prazo fornecidos: contato e objeções.
  re_enrollment: { stages: null, channels: ["text"], stops: ["reenrolled", "leaving_intent", "referred_to_human"] },
};

/** Saídas comuns a todos os playbooks, além das da tabela. */
export const CAMPAIGN_COMMON_STOPS = ["opt_out", "attempts_limit", "deadline_passed"] as const;
/** Retorno simulado de um disparo: entrega, erro, sem resposta, opt-out ou uma saída do playbook. */
export const CAMPAIGN_DELIVERY_EVENTS = ["delivered", "error", "no_reply", "opt_out"] as const;
const ALL_STOPS = [...new Set(Object.values(CAMPAIGN_PLAYBOOKS).flatMap((p) => p.stops))];

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const word = z.string().trim().min(1).max(120);

// --- configuração -----------------------------------------------------------------------------

export const campaignSettingsSchema = z.object({
  enabled: z.boolean(),
  maxTouchesPerPeriod: z.number().int().min(1).max(20).default(2),
  periodDays: z.number().int().min(1).max(60).default(7),
  maxAttempts: z.number().int().min(1).max(10).default(3),
  retryAfterDays: z.number().int().min(1).max(30).default(2),
  windowStart: hhmm.default("09:00"),
  windowEnd: hhmm.default("18:00"),
}).strict().refine((v) => v.windowStart < v.windowEnd, { message: "window_start_must_precede_end", path: ["windowEnd"] });
export type CampaignSettingsInput = z.input<typeof campaignSettingsSchema>;
export type CampaignSettings = z.output<typeof campaignSettingsSchema> & { paused: boolean; pausedAt: Date | null };

const SETTINGS_SQL = `select enabled, paused, paused_at as "pausedAt", max_touches_per_period as "maxTouchesPerPeriod", period_days as "periodDays",
  max_attempts as "maxAttempts", retry_after_days as "retryAfterDays",
  to_char(window_start, 'HH24:MI') as "windowStart", to_char(window_end, 'HH24:MI') as "windowEnd" from campaign_settings`;
const DEFAULTS: CampaignSettings = { enabled: false, paused: false, pausedAt: null, maxTouchesPerPeriod: 2, periodDays: 7, maxAttempts: 3, retryAfterDays: 2, windowStart: "09:00", windowEnd: "18:00" };

export async function campaignSettings(q: OrgQuery): Promise<CampaignSettings> {
  return (await q.one<CampaignSettings>(SETTINGS_SQL)) ?? DEFAULTS;
}

export async function saveCampaignSettings(q: OrgQuery, input: CampaignSettingsInput, actorId: string, at: Date): Promise<CampaignSettings> {
  const v = campaignSettingsSchema.parse(input);
  await lock(q);
  await q.exec(
    `insert into campaign_settings (organization_id, enabled, max_touches_per_period, period_days, max_attempts, retry_after_days, window_start, window_end, updated_at, updated_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     on conflict (organization_id) do update set enabled=$2, max_touches_per_period=$3, period_days=$4, max_attempts=$5, retry_after_days=$6,
       window_start=$7, window_end=$8, updated_at=$9, updated_by=$10`,
    [q.organizationId, v.enabled, v.maxTouchesPerPeriod, v.periodDays, v.maxAttempts, v.retryAfterDays, v.windowStart, v.windowEnd, at, actorId]);
  return campaignSettings(q);
}

/** Pausa global da empresa: nada é disparado enquanto valer. Vale com o módulo desligado também. */
export async function setCampaignPause(q: OrgQuery, paused: boolean, actorId: string, at: Date): Promise<CampaignSettings> {
  await lock(q);
  await q.exec(
    `insert into campaign_settings (organization_id, paused, paused_at, paused_by, updated_at, updated_by)
     values ($1, $2, case when $2 then $3::timestamptz end, case when $2 then $4::uuid end, $3, $4)
     on conflict (organization_id) do update set paused = $2, paused_at = case when $2 then $3::timestamptz end,
       paused_by = case when $2 then $4::uuid end, updated_at = $3, updated_by = $4`,
    [q.organizationId, paused, at, actorId]);
  return campaignSettings(q);
}

// --- campanha ---------------------------------------------------------------------------------

const name = z.string().trim().min(1).max(120);
const channel = z.enum(["text", "call"]).default("text");
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
// Os parâmetros são estritos: campo de criança, renda ou perfil não passa (PDF: sem perfilar criança
// nem inferir situação socioeconômica).
export const campaignInputSchema = z.discriminatedUnion("playbook", [
  z.object({ name, channel, playbook: z.literal("historical_lead"), params: z.object({}).strict().default({}) }).strict(),
  z.object({ name, channel, playbook: z.literal("missed_visit"), params: z.object({}).strict().default({}) }).strict(),
  z.object({ name, channel, playbook: z.literal("post_visit"), params: z.object({}).strict().default({}) }).strict(),
  z.object({ name, channel, playbook: z.literal("referral_event"), params: z.object({ link: z.url({ protocol: /^https$/ }).max(500), eventName: z.string().trim().max(120).optional() }).strict() }).strict(),
  z.object({ name, channel, playbook: z.literal("grade_vacancy"), params: z.object({ grade: word, conditions: z.string().trim().min(1).max(500) }).strict() }).strict(),
  z.object({ name, channel, playbook: z.literal("re_enrollment"), params: z.object({ deadline: date, contactIds: z.array(z.uuid()).min(1).max(1500) }).strict() }).strict(),
]);
export type CampaignInput = z.input<typeof campaignInputSchema>;

export interface Campaign {
  id: string; name: string; playbook: CampaignPlaybookId; channel: CampaignChannel; params: Record<string, unknown>; status: CampaignStatus;
  createdAt: Date; updatedAt: Date; previewedAt: Date | null; approvedBy: string | null; approvedAt: Date | null; scheduledFor: Date | null; finishedAt: Date | null;
}
const CAMPAIGN_SQL = `select id, name, playbook, channel, params, status, created_at as "createdAt", updated_at as "updatedAt", previewed_at as "previewedAt",
  approved_by as "approvedBy", approved_at as "approvedAt", scheduled_for as "scheduledFor", finished_at as "finishedAt" from campaigns`;

async function lock(q: OrgQuery): Promise<void> {
  await q.exec("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`campaigns:${q.organizationId}`]);
}

async function requireEnabled(q: OrgQuery): Promise<CampaignSettings> {
  const settings = await campaignSettings(q);
  if (!settings.enabled) throw new CampaignError("module_disabled");
  return settings;
}

async function load(q: OrgQuery, id: string, forUpdate = false): Promise<Campaign> {
  const row = await q.one<Campaign>(`${CAMPAIGN_SQL} where id = $1${forUpdate ? " for update" : ""}`, [id]);
  if (!row) throw new CampaignError("not_found");
  return row;
}

function parse(input: CampaignInput): z.output<typeof campaignInputSchema> {
  const v = campaignInputSchema.parse(input);
  if (!CAMPAIGN_PLAYBOOKS[v.playbook].channels.includes(v.channel)) throw new CampaignError("channel_not_allowed");
  return v;
}

/** Cria a campanha em rascunho. Nada é calculado nem agendado: a prévia vem depois. */
export async function createCampaign(q: OrgQuery, input: CampaignInput, actorId: string, at: Date): Promise<Campaign> {
  const v = parse(input);
  await lock(q);
  await requireEnabled(q);
  const row = await q.one<{ id: string }>(
    `insert into campaigns (organization_id, name, playbook, channel, params, status, created_by, created_at, updated_at) values ($1,$2,$3,$4,$5,'draft',$6,$7,$7) returning id`,
    [q.organizationId, v.name, v.playbook, v.channel, JSON.stringify(v.params), actorId, at]);
  if (!row) throw new CampaignError("create_failed");
  return load(q, row.id);
}

/** Editar volta ao rascunho: a prévia e a aprovação de antes deixam de valer. O playbook não muda. */
export async function updateCampaign(q: OrgQuery, id: string, input: CampaignInput, at: Date): Promise<Campaign> {
  const v = parse(input);
  await lock(q);
  await requireEnabled(q);
  const current = await load(q, id, true);
  if (!["draft", "previewed", "approved"].includes(current.status)) throw new CampaignError("invalid_state");
  if (current.playbook !== v.playbook) throw new CampaignError("playbook_immutable");
  await q.exec("delete from campaign_items where campaign_id = $1", [id]);
  await q.exec(
    `update campaigns set name=$2, channel=$3, params=$4, status='draft', previewed_at=null, approved_by=null, approved_at=null, updated_at=$5 where id=$1`,
    [id, v.name, v.channel, JSON.stringify(v.params), at]);
  return load(q, id);
}

// --- prévia -----------------------------------------------------------------------------------

export interface CampaignPreviewRow { contactId: string; name: string; phone: string; reason: string; skipReason: CampaignSkipReason | null }
export interface CampaignPreview { campaign: Campaign; included: CampaignPreviewRow[]; excluded: CampaignPreviewRow[] }

/**
 * Por que o contato fica de fora (ou nulo): opt-out, lista de não ligar, indicação sem manifestação
 * voluntária, ou item em andamento em outra campanha (deduplicação). `$1` é a campanha.
 */
const SKIP_SQL = `case
    when c.opted_out then 'opt_out'
    when exists (select 1 from do_not_call d where d.e164 = c.phone_e164) then 'do_not_call'
    when lower(c.source) in ('referral', 'indicacao', 'indicação')
         and not exists (select 1 from lead_captures lc where lc.contact_id = c.id and lc.status = 'processed') then 'no_voluntary_interest'
    when exists (select 1 from campaign_items o where o.contact_id = c.id and o.status in ('queued', 'sent') and o.campaign_id <> $1) then 'other_campaign'
  end`;

/** Quem o gatilho do playbook alcança, com o motivo. Nunca mais que 1.500 (teto da importação, RF-05). */
async function candidates(q: OrgQuery, campaign: Campaign): Promise<{ contactId: string; reason: string; skip: CampaignSkipReason | null }[]> {
  const playbook = CAMPAIGN_PLAYBOOKS[campaign.playbook];
  if (playbook.stages === null) {
    const ids = (campaign.params.contactIds as string[] | undefined) ?? [];
    const rows = await q.many<{ contactId: string; reason: string; skip: CampaignSkipReason | null }>(
      `select c.id as "contactId", 'pending_list' as reason, ${SKIP_SQL} as skip from funnel_contacts c where c.id = any($2::uuid[]) order by c.created_at, c.id`,
      [campaign.id, ids]);
    if (rows.length !== new Set(ids).size) throw new CampaignError("unknown_contacts");
    return rows;
  }
  const grade = campaign.playbook === "grade_vacancy" ? String(campaign.params.grade ?? "") : null;
  return q.many(
    `select x."contactId", x.reason, x.skip from (
       select distinct on (c.id) c.id as "contactId", c.created_at, 'stage:' || o.stage as reason, ${SKIP_SQL} as skip
         from funnel_contacts c join funnel_opportunities o on o.contact_id = c.id
        where o.stage = any($2::text[]) and ($3::text is null or o.period = $3)
        order by c.id, o.updated_at desc) x
     order by x.created_at, x."contactId" limit 1500`,
    [campaign.id, playbook.stages, grade]);
}

/** Quem seria contatado e por quê, sem enviar nada. Refazer a prévia substitui a anterior. */
export async function previewCampaign(q: OrgQuery, id: string, at: Date): Promise<CampaignPreview> {
  await lock(q);
  await requireEnabled(q);
  const campaign = await load(q, id, true);
  if (!["draft", "previewed"].includes(campaign.status)) throw new CampaignError("invalid_state");
  if (campaign.playbook === "re_enrollment" && (await pastDeadline(q, campaign.params, at))) throw new CampaignError("deadline_passed");
  const rows = await candidates(q, campaign);
  await q.exec("delete from campaign_items where campaign_id = $1", [id]);
  for (const row of rows) {
    await q.exec(
      `insert into campaign_items (organization_id, campaign_id, contact_id, status, reason, skip_reason, created_at, updated_at) values ($1,$2,$3,$4,$5,$6,$7,$7)`,
      [q.organizationId, id, row.contactId, row.skip ? "skipped" : "preview", row.reason, row.skip, at]);
  }
  await q.exec("update campaigns set status = 'previewed', previewed_at = $2, updated_at = $2 where id = $1", [id, at]);
  return campaignPreview(q, id);
}

export async function campaignPreview(q: OrgQuery, id: string): Promise<CampaignPreview> {
  const campaign = await load(q, id);
  const rows = await q.many<CampaignPreviewRow & { status: string }>(
    `select i.contact_id as "contactId", c.name, c.phone_e164 as phone, i.reason, i.skip_reason as "skipReason", i.status
       from campaign_items i join funnel_contacts c on c.id = i.contact_id where i.campaign_id = $1 and i.status in ('preview', 'skipped')
      order by i.created_at, i.contact_id`, [id]);
  const strip = ({ status: _s, ...row }: CampaignPreviewRow & { status: string }): CampaignPreviewRow => row;
  return { campaign, included: rows.filter((r) => r.status === "preview").map(strip), excluded: rows.filter((r) => r.status === "skipped").map(strip) };
}

async function pastDeadline(q: OrgQuery, params: Record<string, unknown>, at: Date): Promise<boolean> {
  const deadline = params.deadline;
  if (typeof deadline !== "string") return false;
  const row = await q.one<{ past: boolean }>(`select ($1::timestamptz at time zone ${TZ_SQL})::date > $2::date as past`, [at, deadline]);
  return row?.past === true;
}

// --- aprovação e agendamento ------------------------------------------------------------------

/** Aprovar exige prévia feita (e não refeita por edição) com ao menos um contato. Quem pode, decide a rota. */
export async function approveCampaign(q: OrgQuery, id: string, actorId: string, at: Date): Promise<Campaign> {
  await lock(q);
  await requireEnabled(q);
  const campaign = await load(q, id, true);
  if (campaign.status === "draft") throw new CampaignError("preview_required");
  if (campaign.status !== "previewed") throw new CampaignError("invalid_state");
  const included = await q.one<{ n: number }>("select count(*)::int as n from campaign_items where campaign_id = $1 and status = 'preview'", [id]);
  if ((included?.n ?? 0) === 0) throw new CampaignError("empty_preview");
  await q.exec("update campaigns set status = 'approved', approved_by = $2, approved_at = $3, updated_at = $3 where id = $1", [id, actorId, at]);
  return load(q, id);
}

/**
 * Agenda a campanha aprovada a partir de `startAt` (ou agora), na próxima abertura da janela. Quem
 * saiu da elegibilidade desde a prévia (opt-out, não ligar, outra campanha em andamento) fica de fora;
 * ninguém novo entra sem nova prévia e nova aprovação. Ligar exige a política de saída ligada.
 */
export async function scheduleCampaign(q: OrgQuery, id: string, at: Date, startAt?: Date): Promise<Campaign> {
  await lock(q);
  const settings = await requireEnabled(q);
  const campaign = await load(q, id, true);
  if (["draft", "previewed"].includes(campaign.status)) throw new CampaignError("approval_required");
  if (campaign.status !== "approved") throw new CampaignError("invalid_state");
  if (campaign.channel === "call" && !(await q.one<{ enabled: boolean }>("select enabled from outbound_policy where enabled"))) throw new CampaignError("call_not_allowed");
  if (campaign.playbook === "re_enrollment" && (await pastDeadline(q, campaign.params, at))) throw new CampaignError("deadline_passed");
  const start = startAt && startAt > at ? startAt : at;
  const due = await nextSlot(q, start, settings);
  await q.exec(
    `update campaign_items i set status = case when s.skip is null then 'queued' else 'skipped' end, skip_reason = s.skip,
            due_at = case when s.skip is null then $2::timestamptz end, updated_at = $3
       from (select i2.id, ${SKIP_SQL} as skip from campaign_items i2 join funnel_contacts c on c.id = i2.contact_id where i2.campaign_id = $1 and i2.status = 'preview') s
      where i.id = s.id`,
    [id, due, at]);
  await q.exec("update campaigns set status = 'scheduled', scheduled_for = $2, updated_at = $3 where id = $1", [id, start, at]);
  return load(q, id);
}

// --- janela -----------------------------------------------------------------------------------

const TZ_SQL = `coalesce((select timezone from outbound_policy limit 1), 'America/Sao_Paulo')`;

/** O próprio `from` se estiver dentro da janela; senão, a próxima abertura dela (fuso da política de saída). */
async function nextSlot(q: OrgQuery, from: Date, settings: CampaignSettings): Promise<Date> {
  const row = await q.one<{ due: Date }>(
    `select case
         when l.t::time >= $2::time and l.t::time < $3::time then $1::timestamptz
         when l.t::time < $2::time then (l.t::date + $2::time) at time zone l.tz
         else (l.t::date + 1 + $2::time) at time zone l.tz end as due
       from (select $1::timestamptz at time zone tz as t, tz from (select ${TZ_SQL} as tz) z) l`,
    [from, settings.windowStart, settings.windowEnd]);
  if (!row) throw new CampaignError("window_failed");
  return row.due;
}

// --- execução simulada ------------------------------------------------------------------------

export interface CampaignRunResult { paused: boolean; sent: number; textSent: number; deferred: number; cancelled: number; stopped: number }

/**
 * Dispara, em SIMULAÇÃO, os itens vencidos das campanhas agendadas. Cada disparo é só um toque
 * gravado: nada sai. Pausa global: nada anda. Fora da janela: o item espera a próxima abertura.
 * Limite de frequência (todas as campanhas, últimos `periodDays`): o item espera o toque mais antigo
 * do período sair dele. Opt-out ou não ligar: o item é cancelado.
 */
export async function runCampaigns(q: OrgQuery, at: Date): Promise<CampaignRunResult> {
  await lock(q);
  const settings = await requireEnabled(q);
  const result: CampaignRunResult = { paused: settings.paused, sent: 0, textSent: 0, deferred: 0, cancelled: 0, stopped: 0 };
  if (settings.paused) return result;
  const items = await q.many<{ id: string; contactId: string; campaignId: string; channel: CampaignChannel; playbook: CampaignPlaybookId; params: Record<string, unknown>; optedOut: boolean; dnc: boolean; human: boolean }>(
    `select i.id, i.contact_id as "contactId", i.campaign_id as "campaignId", k.channel, k.playbook, k.params, c.opted_out as "optedOut",
            exists (select 1 from do_not_call d where d.e164 = c.phone_e164) as dnc,
            exists (select 1 from human_handoffs h where h.phone_e164 = c.phone_e164 and h.status <> 'closed') as human
       from campaign_items i join campaigns k on k.id = i.campaign_id join funnel_contacts c on c.id = i.contact_id
      where i.status = 'queued' and i.due_at <= $1 and k.status in ('scheduled', 'running')
      order by i.due_at, i.id for update of i`, [at]);
  const slot = await nextSlot(q, at, settings);
  for (const item of items) {
    if (item.optedOut || item.dnc) {
      await q.exec("update campaign_items set status = 'cancelled', stop_reason = $2, due_at = null, updated_at = $3 where id = $1", [item.id, item.optedOut ? "opt_out" : "do_not_call", at]);
      result.cancelled++;
      continue;
    }
    if (item.human) {
      // Uma pessoa atende este contato: o item fica na fila, sem tocar, e volta quando ela devolver.
      continue;
    }
    if (item.playbook === "re_enrollment" && (await pastDeadline(q, item.params, at))) {
      await q.exec("update campaign_items set status = 'stopped', stop_reason = 'deadline_passed', due_at = null, updated_at = $2 where id = $1", [item.id, at]);
      result.stopped++;
      continue;
    }
    if (slot.getTime() !== at.getTime()) {
      await q.exec("update campaign_items set due_at = $2, updated_at = $3 where id = $1", [item.id, slot, at]);
      result.deferred++;
      continue;
    }
    const recent = await q.one<{ n: number; oldest: Date | null }>(
      `select count(*)::int as n, min(at) as oldest from campaign_touches where contact_id = $1 and at > $2::timestamptz - make_interval(days => $3)`,
      [item.contactId, at, settings.periodDays]);
    if ((recent?.n ?? 0) >= settings.maxTouchesPerPeriod && recent?.oldest) {
      const freeAt = await q.one<{ t: Date }>("select $1::timestamptz + make_interval(days => $2) as t", [recent.oldest, settings.periodDays]);
      await q.exec("update campaign_items set due_at = $2, updated_at = $3 where id = $1", [item.id, await nextSlot(q, freeAt!.t, settings), at]);
      result.deferred++;
      continue;
    }
    await q.exec(
      `insert into campaign_touches (organization_id, item_id, contact_id, channel, simulated, at) values ($1,$2,$3,$4,true,$5)`,
      [q.organizationId, item.id, item.contactId, item.channel, at]);
    await q.exec("update campaign_items set status = 'sent', attempts = attempts + 1, due_at = null, updated_at = $2 where id = $1", [item.id, at]);
    await q.exec("update campaigns set status = 'running', updated_at = $2 where id = $1 and status = 'scheduled'", [item.campaignId, at]);
    result.sent++;
    if (item.channel === "text") result.textSent++;
  }
  await settle(q, at);
  return result;
}

export type CampaignEvent = (typeof CAMPAIGN_DELIVERY_EVENTS)[number] | string;
export const campaignEventSchema = z.object({ event: z.enum([...CAMPAIGN_DELIVERY_EVENTS, ...ALL_STOPS] as [string, ...string[]]) }).strict();

/**
 * Informa o retorno SIMULADO do último disparo do item: entrega, erro, sem resposta, opt-out ou uma
 * saída do playbook. Erro e sem resposta seguem a cadência até o limite de tentativas.
 * Opt-out marca o contato (persistente) e cancela a cadência dele em TODAS as campanhas.
 */
export async function simulateCampaignEvent(q: OrgQuery, itemId: string, event: CampaignEvent, at: Date): Promise<{ status: CampaignItemStatus; stopReason: string | null }> {
  await lock(q);
  const settings = await requireEnabled(q);
  const item = await q.one<{ id: string; contactId: string; status: CampaignItemStatus; attempts: number; playbook: CampaignPlaybookId }>(
    `select i.id, i.contact_id as "contactId", i.status, i.attempts, k.playbook from campaign_items i join campaigns k on k.id = i.campaign_id where i.id = $1 for update of i`, [itemId]);
  if (!item) throw new CampaignError("not_found");
  const touch = async (result: string, outcome: string | null = null): Promise<void> => {
    await q.exec(
      `update campaign_touches set result = $2, outcome = $3, result_at = $4 where id = (select id from campaign_touches where item_id = $1 order by at desc, id desc limit 1)`,
      [itemId, result, outcome, at]);
  };
  if (event === "opt_out") {
    if (!["queued", "sent"].includes(item.status)) throw new CampaignError("invalid_state");
    // Só o disparo ainda sem retorno recebe o opt-out; o retorno de um toque anterior não é reescrito.
    if (item.status === "sent") await touch("opt_out");
    await optOut(q, item.contactId, at);
  } else {
    if (item.status !== "sent") throw new CampaignError("invalid_state");
    if (event === "delivered") await touch("delivered");
    else if (event === "error" || event === "no_reply") {
      await touch(event);
      if (item.attempts >= settings.maxAttempts) {
        await q.exec("update campaign_items set status = 'stopped', stop_reason = 'attempts_limit', updated_at = $2 where id = $1", [itemId, at]);
      } else {
        const retryAt = await q.one<{ t: Date }>("select $1::timestamptz + make_interval(days => $2) as t", [at, settings.retryAfterDays]);
        await q.exec("update campaign_items set status = 'queued', due_at = $2, updated_at = $3 where id = $1", [itemId, await nextSlot(q, retryAt!.t, settings), at]);
      }
    } else {
      if (!CAMPAIGN_PLAYBOOKS[item.playbook].stops.includes(event)) throw new CampaignError("invalid_outcome");
      await touch("replied", event);
      await q.exec("update campaign_items set status = 'stopped', stop_reason = $2, updated_at = $3 where id = $1", [itemId, event, at]);
    }
  }
  await settle(q, at);
  const after = await q.one<{ status: CampaignItemStatus; stopReason: string | null }>(`select status, stop_reason as "stopReason" from campaign_items where id = $1`, [itemId]);
  return after ?? { status: item.status, stopReason: null };
}

/** Opt-out persistente no contato e cadência cancelada em todas as campanhas. */
async function optOut(q: OrgQuery, contactId: string, at: Date): Promise<number> {
  await q.exec("update funnel_contacts set opted_out = true where id = $1", [contactId]);
  // A ligação de verdade (outbound-policy) e a cobrança leem só do_not_call: sem esta linha o opt-out não as alcança.
  await q.exec("insert into do_not_call (organization_id, e164, reason) select organization_id, phone_e164, 'opt_out' from funnel_contacts where id = $1 on conflict do nothing", [contactId]);
  // Pesquisa de satisfação (RF-07): o convite que ainda esperava na fila simulada sai dela (único caminho de opt-out que a alcança, junto do funil).
  await q.exec("update survey_invites set status = 'skipped', skip_reason = 'opt_out', updated_at = $2 where contact_id = $1 and status = 'queued'", [contactId, at]);
  return q.exec(
    "update campaign_items set status = 'cancelled', stop_reason = 'opt_out', due_at = null, updated_at = $2 where contact_id = $1 and status in ('queued', 'sent', 'preview')",
    [contactId, at]);
}

/** Opt-out pedido por outro canal (telefone, recepção): vale para sempre e cancela a cadência. */
export async function optOutCampaignContact(q: OrgQuery, phone: string, at: Date): Promise<{ contactId: string | null; cancelled: number }> {
  const e164 = toE164(phone);
  if (!e164) throw new CampaignError("invalid_phone");
  await lock(q);
  const contact = await q.one<{ id: string }>("select id from funnel_contacts where phone_e164 = $1 for update", [e164]);
  if (!contact) {
    // Número ainda desconhecido: o pedido não se perde, entra na lista de não ligar.
    await q.exec("insert into do_not_call (organization_id, e164, reason) values ($1, $2, 'opt_out') on conflict do nothing", [q.organizationId, e164]);
    return { contactId: null, cancelled: 0 };
  }
  const cancelled = await optOut(q, contact.id, at);
  await settle(q, at);
  return { contactId: contact.id, cancelled };
}

/** Campanha agendada ou em andamento sem item aberto terminou. */
async function settle(q: OrgQuery, at: Date): Promise<void> {
  await q.exec(
    `update campaigns k set status = 'finished', finished_at = $1, updated_at = $1
      where k.status in ('scheduled', 'running') and not exists (select 1 from campaign_items i where i.campaign_id = k.id and i.status in ('queued', 'sent'))`,
    [at]);
}

// --- painel -----------------------------------------------------------------------------------

export interface CampaignSummary extends Campaign { counts: Record<CampaignItemStatus, number>; touches: number; delivered: number; replied: number; errors: number }
export interface CampaignItemRow { id: string; contactId: string; name: string; phone: string; status: CampaignItemStatus; reason: string; skipReason: string | null; stopReason: string | null; attempts: number; dueAt: Date | null; lastResult: string | null }

const COUNTS_SQL = `(select json_build_object(
    'preview', count(*) filter (where i.status = 'preview'), 'skipped', count(*) filter (where i.status = 'skipped'),
    'queued', count(*) filter (where i.status = 'queued'), 'sent', count(*) filter (where i.status = 'sent'),
    'stopped', count(*) filter (where i.status = 'stopped'), 'cancelled', count(*) filter (where i.status = 'cancelled'))
   from campaign_items i where i.campaign_id = k.id) as counts,
  (select count(*)::int from campaign_touches t join campaign_items i on i.id = t.item_id where i.campaign_id = k.id) as touches,
  (select count(*)::int from campaign_touches t join campaign_items i on i.id = t.item_id where i.campaign_id = k.id and t.result = 'delivered') as delivered,
  (select count(*)::int from campaign_touches t join campaign_items i on i.id = t.item_id where i.campaign_id = k.id and t.result in ('replied', 'opt_out')) as replied,
  (select count(*)::int from campaign_touches t join campaign_items i on i.id = t.item_id where i.campaign_id = k.id and t.result = 'error') as errors`;

/** Configuração, pausa e campanhas com o monitoramento simulado (toques, entregas, respostas, erros). */
export async function campaignOverview(q: OrgQuery): Promise<{ settings: CampaignSettings; playbooks: typeof CAMPAIGN_PLAYBOOKS; campaigns: CampaignSummary[] }> {
  const campaigns = await q.many<CampaignSummary>(
    `select k.id, k.name, k.playbook, k.channel, k.params, k.status, k.created_at as "createdAt", k.updated_at as "updatedAt", k.previewed_at as "previewedAt",
            k.approved_by as "approvedBy", k.approved_at as "approvedAt", k.scheduled_for as "scheduledFor", k.finished_at as "finishedAt", ${COUNTS_SQL}
       from campaigns k order by k.created_at desc, k.id limit 200`);
  return { settings: await campaignSettings(q), playbooks: CAMPAIGN_PLAYBOOKS, campaigns };
}

export async function campaignDetail(q: OrgQuery, id: string): Promise<{ campaign: Campaign; items: CampaignItemRow[] }> {
  const campaign = await load(q, id);
  const items = await q.many<CampaignItemRow>(
    `select i.id, i.contact_id as "contactId", c.name, c.phone_e164 as phone, i.status, i.reason, i.skip_reason as "skipReason", i.stop_reason as "stopReason",
            i.attempts, i.due_at as "dueAt",
            (select t.result from campaign_touches t where t.item_id = i.id order by t.at desc, t.id desc limit 1) as "lastResult"
       from campaign_items i join funnel_contacts c on c.id = i.contact_id where i.campaign_id = $1 order by i.created_at, i.contact_id limit 1500`, [id]);
  return { campaign, items };
}
