import { INTEGRATION_RECONCILE_TASK, reconciliationReport, scheduleIntegrationReconciliation, withOrg } from "@ozavo/core";
import type { Routine } from "../types";

/** Reconciliação agendada: acorda por tarefa/notificação e nunca faz polling curto. */
const routine: Routine = {
  kind: INTEGRATION_RECONCILE_TASK,
  async run(task, deps) {
    const now = deps.clock.now();
    await withOrg(deps.db, task.organizationId, async (q) => {
      const [inbound, exceptions] = await Promise.all([
        q.many<{ id: string }>("select id from inbound_events where status = 'received' order by received_at limit 100"),
        q.many<{ id: string; reason: string }>("select id, reason from integration_exceptions where status = 'open' order by created_at limit 100"),
      ]);
      const divergences = [...inbound.map((row) => ({ type: "inbound_unprocessed", id: row.id })), ...exceptions.map((row) => ({ type: "open_exception", id: row.id, reason: row.reason }))];
      await reconciliationReport(q, { adapter: "integration-contract-v1", checked: inbound.length + exceptions.length, divergences, startedAt: now, finishedAt: deps.clock.now() });
      await scheduleIntegrationReconciliation(q, now);
    });
  },
};

export default routine;
