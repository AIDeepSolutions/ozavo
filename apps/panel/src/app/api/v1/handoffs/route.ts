import { HANDOFF_REASON_MAX, HANDOFF_SUMMARY_MAX, listHandoffs, requestHandoff, type HandoffView } from "@ozavo/core";
import { z } from "zod";
import { ApiError, handle } from "../../../../server/context";
import { canForceRelease, handoffHistory } from "../../../../server/handoffs";

const VIEWS = ["open", "mine", "closed"] as const;
const body = z.object({ phone: z.string().trim().min(1).max(40), reason: z.string().trim().min(1).max(HANDOFF_REASON_MAX), summary: z.string().trim().min(1).max(HANDOFF_SUMMARY_MAX) }).strict();

/** A fila de atendimento humano de texto: abertas, as minhas ou as encerradas, com a linha do tempo de cada uma. */
export const GET = handle({ capability: "handoff.work" }, async ({ q, url, session }) => {
  const view = (url.searchParams.get("view") ?? "open") as HandoffView;
  if (!VIEWS.includes(view as (typeof VIEWS)[number])) throw new ApiError(400, "validation_error", `view: unknown view "${view}"`);
  const items = await listHandoffs(q, view, session.userId);
  const history = await handoffHistory(q, items.map((item) => item.id));
  return { items: items.map((item) => ({ ...item, history: history.filter((entry) => entry.handoffId === item.id) })), canForceRelease: canForceRelease(session), userId: session.userId };
});

/** Alguém da equipe põe uma conversa na fila (o agente faz o mesmo sozinho quando não sabe responder). */
export const POST = handle({ capability: "handoff.work", body }, async ({ q, body: input, session, deps }) => {
  const result = await requestHandoff(q, { ...input, requestedBy: "staff" }, deps.clock.now(), session.userId);
  if ("error" in result) throw new ApiError(400, "validation_error", "phone: must be a valid phone number");
  return result.handoff;
});
