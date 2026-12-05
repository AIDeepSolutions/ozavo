// Visitas e follow-up (RF-03), em modo teste. A escola informa a visita, a confirmação do
// responsável, a presença e a matrícula; o módulo decide o que seria mandado e quando (lembrete,
// confirmação, convite depois da falta, pergunta de objeção depois da visita) e grava numa fila
// SIMULADA. Este módulo lê e grava só as tabelas `school_visit*` e `visit_settings`, mais a etapa da
// oportunidade ligada no funil: não enfileira tarefa, não notifica, não liga e não envia nada
// (cerca `visits-send-nothing`). Não perfila criança nem infere situação de ninguém: guarda só o
// nome do responsável adulto, o telefone e o horário.
import { z } from "zod";
import { FunnelError, canTransition, transitionFunnel, type FunnelStage } from "./funnel";
import { toE164 } from "./phone";
import { checkSendAllowed } from "./send-gate";
import { realSendEnabled } from "./real-send";
import type { OrgQuery } from "./types";

export class VisitError extends Error {}

export const VISIT_STATUSES = ["scheduled", "confirmed", "attended", "no_show", "enrolled", "declined", "negotiating", "human_task", "closed", "canceled"] as const;
export type VisitStatus = (typeof VISIT_STATUSES)[number];
export const VISIT_MESSAGE_KINDS = ["confirmation", "reminder", "no_show_invite", "post_visit_objection", "human_task"] as const;
export type VisitMessageKind = (typeof VISIT_MESSAGE_KINDS)[number];
export type VisitMessageReason = "scheduled" | "rescheduled" | "reminder_window" | "no_show" | "attended" | "negotiating" | "human_task";
export type VisitMessageStatus = "pending" | "simulated" | "blocked" | "canceled";

/**
 * O que a escola (ou a equipe, pelo que o responsável respondeu) pode informar a partir de cada
 * situação. As paradas do PDF: falta → reagendou (`reschedule`), recusou (`declined`) ou tarefa
 * humana; pós-visita → matriculou, negociação humana (`negotiating`) ou encerramento (`closed`).
 */
const NEXT: Readonly<Record<VisitStatus, readonly VisitStatus[]>> = {
  scheduled: ["confirmed", "attended", "no_show", "enrolled", "declined", "canceled"],
  confirmed: ["attended", "no_show", "enrolled", "declined", "canceled"],
  attended: ["enrolled", "negotiating", "closed", "human_task"],
  no_show: ["declined", "human_task"],
  negotiating: ["enrolled", "closed"],
  human_task: ["enrolled", "declined", "closed"],
  enrolled: [], declined: [], closed: [], canceled: [],
};
/** De onde se pode marcar um novo horário. */
const RESCHEDULABLE: ReadonlySet<VisitStatus> = new Set(["scheduled", "confirmed", "no_show", "human_task"]);
/** Presença e matrícula só depois da hora da visita. */
const AFTER_START: ReadonlySet<VisitStatus> = new Set(["attended", "no_show", "enrolled"]);

export const nextVisitStatuses = (status: VisitStatus): readonly VisitStatus[] => NEXT[status];
export const canRescheduleVisit = (status: VisitStatus): boolean => RESCHEDULABLE.has(status);

/** O que entra na fila quando a visita chega a cada situação (sem contar o lembrete, que depende do horário). */
const QUEUED_ON: Partial<Record<VisitStatus, { kind: VisitMessageKind; reason: VisitMessageReason }>> = {
  no_show: { kind: "no_show_invite", reason: "no_show" },
  attended: { kind: "post_visit_objection", reason: "attended" },
  negotiating: { kind: "human_task", reason: "negotiating" },
  human_task: { kind: "human_task", reason: "human_task" },
};
const POST_VISIT_OBJECTION_DELAY_MS = 24 * 3_600_000;

