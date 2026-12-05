import { z } from "zod";
import { enqueueTask } from "./queue";
import type { Clock, OrgQuery } from "./types";

export const INTEGRATION_CONTRACT_VERSION = 1 as const;
export const INTEGRATION_RECONCILE_TASK = "reconcile_integrations" as const;
export const INTEGRATION_REPROCESS_TASK = "reprocess_integration_exceptions" as const;
const SUPPORTED_VERSIONS: Readonly<Record<string, readonly number[]>> = {
  "enrollment.updated": [1], "payment.updated": [1], "integration.failed": [1], "message.received": [1], "message.status": [1],
};
export class IntegrationVersionError extends Error {
  readonly event: string;
  readonly version: number;
  constructor(event: string, version: number) { super(`Unsupported integration event version: ${event} v${version}`); this.name = "IntegrationVersionError"; this.event = event; this.version = version; }
}
export function assertSupportedIntegrationVersion(event: string, version: number): void {
  const supported = SUPPORTED_VERSIONS[event] ?? [INTEGRATION_CONTRACT_VERSION];
  if (!supported.includes(version)) throw new IntegrationVersionError(event, version);
}
export const integrationEventSchema = z.object({
  id: z.uuid(), event: z.string().regex(/^[a-z][a-z0-9_.-]{2,79}$/), version: z.number().int().positive(),
  occurredAt: z.string().datetime(), source: z.string().min(1).max(80), organizationId: z.uuid(), data: z.record(z.string(), z.unknown()),
});
export type IntegrationEvent = z.infer<typeof integrationEventSchema>;
export const integrationInputSchema = z.object({
  source: z.string().regex(/^[a-z][a-z0-9_.:-]{0,79}$/), event: z.string().regex(/^[a-z][a-z0-9_.-]{2,79}$/),
  version: z.number().int().positive().default(INTEGRATION_CONTRACT_VERSION), externalId: z.string().min(1).max(200),
  idempotencyKey: z.string().min(1).max(200), data: z.record(z.string(), z.unknown()).default({}),
});
export type IntegrationInput = z.infer<typeof integrationInputSchema>;

export async function recordIntegrationEvent(q: OrgQuery, input: IntegrationInput, now: Date): Promise<{ id: string; replay: boolean; envelope: IntegrationEvent }> {
  const valid = integrationInputSchema.parse(input);
  assertSupportedIntegrationVersion(valid.event, valid.version);
  const prior = await q.one<{ id: string; event_id: string; event_name: string; version: number; source: string; payload: Record<string, unknown>; created_at: Date }>(
    "select id, event_id, event_name, version, source, payload, created_at from integration_events where idempotency_key = $1", [valid.idempotencyKey]);
  if (prior) return { id: prior.id, replay: true, envelope: envelope(q.organizationId, prior.event_id, prior.event_name, prior.version, prior.source, prior.payload, prior.created_at) };
  const row = await q.one<{ id: string; event_id: string; created_at: Date }>(
    "insert into integration_events (organization_id, event_name, version, source, idempotency_key, external_id, payload, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id,event_id,created_at",
    [q.organizationId, valid.event, valid.version, valid.source, valid.idempotencyKey, valid.externalId, JSON.stringify(valid.data), now]);
  if (!row) throw new Error("integration event was not recorded");
  return { id: row.id, replay: false, envelope: envelope(q.organizationId, row.event_id, valid.event, valid.version, valid.source, valid.data, row.created_at) };
}

function envelope(organizationId: string, id: string, event: string, version: number, source: string, data: Record<string, unknown>, at: Date): IntegrationEvent {
  return { id, event, version, occurredAt: at.toISOString(), source, organizationId, data };
}

export async function receiveIntegrationEvent(q: OrgQuery, input: IntegrationInput, now: Date): Promise<{ id: string; replay: boolean }> {
  const valid = integrationInputSchema.parse(input);
  assertSupportedIntegrationVersion(valid.event, valid.version);
  const prior = await q.one<{ id: string }>("select id from inbound_events where source = $1 and external_event_id = $2", [valid.source, valid.externalId]);
  if (prior) return { id: prior.id, replay: true };
  const row = await q.one<{ id: string }>(
    "insert into inbound_events (organization_id, source, external_event_id, idempotency_key, event_name, version, payload, received_at) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id",
    [q.organizationId, valid.source, valid.externalId, valid.idempotencyKey, valid.event, valid.version, JSON.stringify(valid.data), now]);
  if (!row) throw new Error("integration inbound event was not recorded");
  return { id: row.id, replay: false };
}

export async function listIntegrationExceptions(q: OrgQuery): Promise<unknown[]> {
  return q.many("select id, source, event_name as \"event\", reason, attempts, status, last_error as \"lastError\", created_at as \"createdAt\", updated_at as \"updatedAt\" from integration_exceptions where status in ('open','queued') order by created_at desc limit 200");
}
export async function queueIntegrationException(q: OrgQuery, input: { source: string; event: string; idempotencyKey: string; reason: string; payload?: object }, now: Date): Promise<string> {
  const row = await q.one<{ id: string }>("insert into integration_exceptions (organization_id, source, event_name, idempotency_key, reason, payload, created_at, updated_at) values ($1,$2,$3,$4,$5,$6,$7,$7) on conflict (organization_id,idempotency_key) do update set reason=excluded.reason, updated_at=excluded.updated_at returning id", [q.organizationId, input.source, input.event, input.idempotencyKey, input.reason.slice(0, 500), JSON.stringify(input.payload ?? {}), now]);
  if (!row) throw new Error("integration exception was not recorded");
  return row.id;
}
export async function requeueIntegrationException(q: OrgQuery, id: string, now: Date): Promise<boolean> {
  const changed = (await q.exec("update integration_exceptions set status='queued', attempts=attempts+1, updated_at=$3 where organization_id=$1 and id=$2 and status='open'", [q.organizationId, id, now])) === 1;
  if (changed) await enqueueTask(q, { kind: INTEGRATION_REPROCESS_TASK, payload: { exceptionId: id }, runAt: now });
  return changed;
}

