import { manualFeedbackSchema, recordContactFeedback } from "@ozavo/core";
import { surveyHandle } from "../../../../../server/surveys";

/** Feedback explícito dito fora da pesquisa, ligado ao contato. */
export const POST = surveyHandle({ body: manualFeedbackSchema, access: "operate" }, ({ q, body, session, deps }) => recordContactFeedback(q, body, session.userId, deps.clock.now()));
