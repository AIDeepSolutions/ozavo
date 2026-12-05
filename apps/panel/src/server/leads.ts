import { LeadError } from "@ozavo/core";
import type { ZodType, z } from "zod";
import { canOperateLeads, canSeeLeads } from "../ui/lead-access";
import { ApiError, handle, type HandlerArgs, type RouteContext } from "./context";

/** Erro do módulo em resposta clara: inexistente 404, módulo desligado e estado inválido 409. */
export function leadFailure(error: unknown): never {
  if (!(error instanceof LeadError)) throw error;
  const status = error.message === "not_found" ? 404 : error.message === "notice_required" ? 400 : 409;
  throw new ApiError(status, error.message, "Lead capture refused the request.");
}

/** Toda rota de captura de leads do painel: sessão, lista de inclusão de papéis e erro do módulo. */
export function leadHandle<S extends ZodType = ZodType<undefined>>(options: { body?: S; operate?: boolean }, fn: (args: HandlerArgs<z.output<S>>) => Promise<unknown>): (request: Request, context: RouteContext) => Promise<Response> {
  // Operar: sem capacidade nenhum perfil passa, e `configure` barra o operador, tudo antes de ler o corpo.
  // Ver: `funnel.read` só deixa o perfil chegar aqui; quem decide é a lista de inclusão abaixo.
  const access = options.operate ? { configure: true } : { capability: "funnel.read" as const };
  return handle({ ...(options.body ? { body: options.body } : {}), ...access }, async (args) => {
    if (!(options.operate ? canOperateLeads(args.session.role) : canSeeLeads(args.session.role))) {
      throw new ApiError(403, "forbidden", "Your role cannot use lead capture. Ask an owner or admin.");
    }
    try {
      return await fn(args);
    } catch (error) {
      return leadFailure(error);
    }
  });
}
