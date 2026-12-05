import { endSupportSession } from "@ozavo/core";
import { ApiError, Reply, SESSION_COOKIE, findSession, handle, readCookie, sessionCookie } from "../../../../../server/context";
import { RETURN_COOKIE, supportCookie } from "../../../../../server/support";

/**
 * Sai do modo suporte a qualquer momento: apaga a sessão de suporte, registra o fim e devolve a
 * sessão da plataforma que estava guardada (se ela ainda vale e é da mesma pessoa; senão, login).
 */
export const POST = handle({}, async ({ request, deps, session }) => {
  if (!session.support) throw new ApiError(400, "not_in_support", "You are not in support mode.");
  await endSupportSession(deps.db, session.support, session.organizationId, session.id, deps.clock.now());
  const saved = readCookie(request, RETURN_COOKIE);
  const back = saved ? await findSession(deps, saved) : null;
  const restored = back && back.support === null && back.userId === session.support.actorUserId ? saved : undefined;
  return new Reply({ returnTo: restored ? "/platform/tenants" : "/login" }, { "set-cookie": [restored ? sessionCookie(restored, deps) : supportCookie(SESSION_COOKIE, "", deps, 0), supportCookie(RETURN_COOKIE, "", deps, 0)] });
});

