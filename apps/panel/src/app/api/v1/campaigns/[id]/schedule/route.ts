import { scheduleCampaign } from "@ozavo/core";
import { z } from "zod";
import { campaignHandle } from "../../../../../../server/campaigns";

/** Agenda a campanha aprovada na próxima abertura da janela a partir de `startAt` (ou agora). */
const body = z.object({ startAt: z.iso.datetime({ offset: true }).optional() }).strict();
export const POST = campaignHandle({ body, access: "operate" }, ({ q, params, body, deps }) =>
  scheduleCampaign(q, params.id ?? "", deps.clock.now(), body.startAt ? new Date(body.startAt) : undefined));
