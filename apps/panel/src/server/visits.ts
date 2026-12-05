import { VisitError } from "@ozavo/core";
import type { ZodType, z } from "zod";
import { canConfigureVisits, canUseVisits } from "../ui/visits-access";
import { ApiError, handle, type HandlerArgs, type RouteContext } from "./context";

/** A recusa do módulo em resposta clara, igual pelo painel e pela chave de API. */
export function visitFailure(error: unknown): unknown {
  if (!(error instanceof VisitError)) return error;
  const status = error.message === "not_found" || error.message === "opportunity_not_found" ? 404 : error.message === "guardian_required" ? 400 : 409;
  return new ApiError(status, error.message, "Visits refused the request.");
}

/** A chave do pedido: no corpo (`requestKey`) ou no cabeçalho `Idempotency-Key`. */
export function requestKeyOf(request: Request, body: { requestKey?: string | undefined }): string | undefined {
  const header = request.headers.get("idempotency-key")?.trim().slice(0, 200);
  return body.requestKey ?? (header ? header : undefined);
}

/** Toda rota de visitas pela sessão passa por aqui: perfil por lista de inclusão e recusa do módulo. */
export function visitsHandle<S extends ZodType = ZodType<undefined>>(options: { body?: S; configure?: boolean }, fn: (args: HandlerArgs<z.output<S>>) => Promise<unknown>): (request: Request, context: RouteContext) => Promise<Response> {
  // Configurar não declara capacidade: nenhum perfil passa da porta, nem o gestor.
  return handle({ ...(options.body ? { body: options.body } : {}), ...(options.configure ? {} : { capability: "visits.work" as const }) }, async (args) => {
    const role = args.session.role;
    if (!canUseVisits(role) || (options.configure && !canConfigureVisits(role))) throw new ApiError(403, "forbidden", "Your role cannot use visits. Ask an owner or admin.");
    try {
      return await fn(args);
    } catch (error) {
      throw visitFailure(error);
    }
  });
}
