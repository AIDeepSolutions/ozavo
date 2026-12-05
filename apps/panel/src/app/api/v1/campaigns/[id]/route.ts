import { campaignDetail, campaignInputSchema, updateCampaign } from "@ozavo/core";
import { campaignHandle } from "../../../../../server/campaigns";

export const GET = campaignHandle({ access: "see" }, ({ q, params }) => campaignDetail(q, params.id ?? ""));
/** Editar volta a campanha ao rascunho: prévia e aprovação precisam ser refeitas. */
export const PUT = campaignHandle({ body: campaignInputSchema, access: "operate" }, ({ q, params, body, deps }) => updateCampaign(q, params.id ?? "", body, deps.clock.now()));
