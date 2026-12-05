import { ingestIntegration, integrationEnabled } from "@ozavo/core";
import { z } from "zod";
import { ApiError, handle } from "../../../../../server/context";

const body = z.object({ source: z.string(), event: z.string(), version: z.number().int().positive().default(1), externalId: z.string().min(1), idempotencyKey: z.string().min(1), data: z.record(z.string(), z.unknown()).default({}) });
/** Com a integração desligada (padrão) responde 409; falha de versão/formato vira exceção na fila, sem perder a linha. */
export const POST = handle({ configure: true, body }, async ({ q, body, deps }) => {
  if (!(await integrationEnabled(q, body.source))) throw new ApiError(409, "integration_disabled", "This integration is disabled for this organization.");
  return ingestIntegration(q, "outbound", body, deps.clock.now());
});
