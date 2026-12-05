import { surveyDetail, surveyInputSchema, updateSurvey } from "@ozavo/core";
import { surveyHandle } from "../../../../../server/surveys";

export const GET = surveyHandle({ access: "see" }, ({ q, params }) => surveyDetail(q, params.id ?? ""));
/** Só rascunho muda: depois do lançamento as perguntas ficam como foram vistas. */
export const PUT = surveyHandle({ body: surveyInputSchema, access: "operate" }, ({ q, params, body, deps }) => updateSurvey(q, params.id ?? "", body, deps.clock.now()));
