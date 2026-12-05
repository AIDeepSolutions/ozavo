import { toE164 } from "./phone";
import { recordOrgEvent } from "./events";
import type { OrgQuery } from "./types";

/**
 * Fila de atendimento humano para conversas de texto (RF-04). Uma conversa aberta (`waiting` ou
 * `attending`) suspende toda automação para aquele telefone: o portão de envio recusa
 * (`human_attending`), a rotina do agente de texto não responde e a campanha adia o contato.
 * Devolver (`closed`) retoma tudo na hora, sem outra ação.
 */
export type HandoffStatus = "waiting" | "attending" | "closed";
export type HandoffRequester = "agent" | "contact" | "staff";

export interface Handoff {
  id: string;
  phone: string;
  status: HandoffStatus;
  requestedBy: HandoffRequester;
  reason: string;
  summary: string;
  assignedUserId: string | null;
  assignedName: string | null;
  createdAt: Date;
  assumedAt: Date | null;
  closedAt: Date | null;
  closingNote: string | null;
}

export const HANDOFF_REASON_MAX = 300;
export const HANDOFF_SUMMARY_MAX = 1000;
export const HANDOFF_NOTE_MAX = 500;

const SELECT = `select h.id, h.phone_e164 as phone, h.status, h.requested_by as "requestedBy", h.reason, h.summary,
  h.assigned_user_id as "assignedUserId", u.name as "assignedName", h.created_at as "createdAt", h.assumed_at as "assumedAt",
  h.closed_at as "closedAt", h.closing_note as "closingNote"
  from human_handoffs h left join users u on u.id = h.assigned_user_id`;

/** Há um humano esperando ou atendendo este telefone? É o que o portão e as rotinas perguntam. */
export async function humanHandoffOpen(q: OrgQuery, phone: string): Promise<boolean> {
  const e164 = toE164(phone);
  if (e164 === null) return false;
  return (await q.one("select 1 as hit from human_handoffs where organization_id = $1 and phone_e164 = $2 and status <> 'closed'", [q.organizationId, e164])) !== null;
}

export type RequestHandoffResult = { handoff: Handoff; created: boolean } | { error: "invalid_phone" };

/** Põe a conversa na fila. Se já há uma aberta para o telefone, devolve a mesma (sem duplicar). */
export async function requestHandoff(q: OrgQuery, input: { phone: string; reason: string; summary: string; requestedBy: HandoffRequester }, at: Date, actorUserId: string | null = null): Promise<RequestHandoffResult> {
  const phone = toE164(input.phone);
  if (phone === null) return { error: "invalid_phone" };
  const inserted = await q.one<{ id: string }>(
    `insert into human_handoffs (organization_id, phone_e164, requested_by, reason, summary, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $6) on conflict (organization_id, phone_e164) where status <> 'closed' do nothing returning id`,
    [q.organizationId, phone, input.requestedBy, input.reason.slice(0, HANDOFF_REASON_MAX), input.summary.slice(0, HANDOFF_SUMMARY_MAX), at],
  );
  const row = await q.one<{ id: string }>("select id from human_handoffs where organization_id = $1 and phone_e164 = $2 and status <> 'closed'", [q.organizationId, phone]);
  if (row === null) throw new Error("Human handoff was not found after being requested");
  if (inserted !== null) await recordOrgEvent(q, "human_handoff_requested", { handoffId: row.id, requestedBy: input.requestedBy, reason: input.reason.slice(0, HANDOFF_REASON_MAX) }, at, actorUserId);
  return { handoff: (await getHandoff(q, row.id))!, created: inserted !== null };
}

export async function getHandoff(q: OrgQuery, id: string): Promise<Handoff | null> {
  return q.one<Handoff>(`${SELECT} where h.id = $1`, [id]);
}

export type HandoffView = "open" | "mine" | "closed";

/** A fila: abertas (as mais antigas primeiro), as do usuário, ou as encerradas (as mais novas primeiro). */
export async function listHandoffs(q: OrgQuery, view: HandoffView, userId: string): Promise<Handoff[]> {
  if (view === "closed") return q.many<Handoff>(`${SELECT} where h.status = 'closed' order by h.closed_at desc, h.id limit 200`);
  if (view === "mine") return q.many<Handoff>(`${SELECT} where h.status = 'attending' and h.assigned_user_id = $1 order by h.created_at, h.id limit 200`, [userId]);
  return q.many<Handoff>(`${SELECT} where h.status <> 'closed' order by h.created_at, h.id limit 200`);
}

export type HandoffChange = { ok: true; handoff: Handoff } | { ok: false; error: "not_found" | "already_assumed" | "already_closed" | "not_assigned" };

/** Assume a conversa: só quem está esperando pode ser assumida, e só por uma pessoa. */
export async function assumeHandoff(q: OrgQuery, id: string, userId: string, at: Date): Promise<HandoffChange> {
  const done = await q.exec("update human_handoffs set status = 'attending', assigned_user_id = $2, assumed_at = $3, updated_at = $3 where id = $1 and status = 'waiting'", [id, userId, at]);
  if (done === 1) {
    await recordOrgEvent(q, "human_handoff_assumed", { handoffId: id }, at, userId);
    return { ok: true, handoff: (await getHandoff(q, id))! };
  }
  const current = await getHandoff(q, id);
  if (current === null) return { ok: false, error: "not_found" };
  return { ok: false, error: current.status === "closed" ? "already_closed" : "already_assumed" };
}

/**
 * Devolve a conversa ao agente: fecha a fila (e a automação volta). Quem atende, ou quem pode
 * administrar (`force`), devolve; uma conversa ainda esperando também pode ser dispensada.
 */
export async function releaseHandoff(q: OrgQuery, id: string, input: { userId: string; note: string | null; force: boolean }, at: Date): Promise<HandoffChange> {
  const current = await getHandoff(q, id);
  if (current === null) return { ok: false, error: "not_found" };
  if (current.status === "closed") return { ok: false, error: "already_closed" };
  if (current.status === "attending" && current.assignedUserId !== input.userId && !input.force) return { ok: false, error: "not_assigned" };
  await q.exec("update human_handoffs set status = 'closed', closed_at = $2, closed_by = $3, closing_note = $4, updated_at = $2 where id = $1 and status <> 'closed'", [id, at, input.userId, input.note?.slice(0, HANDOFF_NOTE_MAX) ?? null]);
  await recordOrgEvent(q, "human_handoff_released", { handoffId: id, wasStatus: current.status }, at, input.userId);
  return { ok: true, handoff: (await getHandoff(q, id))! };
}

/** O que a automação deixou de fazer por causa do atendimento humano: fica na linha do tempo, sem texto da mensagem. */
export async function recordHandoffSuppressed(q: OrgQuery, what: "text_reply" | "send" | "campaign", at: Date, detail: Record<string, unknown> = {}): Promise<void> {
  await recordOrgEvent(q, "human_handoff_suppressed", { what, ...detail }, at);
}
