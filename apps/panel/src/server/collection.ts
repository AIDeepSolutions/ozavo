import { CollectionError } from "@ozavo/core";
import type { ZodType, z } from "zod";
import { canUseCollection } from "../ui/collection-access";
import { ApiError, handle, type HandlerArgs, type RouteContext } from "./context";

/** Toda rota de cobrança passa por aqui: sessão, perfil e recusa do módulo em resposta clara. */
export function collectionHandle<S extends ZodType = ZodType<undefined>>(options: { body?: S }, fn: (args: HandlerArgs<z.output<S>>) => Promise<unknown>): (request: Request, context: RouteContext) => Promise<Response> {
  return handle(options, async (args) => {
    if (!canUseCollection(args.session.role)) throw new ApiError(403, "forbidden", "Your role cannot use collections. Ask an owner or admin.");
    try {
      return await fn(args);
    } catch (error) {
      if (!(error instanceof CollectionError)) throw error;
      const status = error.message === "not_found" ? 404 : error.message.includes("csv") ? 400 : 409;
      throw new ApiError(status, error.message, "Collections refused the request.");
    }
  });
}
