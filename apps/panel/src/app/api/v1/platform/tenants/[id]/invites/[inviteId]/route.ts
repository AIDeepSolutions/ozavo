import { renewTenantInvite } from "@ozavo/core";
import { handle, uuidParam } from "../../../../../../../../server/context";
import { inviteLink, refusal } from "../../users/route";

/** Convite novo para o mesmo e-mail e papel; o anterior deixa de valer. O link volta só nesta resposta. */
export const POST = handle({ platform: true }, async ({ deps, session, params, url }) => {
  const result = await renewTenantInvite(deps.db, session.organizationId, session.userId, params.id ?? "", uuidParam(params.inviteId), deps.clock.now());
  if (!result.ok) throw refusal(result.reason);
  return { id: result.value.id, email: result.value.email, link: inviteLink(deps.publicUrl, url, result.value.token), expiresAt: result.value.expiresAt.toISOString() };
});
