import { SCHOOL_PLAN_IDS, schoolPlanCatalog, setPlatformSchoolPlanPrice } from "@ozavo/core";
import { z } from "zod";
import { handle, notFound } from "../../../../../server/context";

const body = z.object({ plan: z.enum(SCHOOL_PLAN_IDS), monthlyPriceCents: z.number().int().min(0).max(100_000_000).nullable() });
export const GET = handle({ platform: true }, ({ deps }) => schoolPlanCatalog(deps.db));
export const PUT = handle({ body, platform: true }, async ({ body: value, deps, session }) => {
  if (!(await setPlatformSchoolPlanPrice(deps.db, session.organizationId, session.userId, value.plan, value.monthlyPriceCents, deps.clock.now()))) throw notFound();
  return schoolPlanCatalog(deps.db);
});
