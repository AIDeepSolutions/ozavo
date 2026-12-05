import { createVisit, visitCreateSchema, visitOverview, visitSettingsSchema, saveVisitSettings } from "@ozavo/core";
import { bearerOf, handleApiKey } from "../../../../server/api-auth";
import { ApiError, type RouteContext } from "../../../../server/context";
import { requestKeyOf, visitFailure, visitsHandle } from "../../../../server/visits";

export const GET = visitsHandle({}, ({ q, deps }) => visitOverview(q, deps.clock.now()));

export const PUT = visitsHandle({ body: visitSettingsSchema, configure: true }, ({ q, body, session, deps }) => saveVisitSettings(q, body, session.userId, deps.clock.now()));

const fromPanel = visitsHandle({ body: visitCreateSchema }, async ({ q, body, request, session, deps }) => {
  const requestKey = requestKeyOf(request, body);
  return createVisit(q, { ...body, ...(requestKey ? { requestKey } : {}) }, { userId: session.userId }, deps.clock.now());
});

/**
 * A escola informa uma visita marcada por sistema de fora, com chave `visits:report`. Exige
 * `Idempotency-Key` (ou `requestKey`): a mesma chave devolve a mesma visita, sem duplicar.
 */
const fromApi = handleApiKey({ scope: "visits:report", body: visitCreateSchema }, async ({ key, body, request, deps, org }) => {
  const requestKey = requestKeyOf(request, body);
  if (!requestKey) throw new ApiError(400, "idempotency_key_required", "Send the Idempotency-Key header.");
  try {
    const result = await org((q) => createVisit(q, { ...body, requestKey }, { apiKeyId: key.id }, deps.clock.now()));
    return { status: result.replay ? 200 : 201, data: result };
  } catch (error) {
    throw visitFailure(error);
  }
});

export const POST = (request: Request, context: RouteContext): Promise<Response> =>
  bearerOf(request) === undefined ? fromPanel(request, context) : fromApi(request);
