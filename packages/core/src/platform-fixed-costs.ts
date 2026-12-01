import { z } from "zod";
import { getOperationSettings } from "./operation-settings";
import { isPlatformOrganization } from "./api-keys";
import { PlatformOnlyError } from "./platform-tenants";
import type { Db, OrgQuery } from "./types";
import { withSystem } from "./with-org";

const cents = z.number().int().min(0).max(2_000_000_000).nullable();
export const platformFixedCostsInput = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-01$/),
  vpsCents: cents,
  /** Soma efetiva das taxas de cobrança do mês, informada do extrato do Asaas. */
  asaasCents: cents,
});
export type PlatformFixedCosts = z.infer<typeof platformFixedCostsInput>;

export async function getPlatformFixedCosts(q: OrgQuery, month: string): Promise<PlatformFixedCosts> {
  if (!(await isPlatformOrganization(q))) throw new PlatformOnlyError();
  const row = await q.one<{ vpsCents: number | null; asaasCents: number | null }>(
    'select vps_cents as "vpsCents", asaas_cents as "asaasCents" from platform_fixed_costs where organization_id = $1 and month = $2::date', [q.organizationId, month],
  );
  return { month, vpsCents: row?.vpsCents ?? null, asaasCents: row?.asaasCents ?? null };
}

export async function savePlatformFixedCosts(q: OrgQuery, input: PlatformFixedCosts, at: Date): Promise<PlatformFixedCosts> {
  if (!(await isPlatformOrganization(q))) throw new PlatformOnlyError();
  await q.exec(`insert into platform_fixed_costs (organization_id, month, vps_cents, asaas_cents, updated_at)
    values ($1, $2::date, $3, $4, $5) on conflict (organization_id, month) do update
    set vps_cents = excluded.vps_cents, asaas_cents = excluded.asaas_cents, updated_at = excluded.updated_at`,
  [q.organizationId, input.month, input.vpsCents, input.asaasCents, at]);
  return input;
}

export interface InstallationCosts extends PlatformFixedCosts {
  consumedSeconds: number;
  providerCents: number | null;
  telephonyCents: number | null;
  trunkFeesCents: number | null;
  totalCents: number | null;
  costPerMinuteCents: number | null;
}

export function completeInstallationCosts(input: Omit<InstallationCosts, "totalCents" | "costPerMinuteCents">): InstallationCosts {
  const parts = [input.vpsCents, input.asaasCents, input.providerCents, input.telephonyCents, input.trunkFeesCents];
  const totalCents = parts.some((part) => part === null) ? null : parts.reduce<number>((sum, part) => sum + (part ?? 0), 0);
  return { ...input, totalCents, costPerMinuteCents: totalCents === null || input.consumedSeconds <= 0 ? null : Math.round(totalCents / (input.consumedSeconds / 60) * 100) / 100 };
}

/** Mês UTC da instalação inteira, separado dos ciclos de assinatura de cada cliente. */
export function getInstallationCosts(db: Db, platformId: string, now: Date): Promise<InstallationCosts> {
  return withSystem(db, async (q) => {
    const scoped = { ...q, organizationId: platformId };
    const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    const fixed = await getPlatformFixedCosts(scoped, month.toISOString().slice(0, 10));
    const settings = await getOperationSettings(scoped);
    const calls = await q.one<{ seconds: string; missing: number; cents: string }>(`select
      coalesce(sum(greatest(extract(epoch from (coalesce(ended_at, $3::timestamptz) - answered_at)), 0)), 0)::text as seconds,
      count(*) filter (where channel = 'phone' and telephony_cost_cents is null
        and (coalesce((select s.telephony_brl_per_minute from operation_settings s where s.organization_id = c.organization_id), 0) <> 0
          or exists(select from trunks t where t.organization_id = c.organization_id and coalesce(t.telephony_brl_per_minute, 0) <> 0)))::int as missing,
      coalesce(sum(telephony_cost_cents) filter (where channel = 'phone'), 0)::text as cents
      from calls c where answered_at >= $1 and answered_at < $2 and channel <> 'simulated'`, [month, end, now]);
    const ledger = await q.one<{ cents: string }>(`select coalesce(sum(cost_microcents), 0)::text as cents from (
      select cost_microcents from usage_ledger where at >= $1 and at < $2
      union all select cost_microcents from knowledge_usage where at >= $1 and at < $2) costs`, [month, end]);
    const fees = await q.one<{ cents: string; missing: number }>("select coalesce(sum(coalesce(p.monthly_fee_brl, t.monthly_fee_brl)) * 100, 0)::text as cents, count(*) filter (where coalesce(p.monthly_fee_brl, t.monthly_fee_brl) is null)::int as missing from phone_numbers p join trunks t on t.organization_id = p.organization_id and t.id = p.trunk_id");
    const consumedSeconds = Number(calls?.seconds ?? 0);
    const providerCents = settings.usdBrlRate === null ? null : Math.round(Number(ledger?.cents ?? 0) / 1_000_000 * settings.usdBrlRate);
    const telephonyCents = (calls?.missing ?? 0) > 0 ? null : Math.round(Number(calls?.cents ?? 0));
    const trunkFeesCents = (fees?.missing ?? 0) > 0 ? null : Math.round(Number(fees?.cents ?? 0));
    return completeInstallationCosts({ ...fixed, consumedSeconds, providerCents, telephonyCents, trunkFeesCents });
  });
}