export type IntegrationDirection = "outbound" | "inbound";
/**
 * Grava ou recebe o evento; falha de validação ou de versão NÃO derruba a transação: vira exceção na fila
 * (com a entrada completa guardada para o reprocessamento) e devolve `{ accepted: false }`.
 */
export async function ingestIntegration(q: OrgQuery, direction: IntegrationDirection, input: unknown, now: Date): Promise<{ accepted: true; id: string; replay: boolean } | { accepted: false; exceptionId: string; reason: string }> {
  try {
    const result = direction === "outbound" ? await recordIntegrationEvent(q, input as IntegrationInput, now) : await receiveIntegrationEvent(q, input as IntegrationInput, now);
    return { accepted: true, id: result.id, replay: result.replay };
  } catch (error) {
    if (!(error instanceof IntegrationVersionError) && !(error instanceof z.ZodError)) throw error;
    const raw = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
    const reason = error instanceof z.ZodError ? "invalid_input" : error.message;
    const text = (value: unknown, fallback: string): string => (typeof value === "string" && value ? value : fallback);
    const exceptionId = await queueIntegrationException(q, { source: text(raw.source, "unknown"), event: text(raw.event, "unknown"), idempotencyKey: `${direction}:${text(raw.idempotencyKey, "no-key")}`, reason, payload: { direction, input: raw } }, now);
    return { accepted: false, exceptionId, reason };
  }
}

/** Consome as exceções `queued`: repete a entrada guardada; sucesso resolve, falha volta para `open` com o erro. */
export async function processQueuedIntegrationExceptions(q: OrgQuery, now: Date): Promise<{ resolved: number; failed: number }> {
  const rows = await q.many<{ id: string; source: string; payload: { direction?: IntegrationDirection; input?: unknown } }>("select id, source, payload from integration_exceptions where status = 'queued' order by updated_at, id limit 100");
  let resolved = 0; let failed = 0;
  for (const row of rows) {
    const fail = async (message: string): Promise<void> => { failed += 1; await q.exec("update integration_exceptions set status='open', last_error=$3, updated_at=$4 where organization_id=$1 and id=$2", [q.organizationId, row.id, message.slice(0, 500), now]); };
    if (!(await integrationEnabled(q, row.source))) { await fail("integration_disabled"); continue; }
    const direction = row.payload.direction;
    if (direction !== "outbound" && direction !== "inbound") { await fail("payload_without_direction"); continue; }
    try {
      if (direction === "outbound") await recordIntegrationEvent(q, row.payload.input as IntegrationInput, now); else await receiveIntegrationEvent(q, row.payload.input as IntegrationInput, now);
      resolved += 1;
      await q.exec("update integration_exceptions set status='resolved', last_error=null, updated_at=$3 where organization_id=$1 and id=$2", [q.organizationId, row.id, now]);
    } catch (error) {
      if (!(error instanceof IntegrationVersionError) && !(error instanceof z.ZodError)) throw error;
      await fail(error instanceof z.ZodError ? "invalid_input" : error.message);
    }
  }
  return { resolved, failed };
}
export async function discardIntegrationException(q: OrgQuery, id: string, reason: string, now: Date): Promise<boolean> {
  return (await q.exec("update integration_exceptions set status='discarded', discarded_reason=$3, discarded_at=$4, updated_at=$4 where organization_id=$1 and id=$2 and status <> 'discarded'", [q.organizationId, id, reason.slice(0, 500), now])) === 1;
}

export async function reconciliationReport(q: OrgQuery, input: { adapter: string; checked: number; divergences: unknown[]; startedAt: Date; finishedAt: Date; error?: string }): Promise<string> {
  const row = await q.one<{ id: string }>("insert into integration_reconciliation_reports (organization_id, adapter, status, checked_count, divergence_count, divergences, started_at, finished_at, error) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id", [q.organizationId, input.adapter, input.error ? "failed" : "completed", input.checked, input.divergences.length, JSON.stringify(input.divergences), input.startedAt, input.finishedAt, input.error ?? null]);
  if (!row) throw new Error("reconciliation report was not recorded");
  return row.id;
}

export async function integrationEnabled(q: OrgQuery, source: string): Promise<boolean> {
  const row = await q.one<{ value: unknown }>("select value from settings where key = $1", [`integration.${source}.enabled`]);
  return row?.value === true;
}

export async function scheduleIntegrationReconciliation(q: OrgQuery, now: Date, intervalMs = 60 * 60 * 1000): Promise<string> {
  return enqueueTask(q, { kind: INTEGRATION_RECONCILE_TASK, payload: { scheduledBy: "integration-contract-v1" }, runAt: new Date(now.getTime() + intervalMs) });
}

export function defaultIntegrationClock(clock: Clock): Date { return clock.now(); }
