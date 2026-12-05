import { runCampaigns } from "@ozavo/core";
import { campaignHandle } from "../../../../../server/campaigns";

/** Dispara em SIMULAÇÃO os itens vencidos: cada disparo é só um toque gravado, nada sai. */
export const POST = campaignHandle({ access: "operate" }, ({ q, deps }) => runCampaigns(q, deps.clock.now()));
