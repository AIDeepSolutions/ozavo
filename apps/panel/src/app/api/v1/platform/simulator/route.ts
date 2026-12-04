import { costPerMinuteFromInstallation, estimateInternalView, getInstallationCosts, isPlatformOrganization, isStaffRole, saleSimulationInput, simulateSale } from "@ozavo/core";
import { salesSimulatorAccess } from "../../../../../server/sales-simulator-access";
import { ApiError, handle } from "../../../../../server/context";

/**
 * Simulador de venda: plano, preço, gasto estimado e retorno do cliente, a partir do que o
 * comercial informa. A plataforma e a empresa de demo configurada usam; qualquer papel (o comercial pode ser
 * operador) recebe a vista do cliente. Nosso custo e a margem (`internal`) só vão para quem tem papel
 * de administrador da plataforma, decidido aqui no servidor e não na tela. O perfil comercial entra
 * por `sales.simulate` e nunca recebe `internal`, mesmo que alguém lhe desse papel de plataforma.
 *
 * O custo por minuto é o da instalação no último mês UTC fechado: total do mês ÷ minutos
 * falados. Sem dados completos nesse mês, custo e margem ficam não informados.
 */
export const POST = handle({ capability: "sales.simulate", body: saleSimulationInput }, async ({ body, q, session, deps }) => {
  const access = salesSimulatorAccess(session.organizationId, await isPlatformOrganization(q));
  if (access === null) throw new ApiError(403, "platform_only", "This organization cannot use the sales simulator.");
  const simulation = simulateSale(body);
  if (access === "demo" || !isStaffRole(session.role) || session.platformRole !== "admin") return { simulation, internal: null };
  const now = deps.clock.now();
  const lastClosedMonthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) - 1);
  const costs = await getInstallationCosts(deps.db, session.organizationId, lastClosedMonthEnd);
  const internal = estimateInternalView(simulation, costPerMinuteFromInstallation(costs, now));
  return { simulation, internal };
});
