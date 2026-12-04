import { FunnelError, confirmFunnelImport, previewFunnelImport } from "@ozavo/core";
import { z } from "zod";
import { ApiError, handle } from "../../../../../server/context";
const input = z.object({ csv: z.string().max(2_000_000), confirm: z.boolean().default(false), unit: z.string().trim().max(200).default(""), period: z.string().trim().max(200).default("") });
export const POST = handle({ capability: "funnel.import", body: input, configure: true }, async ({ q, body, session, deps }) => {
  try {
    return body.confirm ? await confirmFunnelImport(q, body.csv, session.userId, deps.clock.now(), body.unit, body.period) : { rows: await previewFunnelImport(q, body.csv) };
  } catch (error) {
    if (error instanceof FunnelError) throw new ApiError(400, error.message, "Invalid CSV. Check columns, format and row limit.");
    throw error;
  }
});
