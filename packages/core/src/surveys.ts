// Retenção durante o ano (RF-07), modo teste. Pesquisa de satisfação configurável para responsáveis
// elegíveis, feedback explícito ligado ao contato e tarefa humana quando o responsável diz que
// pretende sair ou está insatisfeito. O convite é um item de fila SIMULADA e a resposta é informada
// à mão: este módulo não envia, não liga, não notifica e não calcula risco nenhum (cerca
// `retention-send-nothing`). O sinal vem só do que o responsável respondeu: nota baixa na pergunta de
// satisfação ou "sim" na pergunta de intenção de saída. Nada de criança nem de situação socioeconômica.
import { z } from "zod";
import { campaignSettings } from "./campaigns";
import { FORBIDDEN_TOPIC } from "./survey-topics";
import type { OrgQuery } from "./types";
import { recordSurveyLifecycleEvent } from "./surveys-audit";

export class SurveyError extends Error {}

export type SurveyStatus = "draft" | "active" | "closed";
export type SurveySignal = "leaving_intent" | "dissatisfaction";
export type SurveySkipReason = "opt_out" | "do_not_call" | "frequency_limit" | "other_campaign" | "open_invite";

/** Quem é elegível: responsável com matrícula no funil (famílias matriculadas), como no RF-06. */
const ELIGIBLE_STAGE = "enrolled";

// --- configuração -----------------------------------------------------------------------------

export const surveySettingsSchema = z.object({
  enabled: z.boolean(),
  /** Nota de 1 a 5, na pergunta de satisfação, até a qual a resposta vira insatisfação. */
  dissatisfactionMax: z.number().int().min(1).max(4).default(2),
}).strict();
export type SurveySettingsInput = z.input<typeof surveySettingsSchema>;
export type SurveySettings = z.output<typeof surveySettingsSchema>;

const SETTINGS_SQL = `select enabled, dissatisfaction_max as "dissatisfactionMax" from survey_settings`;
const DEFAULTS: SurveySettings = { enabled: false, dissatisfactionMax: 2 };

export async function surveySettings(q: OrgQuery): Promise<SurveySettings> {
  return (await q.one<SurveySettings>(SETTINGS_SQL)) ?? DEFAULTS;
}

export async function saveSurveySettings(q: OrgQuery, input: SurveySettingsInput, actorId: string, at: Date): Promise<SurveySettings> {
  const v = surveySettingsSchema.parse(input);
  await lock(q);
  await q.exec(
    `insert into survey_settings (organization_id, enabled, dissatisfaction_max, updated_at, updated_by) values ($1,$2,$3,$4,$5)
     on conflict (organization_id) do update set enabled=$2, dissatisfaction_max=$3, updated_at=$4, updated_by=$5`,
    [q.organizationId, v.enabled, v.dissatisfactionMax, at, actorId]);
  return surveySettings(q);
}

async function lock(q: OrgQuery): Promise<void> {
  await q.exec("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`surveys:${q.organizationId}`]);
}

async function requireEnabled(q: OrgQuery): Promise<SurveySettings> {
  const settings = await surveySettings(q);
  if (!settings.enabled) throw new SurveyError("module_disabled");
  return settings;
}

// --- perguntas --------------------------------------------------------------------------------

/**
 * Pergunta de pesquisa: escala de 1 a 5, sim/não ou texto livre. Duas perguntas têm papel: a de
 * satisfação (escala) e a de intenção de saída (sim/não). Só elas geram sinal, e uma de cada.
 * Pergunta sobre renda, benefício, situação financeira ou criança é recusada: o PDF proíbe inferir
 * situação socioeconômica e perfilar criança.
 */
const prompt = z.string().trim().min(1).max(200).refine((text) => !FORBIDDEN_TOPIC.test(text), { message: "forbidden_topic" });
const questionSchema = z.discriminatedUnion("kind", [
  z.object({ id: z.string().regex(/^[a-z][a-z0-9_]{0,23}$/), kind: z.literal("scale"), prompt, role: z.literal("satisfaction").optional() }).strict(),
  z.object({ id: z.string().regex(/^[a-z][a-z0-9_]{0,23}$/), kind: z.literal("yes_no"), prompt, role: z.literal("leaving_intent").optional() }).strict(),
  z.object({ id: z.string().regex(/^[a-z][a-z0-9_]{0,23}$/), kind: z.literal("text"), prompt }).strict(),
]);
export type SurveyQuestion = z.output<typeof questionSchema>;

export const surveyInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  questions: z.array(questionSchema).min(1).max(10),
}).strict().superRefine((v, ctx) => {
  const ids = v.questions.map((x) => x.id);
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: "custom", path: ["questions"], message: "duplicate_question_id" });
  for (const role of ["satisfaction", "leaving_intent"] as const) {
    if (v.questions.filter((x) => "role" in x && x.role === role).length > 1) ctx.addIssue({ code: "custom", path: ["questions"], message: `duplicate_role_${role}` });
  }
});
export type SurveyInput = z.input<typeof surveyInputSchema>;

