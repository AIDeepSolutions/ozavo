import { campaignEventSchema, simulateCampaignEvent } from "@ozavo/core";
import { campaignHandle } from "../../../../../../server/campaigns";

/** Informa o retorno SIMULADO do último disparo do item (entrega, erro, resposta, saída, opt-out). */
export const POST = campaignHandle({ body: campaignEventSchema, access: "operate" }, ({ q, params, body, deps }) => simulateCampaignEvent(q, params.id ?? "", body.event, deps.clock.now()));
