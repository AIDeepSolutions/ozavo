import { previewCampaign } from "@ozavo/core";
import { campaignHandle } from "../../../../../../server/campaigns";

/** Quem seria contatado e por quê. Nada é enviado. */
export const POST = campaignHandle({ access: "operate" }, ({ q, params, deps }) => previewCampaign(q, params.id ?? "", deps.clock.now()));
