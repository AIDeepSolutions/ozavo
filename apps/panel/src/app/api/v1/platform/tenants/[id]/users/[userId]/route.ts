import { TEAM_ROLES, updateTenantUser } from "@ozavo/core";
import { z } from "zod";
import { handle, uuidParam } from "../../../../../../../../server/context";
import { refusal } from "../route";

const body = z.object({ role: z.enum(TEAM_ROLES).optional(), disabled: z.boolean().optional() });

/** Muda o papel, desativa ou reativa uma pessoa da empresa. Sempre sobra um dono ativo. */
export const PATCH = handle({ body, platform: true }, async ({ deps, session, params, body }) => {
  const result = await updateTenantUser(deps.db, session.organizationId, session.userId, params.id ?? "", uuidParam(params.userId), body, deps.clock.now());
  if (!result.ok) throw refusal(result.reason);
  return result.value;
});
