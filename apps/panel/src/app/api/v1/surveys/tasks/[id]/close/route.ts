import { closeRetentionTask } from "@ozavo/core";
import { surveyHandle } from "../../../../../../../server/surveys";

/** Fecha a tarefa humana depois que a escola agiu: dono, administrador ou gestor (RF-11). */
export const POST = surveyHandle({ access: "handle" }, async ({ q, params, session, deps }) => {
  await closeRetentionTask(q, params.id ?? "", session.userId, deps.clock.now());
  return { closed: true };
});
