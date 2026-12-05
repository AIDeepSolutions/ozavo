import { HANDOFF_NOTE_MAX, releaseHandoff } from "@ozavo/core";
import { z } from "zod";
import { ApiError, handle, notFound } from "../../../../../../server/context";
import { canForceRelease } from "../../../../../../server/handoffs";

const body = z.object({ note: z.string().trim().max(HANDOFF_NOTE_MAX).optional() }).strict();

/** Devolve a conversa ao agente: a automação volta para aquele telefone. Quem atende, ou o gestor, devolve. */
export const POST = handle({ capability: "handoff.work", body }, async ({ q, params, body: input, session, deps }) => {
  const result = await releaseHandoff(q, params.id ?? "", { userId: session.userId, note: input.note ?? null, force: canForceRelease(session) }, deps.clock.now());
  if (result.ok) return result.handoff;
  if (result.error === "not_found") throw notFound();
  if (result.error === "already_closed") throw new ApiError(409, "handoff_closed", "This conversation was already returned to the agent.");
  throw new ApiError(403, "forbidden", "This conversation is being attended by another person. Ask them or a manager.");
});
