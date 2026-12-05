import { campaignInputSchema, campaignOverview, campaignSettingsSchema, createCampaign, saveCampaignSettings } from "@ozavo/core";
import { campaignHandle } from "../../../../server/campaigns";

export const GET = campaignHandle({ access: "see" }, ({ q }) => campaignOverview(q));
export const PUT = campaignHandle({ body: campaignSettingsSchema, access: "operate" }, ({ q, body, session, deps }) => saveCampaignSettings(q, body, session.userId, deps.clock.now()));
/** Cria a campanha em rascunho. Nada é calculado, agendado ou enviado. */
export const POST = campaignHandle({ body: campaignInputSchema, access: "operate" }, ({ q, body, session, deps }) => createCampaign(q, body, session.userId, deps.clock.now()));
