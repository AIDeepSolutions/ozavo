import { closeLeadResponse } from "@ozavo/core";
import { leadHandle } from "../../../../../../server/leads";

/** Fecha o item da fila simulada: uma pessoa da equipe atendeu. Nada é enviado. */
export const POST = leadHandle({ operate: true }, async ({ q, params, session, deps }) => {
  await closeLeadResponse(q, params.id ?? "", session.userId, deps.clock.now());
  return { closed: true };
});