export interface Survey { id: string; name: string; questions: SurveyQuestion[]; status: SurveyStatus; createdAt: Date; updatedAt: Date; launchedAt: Date | null }
const SURVEY_SQL = `select id, name, questions, status, created_at as "createdAt", updated_at as "updatedAt", launched_at as "launchedAt" from surveys`;

async function load(q: OrgQuery, id: string, forUpdate = false): Promise<Survey> {
  const row = await q.one<Survey>(`${SURVEY_SQL} where id = $1${forUpdate ? " for update" : ""}`, [id]);
  if (!row) throw new SurveyError("not_found");
  return row;
}

export async function createSurvey(q: OrgQuery, input: SurveyInput, actorId: string, at: Date): Promise<Survey> {
  const v = surveyInputSchema.parse(input);
  await lock(q);
  await requireEnabled(q);
  const row = await q.one<{ id: string }>(
    `insert into surveys (organization_id, name, questions, status, created_by, created_at, updated_at) values ($1,$2,$3,'draft',$4,$5,$5) returning id`,
    [q.organizationId, v.name, JSON.stringify(v.questions), actorId, at]);
  if (!row) throw new SurveyError("create_failed");
  return load(q, row.id);
}

/** Só rascunho muda: depois do envio simulado, as perguntas são as que os responsáveis viram. */
export async function updateSurvey(q: OrgQuery, id: string, input: SurveyInput, at: Date): Promise<Survey> {
  const v = surveyInputSchema.parse(input);
  await lock(q);
  await requireEnabled(q);
  const current = await load(q, id, true);
  if (current.status !== "draft") throw new SurveyError("invalid_state");
  await q.exec("update surveys set name = $2, questions = $3, updated_at = $4 where id = $1", [id, v.name, JSON.stringify(v.questions), at]);
  return load(q, id);
}

/** Encerra a pesquisa: convites ainda na fila são cancelados e nada mais é aceito. */
export async function closeSurvey(q: OrgQuery, id: string, at: Date, actorId?: string): Promise<Survey> {
  await lock(q);
  await requireEnabled(q);
  const current = await load(q, id, true);
  if (current.status === "closed") throw new SurveyError("invalid_state");
  await q.exec("update survey_invites set status = 'cancelled', updated_at = $2 where survey_id = $1 and status = 'queued'", [id, at]);
  await q.exec("update surveys set status = 'closed', updated_at = $2 where id = $1", [id, at]);
  if (actorId) await recordSurveyLifecycleEvent(q, id, "close", at, actorId);
  return load(q, id);
}

// --- convites (fila simulada) -----------------------------------------------------------------

/**
 * Por que o responsável fica de fora (ou nulo): opt-out, lista de não ligar, item em andamento numa
 * campanha, convite na fila de outra pesquisa, ou limite de frequência (toques das campanhas mais
 * convites recentes, no limite de `campaign_settings`). `$1` é a pesquisa, `$2` a data, `$3` o
 * limite e `$4` o período em dias.
 */
/** Responsáveis por lançamento; passando disso, o lançamento diz que cortou (`truncated`) e relançar convida o resto. */
const LAUNCH_LIMIT = 1500;

const SKIP_SQL = `case
    when c.opted_out then 'opt_out'
    when exists (select 1 from do_not_call d where d.e164 = c.phone_e164) then 'do_not_call'
    when exists (select 1 from campaign_items o where o.contact_id = c.id and o.status in ('queued', 'sent')) then 'other_campaign'
    when exists (select 1 from survey_invites v where v.contact_id = c.id and v.status = 'queued' and v.survey_id <> $1) then 'open_invite'
    when (select count(*) from campaign_touches t where t.contact_id = c.id and t.at > $2::timestamptz - make_interval(days => $4))
       + (select count(*) from survey_invites v where v.contact_id = c.id and v.status in ('queued', 'answered') and v.survey_id <> $1
            and v.created_at > $2::timestamptz - make_interval(days => $4)) >= $3 then 'frequency_limit'
  end`;

export interface SurveyLaunch { survey: Survey; invited: number; skipped: Record<SurveySkipReason, number>; /** Havia mais responsáveis elegíveis que o limite de um lançamento: relançar convida o resto. */ truncated: boolean }