/** Onde a oportunidade ligada deve chegar. Sem entrada, a etapa não muda. */
const FUNNEL_TARGET: Partial<Record<VisitStatus, { stage: FunnelStage; reason: string }>> = {
  scheduled: { stage: "scheduled", reason: "visit_scheduled" },
  attended: { stage: "visited", reason: "visit_attended" },
  no_show: { stage: "no_show", reason: "visit_no_show" },
  negotiating: { stage: "negotiating", reason: "visit_negotiating" },
  enrolled: { stage: "enrolled", reason: "visit_enrolled" },
  declined: { stage: "lost", reason: "visit_declined" },
  closed: { stage: "lost", reason: "visit_closed" },
};

// --- configuração -----------------------------------------------------------------------------

export interface VisitSettings { enabled: boolean; reminderHours: number }
export const visitSettingsSchema = z.object({ enabled: z.boolean(), reminderHours: z.number().int().min(1).max(168).optional() }).strict();

export async function visitSettings(q: OrgQuery): Promise<VisitSettings> {
  const row = await q.one<{ enabled: boolean; reminderHours: number }>(`select enabled, reminder_hours as "reminderHours" from visit_settings`);
  return { enabled: row?.enabled === true, reminderHours: row?.reminderHours ?? 24 };
}

export async function saveVisitSettings(q: OrgQuery, input: z.output<typeof visitSettingsSchema>, actorId: string, at: Date): Promise<VisitSettings> {
  await lock(q);
  const current = await visitSettings(q);
  const values = [input.enabled, input.reminderHours ?? current.reminderHours, at, actorId];
  const updated = await q.exec("update visit_settings set enabled=$1, reminder_hours=$2, updated_at=$3, updated_by=$4", values);
  if (updated === 0) await q.exec("insert into visit_settings (enabled, reminder_hours, updated_at, updated_by, organization_id) values ($1,$2,$3,$4,$5)", [...values, q.organizationId]);
  return visitSettings(q);
}

async function requireEnabled(q: OrgQuery): Promise<VisitSettings> {
  const settings = await visitSettings(q);
  if (!settings.enabled) throw new VisitError("module_disabled");
  return settings;
}

