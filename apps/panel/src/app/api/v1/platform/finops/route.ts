import { getInstallationCosts, getPlatformFinops } from "@ozavo/core";
import { handle } from "../../../../../server/context";

/**
 * O FinOps de todas as empresas clientes no ciclo de cada uma: minutos, franquia, custo estimado,
 * receita, margem e alertas críticos. Só dono ou administrador da plataforma.
 */
export const GET = handle({ platform: true }, ({ deps, session }) => {
  const now = deps.clock.now();
  return Promise.all([getPlatformFinops(deps.db, session.organizationId, now), getInstallationCosts(deps.db, session.organizationId, now)])
    .then(([finops, installation]) => ({ ...finops, installation }));
});
