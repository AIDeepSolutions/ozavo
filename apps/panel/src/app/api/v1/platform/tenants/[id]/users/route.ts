import { inviteTenantUser, listTenantTeam, TEAM_ROLES } from "@ozavo/core";
import { z } from "zod";
import { ApiError, handle, notFound } from "../../../../../../../server/context";

/** A equipe da empresa: pessoas e convites em aberto. Nunca senha, resumo de senha nem token. */
export const GET = handle({ platform: true }, async ({ deps, session, params }) => {
  const team = await listTenantTeam(deps.db, session.organizationId, params.id ?? "", deps.clock.now());
  if (!team) throw notFound();
  return team;
});

const body = z.object({ name: z.string().trim().min(1).max(120), email: z.string().trim().toLowerCase().max(320).pipe(z.email()), role: z.enum(TEAM_ROLES) });

/** Convida alguém para a empresa, com qualquer papel. Nenhum e-mail sai: o link volta só nesta resposta. */
export const POST = handle({ body, platform: true }, async ({ deps, session, params, body, url }) => {
  const result = await inviteTenantUser(deps.db, session.organizationId, session.userId, params.id ?? "", body, deps.clock.now());
  if (!result.ok) throw refusal(result.reason);
  return { id: result.value.id, link: inviteLink(deps.publicUrl, url, result.value.token), expiresAt: result.value.expiresAt.toISOString() };
});

export function refusal(reason: "not_found" | "email_taken" | "user_limit" | "last_owner" | "invalid_role" | "standin"): ApiError {
  switch (reason) {
    case "not_found":
      return notFound();
    case "email_taken":
      return new ApiError(409, "email_taken", "This e-mail already belongs to someone in this installation.");
    case "user_limit":
      return new ApiError(409, "user_limit", "The plan has no free user seat. Disable someone or revoke an invite.");
    case "last_owner":
      return new ApiError(409, "last_owner", "This is the only active owner. Make another person an owner first.");
    case "standin":
      return notFound();
    case "invalid_role":
      return new ApiError(400, "validation_error", "role: not a team role");
  }
}

export function inviteLink(publicUrl: string, url: URL, token: string): string {
  const origin = url.host === new URL(publicUrl).host ? new URL(publicUrl).origin : url.origin;
  return `${origin}/invite/${token}`;
}
