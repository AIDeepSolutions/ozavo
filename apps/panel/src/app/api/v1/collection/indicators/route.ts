import { collectionIndicators } from "@ozavo/core";
import { z } from "zod";
import { collectionHandle } from "../../../../../server/collection";
import { ApiError } from "../../../../../server/context";

const period = z.object({ from: z.iso.date(), until: z.iso.date() }).refine((v) => v.from <= v.until);
export const GET = collectionHandle({ view: true }, ({ q, url, deps }) => {
  const parsed = period.safeParse(Object.fromEntries(url.searchParams));
  if (!parsed.success) throw new ApiError(400, "validation_error", "Invalid period.");
  return collectionIndicators(q, parsed.data, deps.clock.now());
});
