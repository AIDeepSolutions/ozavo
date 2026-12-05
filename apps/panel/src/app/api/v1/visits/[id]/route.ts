import { reportVisit, visitReportSchema } from "@ozavo/core";
import { bearerOf, handleApiKey } from "../../../../../server/api-auth";
import { ApiError, notFound, type RouteContext } from "../../../../../server/context";
import { requestKeyOf, visitFailure, visitsHandle } from "../../../../../server/visits";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Confirmação, presença, falta, matrícula, recusa, negociação ou tarefa humana, encerramento ou novo horário. */
const fromPanel = visitsHandle({ body: visitReportSchema }, async ({ q, body, request, params, session, deps }) => {
  const requestKey = requestKeyOf(request, body);
  return reportVisit(q, params.id!, { ...body, ...(requestKey ? { requestKey } : {}) }, { userId: session.userId }, deps.clock.now());
});

/** A mesma coisa por sistema de fora, com chave `visits:report` e `Idempotency-Key` obrigatória. */
const fromApi = (id: string) => handleApiKey({ scope: "visits:report", body: visitReportSchema }, async ({ key, body, request, deps, org }) => {
  const requestKey = requestKeyOf(request, body);
  if (!requestKey) throw new ApiError(400, "idempotency_key_required", "Send the Idempotency-Key header.");
  if (!UUID.test(id)) throw notFound();
  try {
    const result = await org((q) => reportVisit(q, id, { ...body, requestKey }, { apiKeyId: key.id }, deps.clock.now()));
    return { data: result };
  } catch (error) {
    throw visitFailure(error);
  }
});

export const POST = async (request: Request, context: RouteContext): Promise<Response> =>
  bearerOf(request) === undefined ? fromPanel(request, context) : fromApi((await context.params)?.id ?? "")(request);
