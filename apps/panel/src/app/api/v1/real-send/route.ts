import { getRealSendSetting, realSendInput, saveRealSendSetting } from "@ozavo/core";
import { handle } from "../../../../server/context";

export const GET = handle({ configure: true }, ({ q }) => getRealSendSetting(q));
export const PUT = handle({ body: realSendInput, configure: true }, ({ q, body, session, deps }) => saveRealSendSetting(q, body.enabled, session.userId, deps.clock.now()));
