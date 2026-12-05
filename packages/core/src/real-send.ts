import { z } from "zod";
import type { OrgQuery } from "./types";
import { recordOrgEvent } from "./events";

export const realSendInput = z.object({ enabled: z.boolean() }).strict();
export interface RealSendSetting { enabled: boolean; updatedAt: Date | null; updatedBy: string | null }

export async function getRealSendSetting(q: OrgQuery): Promise<RealSendSetting> {
  const row = await q.one<RealSendSetting>("select enabled, updated_at as \"updatedAt\", updated_by as \"updatedBy\" from real_send_settings");
  return row ?? { enabled: false, updatedAt: null, updatedBy: null };
}

export async function realSendEnabled(q: OrgQuery): Promise<boolean> {
  return (await q.one<{ enabled: boolean }>("select enabled from real_send_settings"))?.enabled === true;
}

export async function saveRealSendSetting(q: OrgQuery, enabled: boolean, actorId: string, at: Date): Promise<RealSendSetting> {
  await q.exec(
    `insert into real_send_settings (organization_id, enabled, updated_at, updated_by) values ($1,$2,$3,$4)
     on conflict (organization_id) do update set enabled = excluded.enabled, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    [q.organizationId, enabled, at, actorId],
  );
  await recordOrgEvent(q, "real_send_changed", { enabled }, at, actorId);
  return getRealSendSetting(q);
}

export function realSendRefusal(): { code: "real_send_disabled"; message: string } {
  return { code: "real_send_disabled", message: "Real sending is turned off for this organization; nothing was sent." };
}
