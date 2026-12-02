import { PERSONAL_DATA_RETENTION_SETTING, PURGE_PERSONAL_DATA_TASK, personalDataRetentionOf, personalDataRetentionSchema, recordOrgEvent, schedulePrivacyPurge } from "@ozavo/core";
import { z } from "zod";
import { handle } from "../../../../../server/context";

export const PUT = handle({ configure: true, body: z.object({ days: personalDataRetentionSchema }).strict() }, async ({ q, body, session, deps }) => {
  const now = deps.clock.now();
  // Mesma trava do agendamento, para duas mudanças simultâneas não registrarem um "from" velho.
  await q.exec("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`${PURGE_PERSONAL_DATA_TASK}:${q.organizationId}`]);
  const stored = await q.one<{ value: unknown }>("select value from settings where key = $1", [PERSONAL_DATA_RETENTION_SETTING]);
  const previous = personalDataRetentionOf(stored?.value);
  await q.exec(`insert into settings (organization_id, key, value, secret, updated_at) values ($1, $2, $3, false, $4)
    on conflict (organization_id, key) do update set value = excluded.value, updated_at = excluded.updated_at`,
  [q.organizationId, PERSONAL_DATA_RETENTION_SETTING, JSON.stringify(body.days), now]);
  if (previous !== body.days) await recordOrgEvent(q, "personal_data_retention_changed", { from: previous, to: body.days }, now, session.userId);
  if (body.days !== null) await schedulePrivacyPurge(q, PURGE_PERSONAL_DATA_TASK, now, true);
  return { days: body.days };
});
