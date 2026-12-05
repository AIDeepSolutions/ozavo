import { getPlanSubscription, recordMessageUsage, runCampaigns } from "@ozavo/core";
import { campaignHandle } from "../../../../../server/campaigns";

/** Dispara em SIMULAÇÃO os itens vencidos: cada disparo é só um toque gravado, nada sai. */
export const POST = campaignHandle({ access: "operate" }, async ({ q, deps }) => {
  const now = deps.clock.now();
  const result = await runCampaigns(q, now);
  if (result.textSent > 0 && await getPlanSubscription(q)) {
    await recordMessageUsage(q, now, { textCredits: result.textSent, sends: result.textSent });
  }
  return result;
});
