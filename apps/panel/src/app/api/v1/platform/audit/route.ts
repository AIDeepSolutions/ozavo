import { listPlatformAudit } from "@ozavo/core";
import { ApiError, handle } from "../../../../../server/context";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A trilha de ações da plataforma: quem fez o quê, em qual empresa e quando. `?tenantId=` filtra
 * por empresa. Só dono ou administrador da plataforma; uma empresa cliente recebe 403.
 */
export const GET = handle({ platform: true }, async ({ deps, session, url }) => {
  const tenantId = url.searchParams.get("tenantId");
  if (tenantId !== null && !UUID.test(tenantId)) throw new ApiError(400, "validation_error", "tenantId: must be a company id");
  return { events: await listPlatformAudit(deps.db, session.organizationId, { tenantId }) };
});
