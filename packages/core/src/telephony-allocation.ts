import type { OrgQuery } from "./types";

export interface TelephonyAllocation {
  monthlyShareCents: number | null;
  monthlyFeeCents: number | null;
  calls: number;
  month: string | null;
  provisional: boolean;
}

/** Rateio informativo: nunca grava a parcela em telephony_cost_cents, nem a soma de novo no mês. */
export async function getTelephonyAllocation(q: OrgQuery, callId: string, now: Date): Promise<TelephonyAllocation> {
  const call = await q.one<{ channel: string; answered_at: Date | null; ended_at: Date | null; number: string | null }>(
    `select channel, answered_at, ended_at, coalesce(telephony_number_e164,
      case when direction = 'inbound' then to_e164 else from_e164 end) as number from calls where id = $1`, [callId],
  );
  const empty: TelephonyAllocation = { monthlyShareCents: null, monthlyFeeCents: null, calls: 0, month: null, provisional: false };
  if (!call || call.channel !== "phone" || !call.answered_at || !call.ended_at || !call.number) return empty;
  const at = call.answered_at;
  const start = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
  const end = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1));
  const number = await q.one<{ fee: string | null }>(`select coalesce(p.monthly_fee_brl, t.monthly_fee_brl)::text as fee
    from phone_numbers p join trunks t on t.organization_id = p.organization_id and t.id = p.trunk_id where p.e164 = $1`, [call.number]);
  const counted = await q.one<{ n: number; position: number }>(`select n, position from (
    select id, count(*) over ()::int as n, row_number() over (order by answered_at, id)::int as position
    from calls where channel = 'phone'
    and answered_at >= $1 and answered_at < $2 and ended_at is not null
    and coalesce(telephony_number_e164, case when direction = 'inbound' then to_e164 else from_e164 end) = $3) ranked where id = $4`, [start, end, call.number, callId]);
  const fee = number?.fee == null ? null : Math.round(Number(number.fee) * 100);
  const calls = counted?.n ?? 0;
  // Distribui o resto em centavos pela ordem estável: soma dos detalhes = mensalidade exata.
  const share = fee === null || calls === 0 ? null : Math.floor(fee / calls) + ((counted?.position ?? 0) <= fee % calls ? 1 : 0);
  return { monthlyShareCents: share, monthlyFeeCents: fee, calls,
    month: start.toISOString().slice(0, 7), provisional: now < end };
}
