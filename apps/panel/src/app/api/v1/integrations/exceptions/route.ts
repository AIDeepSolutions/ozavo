import { listIntegrationExceptions } from "@ozavo/core";
import { handle } from "../../../../../server/context";

/** Fila de exceções de adaptadores da organização; não expõe o payload bruto nem segredos. */
export const GET = handle({ configure: true }, async ({ q }) => ({ exceptions: await listIntegrationExceptions(q) }));