/**
 * Convida, em SIMULAÇÃO, os responsáveis elegíveis (matriculados) e põe cada um na fila. Quem não pode
 * ser contatado vira um item `skipped` com o motivo. Pausa geral das campanhas vale: nada anda.
 * Só uma vez por pesquisa: relançar não convida de novo quem já foi convidado.
 */
export async function launchSurvey(q: OrgQuery, id: string, at: Date, actorId?: string): Promise<SurveyLaunch> {
  await lock(q);
  await requireEnabled(q);
  const survey = await load(q, id, true);
  if (!["draft", "active"].includes(survey.status)) throw new SurveyError("invalid_state");
  const limits = await campaignSettings(q);
  if (limits.paused) throw new SurveyError("paused");
  const found = await q.many<{ contactId: string; skip: SurveySkipReason | null }>(
    `select x."contactId", x.skip from (
       select distinct on (c.id) c.id as "contactId", c.created_at, ${SKIP_SQL} as skip
         from funnel_contacts c join funnel_opportunities o on o.contact_id = c.id
        where o.stage = $5 and not exists (select 1 from survey_invites i where i.survey_id = $1 and i.contact_id = c.id)
        order by c.id) x
     order by x.created_at, x."contactId" limit ${LAUNCH_LIMIT + 1}`,
    [id, at, limits.maxTouchesPerPeriod, limits.periodDays, ELIGIBLE_STAGE]);
  // Pede um a mais só para saber se sobrou alguém: com exatamente o limite, ninguém ficou de fora.
  const truncated = found.length > LAUNCH_LIMIT;
  const rows = found.slice(0, LAUNCH_LIMIT);
  const skipped: Record<SurveySkipReason, number> = { opt_out: 0, do_not_call: 0, frequency_limit: 0, other_campaign: 0, open_invite: 0 };
  let invited = 0;
  for (const row of rows) {
    await q.exec(
      `insert into survey_invites (organization_id, survey_id, contact_id, status, skip_reason, created_at, updated_at) values ($1,$2,$3,$4,$5,$6,$6)`,
      [q.organizationId, id, row.contactId, row.skip ? "skipped" : "queued", row.skip, at]);
    if (row.skip) skipped[row.skip]++;
    else invited++;
  }
  await q.exec("update surveys set status = 'active', launched_at = coalesce(launched_at, $2), updated_at = $2 where id = $1", [id, at]);
  if (actorId) await recordSurveyLifecycleEvent(q, id, "launch", at, actorId);
  return { survey: await load(q, id), invited, skipped, truncated };
}

// --- resposta e feedback ----------------------------------------------------------------------

const answerSchema = z.discriminatedUnion("kind", [
  z.object({ question: z.string(), kind: z.literal("scale"), rating: z.number().int().min(1).max(5) }).strict(),
  z.object({ question: z.string(), kind: z.literal("yes_no"), yes: z.boolean() }).strict(),
  z.object({ question: z.string(), kind: z.literal("text"), text: z.string().trim().min(1).max(1000) }).strict(),
]);
export const surveyAnswerSchema = z.object({
  answers: z.array(answerSchema).min(1).max(10),
  comment: z.string().trim().min(1).max(2000).optional(),
}).strict();
export type SurveyAnswerInput = z.input<typeof surveyAnswerSchema>;

/**
 * A tarefa guarda só os fatos (tipo, motivo, nota, pergunta, comentário do responsável). A frase que a
 * escola lê é montada na tela, pelo dicionário do idioma dela: o core não escreve texto de tela.
 */
export interface RetentionTask { id: string; contactId: string; name: string; kind: SurveySignal; reason: string; rating: number | null; questionId: string | null; summary: string | null; status: "open" | "done"; createdAt: Date; closedAt: Date | null }
/** `blocked`: o responsável pediu para sair (ou entrou na lista de não ligar) depois do convite; nada foi gravado e o convite saiu da fila. */
export interface FeedbackResult { feedbackId: string | null; signal: SurveySignal | null; taskId: string | null; blocked: "opt_out" | "do_not_call" | null }

/** O sinal vem só do que foi respondido, numa regra fixa. Intenção de saída pesa mais que nota baixa. */
function signalOf(survey: Survey, answers: z.output<typeof answerSchema>[], settings: SurveySettings): { signal: SurveySignal; reason: "stated_leaving" | "low_rating"; questionId: string } | null {
  const byId = new Map(answers.map((a) => [a.question, a]));
  const leaving = survey.questions.find((x) => x.kind === "yes_no" && x.role === "leaving_intent");
  const leavingAnswer = leaving && byId.get(leaving.id);
  if (leaving && leavingAnswer?.kind === "yes_no" && leavingAnswer.yes) return { signal: "leaving_intent", reason: "stated_leaving", questionId: leaving.id };
  const satisfaction = survey.questions.find((x) => x.kind === "scale" && x.role === "satisfaction");
  const rating = satisfaction && byId.get(satisfaction.id);
  if (satisfaction && rating?.kind === "scale" && rating.rating <= settings.dissatisfactionMax) return { signal: "dissatisfaction", reason: "low_rating", questionId: satisfaction.id };
  return null;
}

