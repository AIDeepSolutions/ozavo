import { getOperationSettings } from "./operation-settings";
import type { OrgQuery } from "./types";

/**
 * Custo de telefonia da chamada, em reais. A operadora cobra por tempo arredondado, e cada tronco
 * tem a sua regra: o minuto cheio é o padrão do mercado, mas há contratos 30+6 e 6+6.
 * Tarifa variável ausente usa padrão aprovado zero; mensalidade é tratada separadamente no rateio.
 */
export type TelephonyRounding = "minute" | "second" | "30_6" | "6_6";

export const TELEPHONY_ROUNDINGS: readonly TelephonyRounding[] = ["minute", "second", "30_6", "6_6"];

/** Segundos que a operadora cobra por uma chamada falada de `seconds` segundos. Chamada sem fala não cobra. */
export function billedSeconds(seconds: number, rounding: TelephonyRounding): number {
  const spoken = Math.max(0, Math.ceil(seconds - 1e-9));
  if (spoken === 0) return 0;
  switch (rounding) {
    case "second":
      return spoken;
    case "6_6":
      return Math.ceil(spoken / 6) * 6;
    case "30_6":
      return spoken <= 30 ? 30 : 30 + Math.ceil((spoken - 30) / 6) * 6;
    default:
      return Math.ceil(spoken / 60) * 60;
  }
}

/** Centavos de real (com fração) de `billed` segundos cobrados à tarifa por minuto em reais. */
export function telephonyCostCents(billed: number, brlPerMinute: number): number {
  return Math.round((billed / 60) * brlPerMinute * 100 * 10_000) / 10_000;
}

interface CallRow {
  channel: string;
  agent_id: string | null;
  direction: "inbound" | "outbound";
  from_e164: string | null;
  to_e164: string | null;
  answered_at: Date | null;
  ended_at: Date | null;
}

/**
 * Grava a telefonia da chamada que acabou: segundos cobrados, tarifa e arredondamento usados, custo
 * e a cotação do dólar daquele momento. Roda dentro de `withOrg`. Chamada de navegador, WhatsApp ou
 * simulada não passa pela operadora e fica sem custo de telefonia.
 */
export async function recordTelephonyCost(q: OrgQuery, callId: string): Promise<void> {
  const call = await q.one<CallRow>("select channel, agent_id, direction, from_e164, to_e164, answered_at, ended_at from calls where id = $1", [callId]);
  if (!call || call.channel !== "phone") return;
  const number = call.direction === "inbound" ? call.to_e164 : call.from_e164;
  // Na saída, from_e164 é o caller ID do tronco, que pode diferir do número cadastrado.
  // O vínculo do agente desempata caller IDs compartilhados; sem vínculo, só aceita tronco único.
  const outgoing = call.direction === "outbound" && number
    ? await q.many<{ id: string; rate: string | null; rounding: TelephonyRounding; linked: boolean }>(
        `select t.id, t.telephony_brl_per_minute as rate, t.telephony_rounding as rounding,
                exists(select from phone_numbers p where p.organization_id = t.organization_id and p.trunk_id = t.id and p.agent_id = $2) as linked
           from trunks t where t.caller_id_e164 = $1 order by linked desc, t.id limit 2`,
        [number, call.agent_id],
      )
    : [];
  const outgoingTrunk = outgoing.length === 1 || (outgoing[0]?.linked && !outgoing[1]?.linked) ? outgoing[0] : null;
  const trunk = outgoingTrunk ?? (number
    ? await q.one<{ id: string; rate: string | null; rounding: TelephonyRounding }>(
        "select t.id, t.telephony_brl_per_minute as rate, t.telephony_rounding as rounding from phone_numbers p join trunks t on t.organization_id = p.organization_id and t.id = p.trunk_id where p.e164 = $1",
        [number],
      )
    : null);
  const numbers = trunk ? await q.many<{ e164: string; linked: boolean }>(
    "select e164, agent_id = $2 as linked from phone_numbers where trunk_id = $1 order by (e164 = $3) desc, (agent_id = $2) desc nulls last, e164",
    [trunk.id, call.agent_id, number],
  ) : [];
  const assigned = call.direction === "inbound" ? numbers.find((entry) => entry.e164 === number)
    : numbers.find((entry) => entry.linked) ?? numbers.find((entry) => entry.e164 === number) ?? (numbers.length === 1 ? numbers[0] : null);
  const settings = await getOperationSettings(q);
  // A tarifa por organização (a de antes) vale quando o tronco não tem a dele.
  const rate = trunk?.rate != null ? Number(trunk.rate) : settings.telephonyBrlPerMinute ?? 0;
  const rounding = trunk?.rounding ?? "minute";
  const spoken = call.answered_at && call.ended_at ? (call.ended_at.getTime() - call.answered_at.getTime()) / 1000 : 0;
  const billed = billedSeconds(spoken, rounding);
  await q.exec(
    "update calls set telephony_billed_seconds = $2, telephony_brl_per_minute = $3, telephony_rounding = $4, telephony_cost_cents = $5, usd_brl_rate = $6, telephony_number_e164 = $7 where id = $1",
    [callId, billed, rate, rounding, rate === null ? null : telephonyCostCents(billed, rate), settings.usdBrlRate, assigned?.e164 ?? null],
  );
}
