import { closeSurvey } from "@ozavo/core";
import { surveyHandle } from "../../../../../../server/surveys";

/** Encerra a pesquisa e cancela os convites que ainda esperam na fila. */
export const POST = surveyHandle({ access: "operate" }, ({ q, params, deps, session }) => closeSurvey(q, params.id ?? "", deps.clock.now(), session.userId));