async function recordSignal(q: OrgQuery, args: { contactId: string; feedbackId: string; signal: SurveySignal; reason: "stated_leaving" | "low_rating" | "manual"; rating: number | null; questionId: string | null; comment: string | null }, at: Date): Promise<string> {
  const row = await q.one<{ id: string }>(
    `insert into retention_tasks (organization_id, contact_id, feedback_id, kind, reason, rating, question_id, summary, status, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,'open',$9) returning id`,
    [q.organizationId, args.contactId, args.feedbackId, args.signal, args.reason, args.rating, args.questionId, args.comment?.slice(0, 500) ?? null, at]);
  if (!row) throw new SurveyError("task_failed");
  return row.id;
}

/**
 * Registra a resposta do responsável (informada à mão, simulada): grava o feedback no contato e,
 * havendo intenção de saída ou insatisfação, abre a tarefa humana com resumo e motivo.
 */
export async function answerSurveyInvite(q: OrgQuery, inviteId: string, input: SurveyAnswerInput, actorId: string, at: Date): Promise<FeedbackResult> {
  const v = surveyAnswerSchema.parse(input);
  await lock(q);
  const settings = await requireEnabled(q);
  const invite = await q.one<{ id: string; contactId: string; surveyId: string; status: string }>(
    `select id, contact_id as "contactId", survey_id as "surveyId", status from survey_invites where id = $1 for update`, [inviteId]);
  if (!invite) throw new SurveyError("not_found");
  if (invite.status !== "queued") throw new SurveyError("invalid_state");
  // Quem pediu para sair (ou entrou na lista de não ligar) depois do convite não responde pesquisa: o
  // convite sai da fila, nada é gravado. Não é erro (um erro desfaria a saída da fila).
  const blocked = await q.one<{ reason: "opt_out" | "do_not_call" | null }>(
    `select case when c.opted_out then 'opt_out' when exists (select 1 from do_not_call d where d.e164 = c.phone_e164) then 'do_not_call' end as reason from funnel_contacts c where c.id = $1`,
    [invite.contactId]);
  if (blocked?.reason) {
    await q.exec("update survey_invites set status = 'skipped', skip_reason = $2, updated_at = $3 where id = $1", [inviteId, blocked.reason, at]);
    return { feedbackId: null, signal: null, taskId: null, blocked: blocked.reason };
  }
  const survey = await load(q, invite.surveyId);
  if (survey.status !== "active") throw new SurveyError("invalid_state");
  const questions = new Map(survey.questions.map((x) => [x.id, x]));
  const seen = new Set<string>();
  for (const a of v.answers) {
    const question = questions.get(a.question);
    if (!question || question.kind !== a.kind || seen.has(a.question)) throw new SurveyError("invalid_answer");
    seen.add(a.question);
  }
  const hit = signalOf(survey, v.answers, settings);
  const feedback = await q.one<{ id: string }>(
    `insert into contact_feedback (organization_id, contact_id, survey_id, invite_id, source, answers, comment, signal, recorded_by, created_at)
     values ($1,$2,$3,$4,'survey',$5,$6,$7,$8,$9) returning id`,
    [q.organizationId, invite.contactId, survey.id, inviteId, JSON.stringify(v.answers), v.comment ?? null, hit?.signal ?? null, actorId, at]);
  if (!feedback) throw new SurveyError("feedback_failed");
  await q.exec("update survey_invites set status = 'answered', updated_at = $2 where id = $1", [inviteId, at]);
  let taskId: string | null = null;
  if (hit) {
    const satisfactionId = survey.questions.find((x) => x.kind === "scale" && x.role === "satisfaction")?.id;
    const rating = v.answers.find((a) => a.kind === "scale" && a.question === satisfactionId);
    const comment = v.comment ?? (v.answers.flatMap((a) => (a.kind === "text" ? [a.text] : [])).join(" / ") || null);
    taskId = await recordSignal(q, { contactId: invite.contactId, feedbackId: feedback.id, signal: hit.signal, reason: hit.reason, rating: hit.reason === "low_rating" && rating?.kind === "scale" ? rating.rating : null, questionId: hit.questionId, comment }, at);
  }
  return { feedbackId: feedback.id, signal: hit?.signal ?? null, taskId, blocked: null };
}

