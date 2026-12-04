import { FUNNEL_STAGES, FunnelError, transitionFunnel } from "@ozavo/core";
import { z } from "zod";
import { ApiError, handle } from "../../../../../../server/context";
export const POST = handle({ capability: "funnel.work", body: z.object({ stage: z.enum(FUNNEL_STAGES), reason: z.string().trim().max(500).default(""), reversalOf: z.uuid().optional() }) }, async ({ q, params, session, deps, body }) => {
  try { await transitionFunnel(q, params.id!, body.stage, session.userId, deps.clock.now(), body.reason, body.reversalOf); }
  catch (error) {
    if (error instanceof FunnelError) throw new ApiError(error.message === "not_found" ? 404 : 409, error.message, "Stage change refused. Check current stage and exclusions.");
    throw error;
  }
  return null;
});
