import { retryLeadCaptures } from "@ozavo/core";
import { z } from "zod";
import { leadHandle } from "../../../../../../server/leads";

/** Reprocessa uma captura com falha (`id`) ou todas. Nunca cria segundo contato para o mesmo telefone. */
const body = z.object({ id: z.uuid().optional() }).strict();
export const POST = leadHandle({ body, operate: true }, ({ q, body, deps }) => retryLeadCaptures(q, deps.clock.now(), body.id));
