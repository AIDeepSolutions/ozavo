import { recordOrgEvent } from "./events";
import type { OrgQuery } from "./types";

export function recordSurveyLifecycleEvent(q: OrgQuery, surveyId: string, action: "launch" | "close", at: Date, actorId: string): Promise<void> {
  return recordOrgEvent(q, "survey_lifecycle_changed", { surveyId, action }, at, actorId);
}
