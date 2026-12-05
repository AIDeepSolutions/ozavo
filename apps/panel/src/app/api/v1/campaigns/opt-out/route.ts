import { optOutCampaignContact } from "@ozavo/core";
import { z } from "zod";
import { campaignHandle } from "../../../../../server/campaigns";

/** Opt-out pedido por outro canal: persistente, cancela a cadência do contato em todas as campanhas. */
const body = z.object({ phone: z.string().min(1).max(40) }).strict();
export const POST = campaignHandle({ body, access: "operate" }, ({ q, body, deps }) => optOutCampaignContact(q, body.phone, deps.clock.now()));
