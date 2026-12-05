import { SUPPORT_REASON_MAX_LENGTH, SUPPORT_REASON_MIN_LENGTH, SUPPORT_SESSION_MINUTES, startSupportSession } from "@ozavo/core";
import { z } from "zod";
import { ApiError, Reply, SESSION_COOKIE, handle, notFound, readCookie } from "../../../../../../../server/context";
import { RETURN_COOKIE, supportCookie } from "../../../../../../../server/support";

const body = z.object({ reason: z.string().trim().min(SUPPORT_REASON_MIN_LENGTH).max(SUPPORT_REASON_MAX_LENGTH) });

/**
 * "Entrar na empresa": abre uma sessão de suporte, com escopo só desta empresa, que vale
 * `SUPPORT_SESSION_MINUTES` minutos. Só administrador da plataforma (quem só lê não entra). O motivo
 * é obrigatório e vai para a trilha da empresa e da plataforma. A sessão da plataforma fica guardada
 * em outro cookie para a volta (`/api/v1/support/exit`).
 */
export const POST = handle({ body, platform: true }, async ({ request, deps, session, params, body }) => {
  const result = await startSupportSession(deps.db, session.organizationId, session.userId, params.id ?? "", body.reason, deps.clock.now());
  if (!result.ok) {
    if (result.reason === "not_found") throw notFound();
    throw new ApiError(400, "validation_error", "reason: tell why you are entering this company");
  }
  const platformToken = readCookie(request, SESSION_COOKIE) ?? "";
  return new Reply(
    { tenantName: result.tenantName, expiresAt: result.expiresAt.toISOString(), minutes: SUPPORT_SESSION_MINUTES },
    { "set-cookie": [supportCookie(SESSION_COOKIE, result.token, deps, SUPPORT_SESSION_MINUTES * 60), supportCookie(RETURN_COOKIE, platformToken, deps, SUPPORT_SESSION_MINUTES * 60)] },
  );
});
