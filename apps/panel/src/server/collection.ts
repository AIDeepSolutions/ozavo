import { CollectionError } from "@ozavo/core";
import type { ZodType, z } from "zod";
import { canOperateCollection, canViewCollection } from "../ui/collection-access";
import { ApiError, handle, type HandlerArgs, type RouteContext } from "./context";

/**
 * Toda rota de cobrança passa por aqui: sessão, perfil e recusa do módulo em resposta clara.
 * `view: true` só nas rotas de leitura (visão e indicadores): abre ao financeiro pela capacidade
 * `billing.read`, que em `handle` ainda exige o perfil habilitado na organização. O resto opera.
 */
export function collectionHandle<S extends ZodType = ZodType<undefined>>(options: { body?: S; view?: boolean }, fn: (args: HandlerArgs<z.output<S>>) => Promise<unknown>): (request: Request, context: RouteContext) => Promise<Response> {
  const view = options.view === true;
  return handle({ body: options.body, ...(view && { capability: "billing.read" as const }) }, async (args) => {
    if (view ? !canViewCollection(args.session.role) : !canOperateCollection(args.session.role)) {
      throw new ApiError(403, "forbidden", view ? "Your role cannot see collections." : "Your role cannot operate collections. Ask an owner or admin.");
    }
    try {
      return await fn(args);
    } catch (error) {
      if (!(error instanceof CollectionError)) throw error;
      const status = error.message === "not_found" ? 404 : error.message.includes("csv") ? 400 : error.message === "asaas_unavailable" ? 502 : 409;
      throw new ApiError(status, error.message, "Collections refused the request.");
    }
  });
}
