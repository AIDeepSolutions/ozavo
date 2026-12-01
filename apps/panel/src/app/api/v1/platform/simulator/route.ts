import { PROVISIONAL_COST_PER_MINUTE, estimateInternalView, isPlatformOrganization, saleSimulationInput, simulateSale } from "@ozavo/core";
import { ApiError, CONFIG_ROLES, handle } from "../../../../../server/context";

/**
 * Simulador de venda: plano, preço, gasto estimado e retorno do cliente, a partir do que o
 * comercial informa. Só a organização da plataforma usa; qualquer papel dela (o comercial pode ser
 * operador) recebe a vista do cliente. Nosso custo e a margem (`internal`) só vão para dono ou
 * administrador da plataforma, decidido aqui no servidor e não na tela.
 *
 * Fase A: o custo por minuto é provisório e sem valor ("não informado").
 */
export const POST = handle({ body: saleSimulationInput }, async ({ body, q, session }) => {
  if (!(await isPlatformOrganization(q))) throw new ApiError(403, "platform_only", "Only the organization that runs this installation can use the sales simulator.");
  const simulation = simulateSale(body);
  const internal = CONFIG_ROLES.includes(session.role) ? estimateInternalView(simulation, PROVISIONAL_COST_PER_MINUTE) : null;
  return { simulation, internal };
});
