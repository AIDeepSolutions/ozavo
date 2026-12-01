import { costPerMinuteFromInstallation, estimateInternalView, getInstallationCosts, isPlatformOrganization, saleSimulationInput, simulateSale } from "@ozavo/core";
import { salesSimulatorAccess } from "../../../../../server/sales-simulator-access";
import { ApiError, CONFIG_ROLES, handle } from "../../../../../server/context";

/**
 * Simulador de venda: plano, preço, gasto estimado e retorno do cliente, a partir do que o
 * comercial informa. A plataforma e a empresa de demo configurada usam; qualquer papel (o comercial pode ser
 * operador) recebe a vista do cliente. Nosso custo e a margem (`internal`) só vão para dono ou
 * administrador da plataforma, decidido aqui no servidor e não na tela.
 *
 * O custo por minuto é o da instalação no mês UTC em andamento (`getInstallationCosts`): total do
 * mês ÷ minutos falados. É média com custo fixo e provisória até o mês fechar.
 */
export const POST = handle({ body: saleSimulationInput }, async ({ body, q, session, deps }) => {
  const access = salesSimulatorAccess(session.organizationId, await isPlatformOrganization(q));
  if (access === null) throw new ApiError(403, "platform_only", "This organization cannot use the sales simulator.");
  const simulation = simulateSale(body);
  if (access === "demo" || !CONFIG_ROLES.includes(session.role)) return { simulation, internal: null };
  const costs = await getInstallationCosts(deps.db, session.organizationId, deps.clock.now());
  const internal = estimateInternalView(simulation, costPerMinuteFromInstallation(costs));
  return { simulation, internal };
});
