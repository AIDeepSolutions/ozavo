import { INTEGRATION_REPROCESS_TASK, processQueuedIntegrationExceptions, withOrg } from "@ozavo/core";
import type { Routine } from "../types";

/** Consome as exceções reenfileiradas pela tela: acorda pela tarefa criada no reprocessamento, sem polling. */
const routine: Routine = {
  kind: INTEGRATION_REPROCESS_TASK,
  async run(task, deps) {
    await withOrg(deps.db, task.organizationId, (q) => processQueuedIntegrationExceptions(q, deps.clock.now()));
  },
};

export default routine;
