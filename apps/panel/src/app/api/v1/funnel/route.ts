import { funnelReport } from "@ozavo/core";
import { z } from "zod";
import { ApiError, handle } from "../../../../server/context";
const filters = z.object({ from: z.iso.date().optional(), until: z.iso.date().optional(), source: z.string().max(200).optional(), campaign: z.string().max(200).optional(), unit: z.string().max(200).optional() }).refine(v => !v.from || !v.until || v.from <= v.until);
export const GET = handle({ capability: "funnel.read" }, ({ q, url }) => {
  const parsed = filters.safeParse(Object.fromEntries(url.searchParams));
  if (!parsed.success) throw new ApiError(400, "validation_error", "Invalid filters.");
  return funnelReport(q, parsed.data);
});
