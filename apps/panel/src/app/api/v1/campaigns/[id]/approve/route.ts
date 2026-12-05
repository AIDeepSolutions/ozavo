import { approveCampaign } from "@ozavo/core";
import { campaignHandle } from "../../../../../../server/campaigns";

/** Aprova a prévia: dono, administrador ou gestor da escola (RF-11). */
export const POST = campaignHandle({ access: "approve" }, ({ q, params, session, deps }) => approveCampaign(q, params.id ?? "", session.userId, deps.clock.now()));
