import { launchSurvey } from "@ozavo/core";
import { surveyHandle } from "../../../../../../server/surveys";

/** Põe os responsáveis elegíveis na fila SIMULADA. Nada é enviado nem ligado. */
export const POST = surveyHandle({ access: "operate" }, ({ q, params, deps, session }) => launchSurvey(q, params.id ?? "", deps.clock.now(), session.userId));
