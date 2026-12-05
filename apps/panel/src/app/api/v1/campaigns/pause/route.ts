import { setCampaignPause } from "@ozavo/core";
import { z } from "zod";
import { campaignHandle } from "../../../../../server/campaigns";

/** Pausa global da empresa: enquanto valer, nenhuma campanha dispara. */
const body = z.object({ paused: z.boolean() }).strict();
export const POST = campaignHandle({ body, access: "operate" }, ({ q, body, session, deps }) => setCampaignPause(q, body.paused, session.userId, deps.clock.now()));
