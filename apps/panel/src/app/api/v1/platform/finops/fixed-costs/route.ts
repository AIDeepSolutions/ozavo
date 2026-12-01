import { platformFixedCostsInput, recordOrgEvent, savePlatformFixedCosts } from "@ozavo/core";
import { handle } from "../../../../../../server/context";

export const PUT = handle({ platform: true, body: platformFixedCostsInput }, async ({ q, body, deps, session }) => {
  const now = deps.clock.now();
  const saved = await savePlatformFixedCosts(q, body, now);
  await recordOrgEvent(q, "operation_settings_changed", { platformFixedCosts: saved }, now, session.userId);
  return saved;
});
