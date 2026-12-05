import { PERSONAL_DATA_RETENTION_SETTING, PURGE_PERSONAL_DATA_TASK, eraseRetainedCalls, eraseRetainedDebts, personalDataRetentionOf, recordOrgEvent, schedulePrivacyPurge, withOrg } from "@ozavo/core";
import type { Routine } from "../types";

const DAY_MS = 86400000;
const routine: Routine = {
  kind: PURGE_PERSONAL_DATA_TASK,
  async run(task, deps) {
    if (!deps.recordingsDir) throw new Error("Personal data purge needs a recordings directory");
    const now = deps.clock.now();
    // A corrente de amanhã sobrevive mesmo se esta passagem falhar e esgotar as tentativas.
    await withOrg(deps.db, task.organizationId, async q => {
      const stored = await q.one<{ value: unknown }>("select value from settings where key = $1", [PERSONAL_DATA_RETENTION_SETTING]);
      if (personalDataRetentionOf(stored?.value) !== null) await schedulePrivacyPurge(q, PURGE_PERSONAL_DATA_TASK, new Date(now.getTime() + DAY_MS));
    });
    await withOrg(deps.db, task.organizationId, async q => {
      // Relê na mesma transação do expurgo: desativar ou alongar o prazo não usa cópia velha.
      const stored = await q.one<{ value: unknown }>("select value from settings where key = $1 for share", [PERSONAL_DATA_RETENTION_SETTING]);
      const days = personalDataRetentionOf(stored?.value);
      if (days === null) return;
      const before = new Date(now.getTime() - days * DAY_MS);
      const calls = await eraseRetainedCalls(q, { dir: deps.recordingsDir ?? "", before, now });
      // A cobrança segue o mesmo prazo: débito sem atividade desde `before` sai com histórico e tarefas.
      const debts = await eraseRetainedDebts(q, { before });
      if (calls > 0 || debts > 0) await recordOrgEvent(q, "personal_data_purged", { calls, ...(debts > 0 && { debts }), retentionDays: days, before: before.toISOString() }, now);
    });
  },
};
export default routine;
