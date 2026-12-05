import { answerSurveyInvite, surveyAnswerSchema } from "@ozavo/core";
import { surveyHandle } from "../../../../../../server/surveys";

/** Registra a resposta do responsável (informada à mão): feedback no contato e, se houver sinal, tarefa humana. */
export const POST = surveyHandle({ body: surveyAnswerSchema, access: "operate" }, ({ q, params, body, session, deps }) => answerSurveyInvite(q, params.id ?? "", body, session.userId, deps.clock.now()));
