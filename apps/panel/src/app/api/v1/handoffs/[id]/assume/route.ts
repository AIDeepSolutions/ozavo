import { assumeHandoff } from "@ozavo/core";
import { ApiError, handle, notFound } from "../../../../../../server/context";

/** Assume a conversa: a automação para aquele telefone fica suspensa até a devolução. */
export const POST = handle({ capability: "handoff.work" }, async ({ q, params, session, deps }) => {
  const result = await assumeHandoff(q, params.id ?? "", session.userId, deps.clock.now());
  if (result.ok) return result.handoff;
  if (result.error === "not_found") throw notFound();
  if (result.error === "already_closed") throw new ApiError(409, "handoff_closed", "This conversation was already returned to the agent.");
  throw new ApiError(409, "handoff_assumed", "Someone else already took this conversation.");
});
