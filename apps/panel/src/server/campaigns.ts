import { CampaignError } from "@ozavo/core";
import type { ZodType, z } from "zod";
import { canApproveCampaigns, canOperateCampaigns, canSeeCampaigns } from "../ui/campaign-access";
import { ApiError, handle, type HandlerArgs, type RouteContext } from "./context";

const BAD_REQUEST = new Set(["channel_not_allowed", "invalid_outcome", "unknown_contacts", "invalid_phone", "playbook_immutable"]);

/** Erro do módulo em resposta clara: inexistente 404, pedido inválido 400, estado (desligado, sem prévia, sem aprovação) 409. */
export function campaignFailure(error: unknown): never {
  if (!(error instanceof CampaignError)) throw error;
  const status = error.message === "not_found" ? 404 : BAD_REQUEST.has(error.message) ? 400 : 409;
  throw new ApiError(status, error.message, "Campaigns refused the request.");
}

type Access = "see" | "operate" | "approve";

/** Toda rota de campanhas do painel: sessão, lista de inclusão de papéis e erro do módulo. */
export function campaignHandle<S extends ZodType = ZodType<undefined>>(options: { body?: S; access: Access }, fn: (args: HandlerArgs<z.output<S>>) => Promise<unknown>): (request: Request, context: RouteContext) => Promise<Response> {
  // Operar: sem capacidade nenhum perfil passa, e `configure` barra o operador, tudo antes de ler o corpo.
  // Aprovar: só o perfil com `approvals.decide` (gestor) chega aqui; ver: `funnel.read`. Quem decide de
  // fato é a lista de inclusão abaixo.
  const gate = options.access === "operate" ? { configure: true } : { capability: options.access === "approve" ? ("approvals.decide" as const) : ("funnel.read" as const) };
  const allowed = options.access === "operate" ? canOperateCampaigns : options.access === "approve" ? canApproveCampaigns : canSeeCampaigns;
  return handle({ ...(options.body ? { body: options.body } : {}), ...gate }, async (args) => {
    if (!allowed(args.session.role)) throw new ApiError(403, "forbidden", "Your role cannot do this in campaigns. Ask an owner or admin.");
    try {
      return await fn(args);
    } catch (error) {
      return campaignFailure(error);
    }
  });
}
