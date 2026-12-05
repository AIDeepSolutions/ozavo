import { discardIntegrationException, requeueIntegrationException } from "@ozavo/core";
import { z } from "zod";
import { ApiError, handle, notFound } from "../../../../../../server/context";

const body = z.object({ action: z.enum(["reprocess", "discard"]), reason: z.string().trim().min(1).max(500).optional() });

export const POST = handle({ configure: true, body }, async ({ q, params, body, deps, session }) => {
  const id = params.id ?? "";
  if (body.action === "reprocess") {
    if (!(await requeueIntegrationException(q, id, deps.clock.now()))) throw notFound();
    return { id, status: "queued" as const };
  }
  if (!body.reason) throw new ApiError(400, "validation_error", "reason is required when discarding an exception.");
  if (!(await discardIntegrationException(q, id, body.reason, deps.clock.now()))) throw notFound();
  return { id, status: "discarded" as const, discardedBy: session.userId };
});
