import { leadOverview, leadSettingsSchema, saveLeadSettings } from "@ozavo/core";
import { leadHandle } from "../../../../server/leads";

export const GET = leadHandle({}, ({ q }) => leadOverview(q));
export const PUT = leadHandle({ body: leadSettingsSchema, operate: true }, ({ q, body, session, deps }) => saveLeadSettings(q, body, session.userId, deps.clock.now()));