/** Serializa o módulo na mesma empresa; nunca trava outra. */
async function lock(q: OrgQuery): Promise<void> {
  await q.exec("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`visits:${q.organizationId}`]);
}

// --- fila simulada -----------------------------------------------------------------------------

/**
 * Assenta a fila na hora `at`: o que venceu vira `simulated` (seria mandado na hora marcada), ou
 * `blocked` se o telefone está na lista de não ligar ou o contato do funil pediu para sair. A tarefa
 * humana é interna e nunca é bloqueada. Idempotente: roda no começo de toda operação do módulo.
 */
async function settle(q: OrgQuery, at: Date): Promise<void> {
  const realSend = await realSendEnabled(q);
  const pending = await q.many<{ id: string; kind: VisitMessageKind; phone: string }>(
    `select m.id, m.kind, v.phone_e164 as phone from school_visit_messages m join school_visits v on v.id = m.visit_id
      where m.status = 'pending' and m.due_at <= $1 for update of m`, [at]);
  for (const message of pending) {
    if (message.kind === "human_task") {
      await q.exec("update school_visit_messages set status='simulated', settled_at=due_at where id=$1", [message.id]);
      continue;
    }
    // Enquanto a chave está desligada a fila permanece explicitamente simulada. Ao sair do modo
    // teste, o mesmo portão de WhatsApp passa a decidir se a mensagem pode vencer.
    const decision = await checkSendAllowed(q, message.phone, "whatsapp", { now: () => at }, { simulated: !realSend });
    const allowed = decision.allowed || (!realSend && decision.code === "outside_window");
    await q.exec("update school_visit_messages set status=$2, settled_at=due_at where id=$1", [message.id, allowed ? "simulated" : "blocked"]);
  }
}

async function queue(q: OrgQuery, visitId: string, kind: VisitMessageKind, reason: VisitMessageReason, dueAt: Date, at: Date): Promise<void> {
  await q.exec(
    `insert into school_visit_messages (organization_id, visit_id, kind, reason, due_at, visit_starts_at, created_at)
     select organization_id, id, $2, $3, $4, starts_at, $5 from school_visits where id = $1`,
    [visitId, kind, reason, dueAt, at]);
}

/** O que ainda não venceu deixa de valer: a visita mudou antes da hora. */
async function cancelPending(q: OrgQuery, visitId: string, at: Date): Promise<void> {
  await q.exec("update school_visit_messages set status='canceled', settled_at=$2 where visit_id=$1 and status='pending'", [visitId, at]);
}

/** Confirmação na hora e lembrete `reminderHours` antes. Lembrete que já teria passado não entra: a confirmação cobre. */
async function queueBooking(q: OrgQuery, visitId: string, startsAt: Date, reason: "scheduled" | "rescheduled", settings: VisitSettings, at: Date): Promise<void> {
  await queue(q, visitId, "confirmation", reason, at, at);
  const remindAt = new Date(startsAt.getTime() - settings.reminderHours * 3_600_000);
  if (remindAt.getTime() > at.getTime()) await queue(q, visitId, "reminder", "reminder_window", remindAt, at);
}

// --- funil ------------------------------------------------------------------------------------

/** O caminho mais curto no funil até a etapa, pelas transições válidas; nulo se não há. */
function funnelPath(from: FunnelStage, to: FunnelStage): FunnelStage[] | null {
  if (from === to) return [];
  const previous = new Map<FunnelStage, FunnelStage>([[from, from]]);
  const queue: FunnelStage[] = [from];
  const stages: FunnelStage[] = ["new", "contacted", "qualified", "scheduled", "visited", "negotiating", "enrolled", "no_response", "no_show", "lost", "ineligible", "opt_out"];
  while (queue.length > 0) {
    const current = queue.shift() as FunnelStage;
    for (const next of stages) {
      if (previous.has(next) || !canTransition(current, next)) continue;
      previous.set(next, current);
      if (next === to) {
        const path: FunnelStage[] = [to];
        let step = current;
        while (step !== from) { path.unshift(step); step = previous.get(step) as FunnelStage; }
        return path;
      }
      queue.push(next);
    }
  }
  return null;
}

/**
 * Leva a oportunidade ligada à etapa da visita, pelo funil (o mesmo histórico e as mesmas travas de
 * opt-out). Sem quem assinar (chave sem criador), sem caminho, ou contato excluído: a etapa fica.
 */
async function syncFunnel(q: OrgQuery, opportunityId: string | null, status: VisitStatus, actorId: string | null, at: Date): Promise<void> {
  const target = FUNNEL_TARGET[status];
  if (!opportunityId || !target || !actorId) return;
  const current = await q.one<{ stage: FunnelStage }>("select stage from funnel_opportunities where id=$1", [opportunityId]);
  const path = current ? funnelPath(current.stage, target.stage) : null;
  if (!path) return;
  for (const stage of path) {
    try {
      await transitionFunnel(q, opportunityId, stage, actorId, at, target.reason);
    } catch (error) {
      // A recusa do funil é decidida antes de qualquer escrita: a transação segue sã.
      if (!(error instanceof FunnelError)) throw error;
      return;
    }
  }
}

/** Quem assina no funil: a pessoa, ou quem criou a chave de API. */
async function actorOf(q: OrgQuery, actor: VisitActor): Promise<string | null> {
  if (actor.userId) return actor.userId;
  if (!actor.apiKeyId) return null;
  // Criador desativado não assina: sem criador ativo a etapa do funil não muda.
  return (await q.one<{ createdBy: string }>(
    `select k.created_by as "createdBy" from api_keys k join users u on u.id = k.created_by where k.id=$1 and u.disabled_at is null`, [actor.apiKeyId]))?.createdBy ?? null;
}

// --- visitas ----------------------------------------------------------------------------------

export interface VisitActor { userId?: string; apiKeyId?: string }

const phoneSchema = z.string().trim().max(40).transform((raw, ctx) => {
  const phone = toE164(raw);
  if (phone === null) { ctx.addIssue({ code: "custom", message: "invalid_phone" }); return z.NEVER; }
  return phone;
});
const requestKeySchema = z.string().trim().min(1).max(200);

export const visitCreateSchema = z.object({
  guardianName: z.string().trim().min(1).max(200).optional(),
  phone: phoneSchema.optional(),
  startsAt: z.iso.datetime({ offset: true }),
  appointmentRef: z.string().trim().min(1).max(200).optional(),
  opportunityId: z.uuid().optional(),
  requestKey: requestKeySchema.optional(),
}).strict().refine((v) => v.opportunityId !== undefined || (v.guardianName !== undefined && v.phone !== undefined), { message: "guardianName and phone, or opportunityId" });
export type VisitCreateInput = z.output<typeof visitCreateSchema>;

export const visitReportSchema = z.discriminatedUnion("status", [
  z.object({ status: z.enum(VISIT_STATUSES.filter((s) => s !== "scheduled") as [Exclude<VisitStatus, "scheduled">, ...Exclude<VisitStatus, "scheduled">[]]), requestKey: requestKeySchema.optional() }).strict(),
  // Reagendou: o responsável escolheu outro horário (o mesmo vale para a escola remarcar).
  z.object({ status: z.literal("scheduled"), startsAt: z.iso.datetime({ offset: true }), requestKey: requestKeySchema.optional() }).strict(),
]);
export type VisitReportInput = z.output<typeof visitReportSchema>;

export interface Visit {
  id: string;
  opportunityId: string | null;
  guardianName: string;
  phone: string;
  startsAt: Date;
  appointmentRef: string | null;
  status: VisitStatus;
  createdAt: Date;
  updatedAt: Date;
  /** O que pode ser informado agora. */
  next: readonly VisitStatus[];
  canReschedule: boolean;
}
const VISIT_SQL = `select id, opportunity_id as "opportunityId", guardian_name as "guardianName", phone_e164 as phone, starts_at as "startsAt",
  appointment_ref as "appointmentRef", status, created_at as "createdAt", updated_at as "updatedAt" from school_visits`;
const view = (row: Omit<Visit, "next" | "canReschedule">): Visit => ({ ...row, next: NEXT[row.status], canReschedule: RESCHEDULABLE.has(row.status) });

async function loadVisit(q: OrgQuery, id: string, forUpdate = false): Promise<Visit | null> {
  const row = await q.one<Omit<Visit, "next" | "canReschedule">>(`${VISIT_SQL} where id=$1${forUpdate ? " for update" : ""}`, [id]);
  return row ? view(row) : null;
}

/** A oportunidade do funil deste telefone, se houver exatamente uma em aberto. Nunca cria contato. */
async function openOpportunityOf(q: OrgQuery, phone: string): Promise<string | null> {
  const rows = await q.many<{ id: string }>(
    `select o.id from funnel_opportunities o join funnel_contacts c on c.id = o.contact_id
      where c.phone_e164 = $1 and o.stage not in ('enrolled','lost','ineligible','opt_out')`, [phone]);
  return rows.length === 1 ? (rows[0]?.id ?? null) : null;
}

/**
 * Grava a visita marcada (dentro de `withOrg`) e põe na fila a confirmação e o lembrete. A mesma
 * `requestKey` devolve a mesma visita (`replay`); com outro conteúdo, recusa.
 */
export async function createVisit(q: OrgQuery, input: VisitCreateInput, actor: VisitActor, at: Date): Promise<{ visit: Visit; replay: boolean }> {
  await lock(q);
  const settings = await requireEnabled(q);
  await settle(q, at);
  const startsAt = new Date(input.startsAt);
  let name = input.guardianName ?? null;
  let phone = input.phone ?? null;
  let opportunityId = input.opportunityId ?? null;
  if (opportunityId) {
    const contact = await q.one<{ name: string; phone: string }>(
      `select c.name, c.phone_e164 as phone from funnel_opportunities o join funnel_contacts c on c.id = o.contact_id where o.id = $1`, [opportunityId]);
    if (!contact) throw new VisitError("opportunity_not_found");
    if (phone !== null && phone !== contact.phone) throw new VisitError("opportunity_phone_mismatch");
    name ??= contact.name;
    phone = contact.phone;
  } else if (phone !== null) {
    opportunityId = await openOpportunityOf(q, phone);
  }
  if (name === null || phone === null) throw new VisitError("guardian_required");
  if (input.requestKey) {
    const prior = await q.one<{ id: string }>("select id from school_visits where request_key=$1", [input.requestKey]);
    if (prior) {
      const visit = await loadVisit(q, prior.id);
      if (!visit) throw new VisitError("not_found");
      const same = visit.phone === phone && visit.guardianName === name && visit.startsAt.getTime() === startsAt.getTime() && visit.opportunityId === opportunityId
        && visit.appointmentRef === (input.appointmentRef ?? null);
      if (!same) throw new VisitError("idempotency_conflict");
      return { visit, replay: true };
    }
    // A chave já usada num relato (POST /visits/[id]) não vale para criar.
    if (await q.one("select 1 as x from school_visit_events where request_key=$1", [input.requestKey])) throw new VisitError("idempotency_conflict");
  }
  const row = await q.one<{ id: string }>(
    `insert into school_visits (organization_id, opportunity_id, guardian_name, phone_e164, starts_at, appointment_ref, request_key, created_at, updated_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$8) returning id`,
    [q.organizationId, opportunityId, name, phone, startsAt, input.appointmentRef ?? null, input.requestKey ?? null, at]);
  if (!row) throw new VisitError("create_failed");
  await recordVisitEvent(q, row.id, null, "scheduled", startsAt, actor, null, at);
  await queueBooking(q, row.id, startsAt, "scheduled", settings, at);
  await syncFunnel(q, opportunityId, "scheduled", await actorOf(q, actor), at);
  const visit = await loadVisit(q, row.id);
  if (!visit) throw new VisitError("create_failed");
  return { visit, replay: false };
}

async function recordVisitEvent(q: OrgQuery, visitId: string, from: VisitStatus | null, to: VisitStatus, startsAt: Date | null, actor: VisitActor, requestKey: string | null, at: Date): Promise<void> {
  await q.exec(
    `insert into school_visit_events (organization_id, visit_id, from_status, to_status, starts_at, at, actor_user_id, reported_by_key_id, request_key)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [q.organizationId, visitId, from, to, startsAt, at, actor.userId ?? null, actor.apiKeyId ?? null, requestKey]);
}

/**
 * A escola informa o que aconteceu (dentro de `withOrg`): confirmou, compareceu, faltou, matriculou,
 * recusou, negociação humana, tarefa humana, encerrou, cancelou, ou um novo horário (`scheduled` com
 * `startsAt`). Cancela o que ainda não venceu na fila e põe o próximo passo do playbook. A mesma
 * `requestKey` devolve a visita sem mudar nada (`replay`); usada para outro pedido, recusa.
 */
export async function reportVisit(q: OrgQuery, visitId: string, input: VisitReportInput, actor: VisitActor, at: Date): Promise<{ visit: Visit; replay: boolean }> {
  await lock(q);
  const settings = await requireEnabled(q);
  await settle(q, at);
  const startsAt = input.status === "scheduled" ? new Date(input.startsAt) : null;
  if (input.requestKey) {
    // A chave já usada para criar uma visita (POST /visits) não vale para relatar.
    if (await q.one("select 1 as x from school_visits where request_key=$1", [input.requestKey])) throw new VisitError("idempotency_conflict");
    const prior = await q.one<{ visitId: string; to: VisitStatus; startsAt: Date | null }>(
      `select visit_id as "visitId", to_status as "to", starts_at as "startsAt" from school_visit_events where request_key=$1`, [input.requestKey]);
    if (prior) {
      if (prior.visitId !== visitId || prior.to !== input.status || (startsAt !== null && prior.startsAt?.getTime() !== startsAt.getTime())) throw new VisitError("idempotency_conflict");
      const visit = await loadVisit(q, visitId);
      if (!visit) throw new VisitError("not_found");
      return { visit, replay: true };
    }
  }
  const visit = await loadVisit(q, visitId, true);
  if (!visit) throw new VisitError("not_found");
  if (startsAt) {
    if (!RESCHEDULABLE.has(visit.status)) throw new VisitError("invalid_transition");
    if (startsAt.getTime() <= at.getTime()) throw new VisitError("starts_in_the_past");
  } else {
    if (!NEXT[visit.status].includes(input.status)) throw new VisitError("invalid_transition");
    if (AFTER_START.has(input.status) && at.getTime() < visit.startsAt.getTime()) throw new VisitError("visit_not_started");
  }
  await q.exec("update school_visits set status=$2, starts_at=coalesce($3, starts_at), updated_at=$4 where id=$1", [visitId, input.status, startsAt, at]);
  await recordVisitEvent(q, visitId, visit.status, input.status, startsAt, actor, input.requestKey ?? null, at);
  // O que estava para sair e não saiu deixa de valer: a situação mudou.
  if (input.status !== "confirmed") await cancelPending(q, visitId, at);
  if (startsAt) await queueBooking(q, visitId, startsAt, "rescheduled", settings, at);
  const queued = QUEUED_ON[input.status];
  if (queued) await queue(q, visitId, queued.kind, queued.reason, input.status === "attended" ? new Date(at.getTime() + POST_VISIT_OBJECTION_DELAY_MS) : at, at);
  await syncFunnel(q, visit.opportunityId, input.status, await actorOf(q, actor), at);
  await settle(q, at);
  const updated = await loadVisit(q, visitId);
  if (!updated) throw new VisitError("not_found");
  return { visit: updated, replay: false };
}

// --- visão do painel --------------------------------------------------------------------------

export interface VisitMessage {
  id: string;
  visitId: string;
  kind: VisitMessageKind;
  reason: VisitMessageReason;
  dueAt: Date;
  status: VisitMessageStatus;
  settledAt: Date | null;
  /** Para a tela montar o texto que seria mandado. */
  guardianName: string;
  startsAt: Date;
}
export interface VisitOverview { settings: VisitSettings; visits: Visit[]; messages: VisitMessage[] }

/** Desligado, devolve só a configuração: nenhum dado do módulo sai. Assenta a fila na hora `at`. */
export async function visitOverview(q: OrgQuery, at: Date): Promise<VisitOverview> {
  const settings = await visitSettings(q);
  if (!settings.enabled) return { settings, visits: [], messages: [] };
  await settle(q, at);
  const visits = (await q.many<Omit<Visit, "next" | "canReschedule">>(`${VISIT_SQL} order by starts_at desc, id limit 500`)).map(view);
  const messages = await q.many<VisitMessage>(
    `select m.id, m.visit_id as "visitId", m.kind, m.reason, m.due_at as "dueAt", m.status, m.settled_at as "settledAt",
            v.guardian_name as "guardianName", m.visit_starts_at as "startsAt"
       from school_visit_messages m join school_visits v on v.id = m.visit_id
      order by m.due_at desc, m.created_at desc, m.id limit 500`);
  return { settings, visits, messages };
}