export const manualFeedbackSchema = z.object({
  contactId: z.uuid(),
  comment: z.string().trim().min(1).max(2000),
  /** O que o responsável disse com todas as letras. Vazio = só registrar. */
  signal: z.enum(["leaving_intent", "dissatisfaction"]).optional(),
}).strict();
export type ManualFeedbackInput = z.input<typeof manualFeedbackSchema>;

/** Feedback explícito dito fora da pesquisa (recepção, telefone), ligado ao contato. */
export async function recordContactFeedback(q: OrgQuery, input: ManualFeedbackInput, actorId: string, at: Date): Promise<FeedbackResult> {
  const v = manualFeedbackSchema.parse(input);
  await lock(q);
  await requireEnabled(q);
  const contact = await q.one<{ id: string }>("select id from funnel_contacts where id = $1", [v.contactId]);
  if (!contact) throw new SurveyError("unknown_contact");
  const feedback = await q.one<{ id: string }>(
    `insert into contact_feedback (organization_id, contact_id, source, comment, signal, recorded_by, created_at) values ($1,$2,'manual',$3,$4,$5,$6) returning id`,
    [q.organizationId, v.contactId, v.comment, v.signal ?? null, actorId, at]);
  if (!feedback) throw new SurveyError("feedback_failed");
  let taskId: string | null = null;
  if (v.signal) {
    taskId = await recordSignal(q, { contactId: v.contactId, feedbackId: feedback.id, signal: v.signal, reason: "manual", rating: null, questionId: null, comment: v.comment }, at);
  }
  return { feedbackId: feedback.id, signal: v.signal ?? null, taskId, blocked: null };
}

/** Fecha a tarefa humana depois que a escola agiu. */
export async function closeRetentionTask(q: OrgQuery, id: string, actorId: string, at: Date): Promise<void> {
  await lock(q);
  const task = await q.one<{ status: string }>("select status from retention_tasks where id = $1 for update", [id]);
  if (!task) throw new SurveyError("not_found");
  if (task.status !== "open") throw new SurveyError("invalid_state");
  await q.exec("update retention_tasks set status = 'done', closed_at = $2, closed_by = $3 where id = $1", [id, at, actorId]);
}

// --- painel -----------------------------------------------------------------------------------

export interface SurveySummary extends Survey { counts: { queued: number; answered: number; skipped: number; cancelled: number } }

/** Configuração, pesquisas com a contagem da fila simulada e as tarefas humanas abertas. */
export async function surveyOverview(q: OrgQuery): Promise<{ settings: SurveySettings; surveys: SurveySummary[]; tasks: RetentionTask[] }> {
  const surveys = await q.many<SurveySummary>(
    `select s.id, s.name, s.questions, s.status, s.created_at as "createdAt", s.updated_at as "updatedAt", s.launched_at as "launchedAt",
            (select json_build_object('queued', count(*) filter (where i.status = 'queued'), 'answered', count(*) filter (where i.status = 'answered'),
                    'skipped', count(*) filter (where i.status = 'skipped'), 'cancelled', count(*) filter (where i.status = 'cancelled'))
               from survey_invites i where i.survey_id = s.id) as counts
       from surveys s order by s.created_at desc, s.id limit 200`);
  return { settings: await surveySettings(q), surveys, tasks: await retentionTasks(q) };
}

export async function retentionTasks(q: OrgQuery, status: "open" | "done" = "open"): Promise<RetentionTask[]> {
  return q.many<RetentionTask>(
    `select t.id, t.contact_id as "contactId", c.name, t.kind, t.reason, t.rating, t.question_id as "questionId", t.summary, t.status, t.created_at as "createdAt", t.closed_at as "closedAt"
       from retention_tasks t join funnel_contacts c on c.id = t.contact_id where t.status = $1 order by t.created_at, t.id limit 500`, [status]);
}

export interface SurveyInviteRow { id: string; contactId: string; name: string; status: string; skipReason: string | null }
export async function surveyDetail(q: OrgQuery, id: string): Promise<{ survey: Survey; invites: SurveyInviteRow[] }> {
  const survey = await load(q, id);
  const invites = await q.many<SurveyInviteRow>(
    `select i.id, i.contact_id as "contactId", c.name, i.status, i.skip_reason as "skipReason"
       from survey_invites i join funnel_contacts c on c.id = i.contact_id where i.survey_id = $1 order by i.created_at, i.contact_id limit 1500`, [id]);
  return { survey, invites };
}
