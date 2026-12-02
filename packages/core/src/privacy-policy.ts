import { z } from "zod";
import { enqueueTask, TASKS_CHANNEL } from "./queue";
import { transcriptRetentionOf, transcriptRetentionSchema, TRANSCRIPT_RETENTION_SETTING, PURGE_TRANSCRIPTS_TASK } from "./retention";
import { withOrg, withSystem } from "./with-org";
import type { Db, OrgQuery } from "./types";

/** Padrão explícito e conservador: não começar exclusão nova ao atualizar uma instalação. */
export const DEFAULT_PERSONAL_DATA_RETENTION_DAYS = null;
export const PERSONAL_DATA_RETENTION_SETTING = "privacy.personal_data_retention_days";
export const PURGE_PERSONAL_DATA_TASK = "purge_personal_data";
export const LEGAL_BASIS_SETTING = "privacy.declared_legal_basis";
// Valida formato/tamanho da declaração, jamais sua adequação jurídica.
export const legalBasisSchema = z.string().trim().max(500);
export const personalDataRetentionSchema = transcriptRetentionSchema.nullable();
export function personalDataRetentionOf(stored: unknown): number | null {
  return transcriptRetentionOf(stored);
}

/** Uma corrente por organização/tipo; a alteração pela tela antecipa a passagem para agora. */
export async function schedulePrivacyPurge(q: OrgQuery, kind: typeof PURGE_PERSONAL_DATA_TASK | typeof PURGE_TRANSCRIPTS_TASK, at: Date, advance = false): Promise<void> {
  if (q.organizationId === "") throw new Error("schedulePrivacyPurge requires withOrg");
  await q.exec("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`${kind}:${q.organizationId}`]);
  const queued = await q.one<{ id: string }>("select id from tasks where kind = $1 and status = 'queued'", [kind]);
  if (!queued) await enqueueTask(q, { kind, payload: {}, runAt: at });
  else if (advance) {
    await q.exec("update tasks set run_at = least(run_at, $2) where id = $1", [queued.id, at]);
    await q.exec("select pg_notify($1, $2)", [TASKS_CHANNEL, queued.id]);
  }
}

/** Recupera correntes perdidas após falha/restauração, somente na partida, sem polling. */
export async function bootstrapPrivacyPurges(db: Db, at: Date): Promise<void> {
  const organizations = await withSystem(db, q => q.many<{ id: string }>("select id from organizations"));
  for (const { id } of organizations) await withOrg(db, id, async q => {
    const settings = await q.many<{ key: string; value: unknown }>("select key, value from settings where key = any($1)", [[PERSONAL_DATA_RETENTION_SETTING, TRANSCRIPT_RETENTION_SETTING]]);
    for (const setting of settings) {
      if (transcriptRetentionOf(setting.value) === null) continue;
      await schedulePrivacyPurge(q, setting.key === PERSONAL_DATA_RETENTION_SETTING ? PURGE_PERSONAL_DATA_TASK : PURGE_TRANSCRIPTS_TASK, at);
    }
  });
}
