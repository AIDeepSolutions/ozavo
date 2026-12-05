import { SurveyError } from "@ozavo/core";
import type { ZodType, z } from "zod";
import { canHandleRetentionTasks, canOperateSurveys, canSeeSurveys } from "../ui/survey-access";
import { ApiError, handle, type HandlerArgs, type RouteContext } from "./context";

const BAD_REQUEST = new Set(["invalid_answer", "unknown_contact"]);

/** Erro do módulo em resposta clara: inexistente 404, pedido inválido 400, estado (desligado, pausa, já respondido) 409. */
export function surveyFailure(error: unknown): never {
  if (!(error instanceof SurveyError)) throw error;
  const status = error.message === "not_found" ? 404 : BAD_REQUEST.has(error.message) ? 400 : 409;
  throw new ApiError(status, error.message, "Surveys refused the request.");
}

type Access = "see" | "operate" | "handle";

/** Toda rota da pesquisa de satisfação: sessão, lista de inclusão de papéis e erro do módulo. */
export function surveyHandle<S extends ZodType = ZodType<undefined>>(options: { body?: S; access: Access }, fn: (args: HandlerArgs<z.output<S>>) => Promise<unknown>): (request: Request, context: RouteContext) => Promise<Response> {
  // Operar: `configure` barra o operador e os perfis sem capacidade antes de ler o corpo. Ver e tratar:
  // `funnel.read`. Quem decide de fato é a lista de inclusão abaixo.
  const gate = options.access === "operate" ? { configure: true } : { capability: "funnel.read" as const };
  const allowed = options.access === "operate" ? canOperateSurveys : options.access === "handle" ? canHandleRetentionTasks : canSeeSurveys;
  return handle({ ...(options.body ? { body: options.body } : {}), ...gate }, async (args) => {
    if (!allowed(args.session.role)) throw new ApiError(403, "forbidden", "Your role cannot do this in surveys. Ask an owner or admin.");
    try {
      return await fn(args);
    } catch (error) {
      return surveyFailure(error);
    }
  });
}
