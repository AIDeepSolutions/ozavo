import { createSurvey, saveSurveySettings, surveyInputSchema, surveyOverview, surveySettingsSchema } from "@ozavo/core";
import { surveyHandle } from "../../../../server/surveys";

export const GET = surveyHandle({ access: "see" }, ({ q }) => surveyOverview(q));
export const PUT = surveyHandle({ body: surveySettingsSchema, access: "operate" }, ({ q, body, session, deps }) => saveSurveySettings(q, body, session.userId, deps.clock.now()));
/** Cria a pesquisa em rascunho. Ninguém é convidado ainda. */
export const POST = surveyHandle({ body: surveyInputSchema, access: "operate" }, ({ q, body, session, deps }) => createSurvey(q, body, session.userId, deps.clock.now()));
