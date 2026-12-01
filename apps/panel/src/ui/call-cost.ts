import type { CallDetail } from "./types";

const MICROCENTS_PER_UNIT = 100_000_000; // micro-centavos de dólar por dólar

export type CostLineKind = "stt" | "llm" | "tts" | "realtime" | "post_call" | "unsplit" | "telephony" | "telephony_fixed";

export interface CostLine {
  kind: CostLineKind;
  /** Reais; `null` quando não há como converter (sem cotação) ou a telefonia não foi informada. */
  brl: number | null;
  usd: number | null;
  characters?: number;
}

/** O custo da chamada por componente. Nada aqui chuta: sem cotação não há reais, sem tarifa não há telefonia. */
export function costLines(call: Pick<CallDetail, "telephonyMonthlyShareCents" | "channel" | "costBreakdown" | "telephonyCostCents" | "usdBrlRate">): { lines: CostLine[]; totalBrl: number | null; totalUsd: number } {
  const rate = call.usdBrlRate ?? null;
  const order: Array<CostLineKind> = ["stt", "llm", "tts", "realtime", "post_call", "unsplit"];
  const parts = call.costBreakdown ?? [];
  const lines: CostLine[] = [];
  for (const kind of order) {
    const part = parts.filter((p) => (kind === "unsplit" ? p.component === null : p.component === kind));
    if (part.length === 0) continue;
    const usd = part.reduce((sum, p) => sum + p.usdMicrocents, 0) / MICROCENTS_PER_UNIT;
    lines.push({ kind, usd, brl: rate === null ? null : usd * rate, characters: part.reduce((sum, p) => sum + p.characters, 0) });
  }
  const telephonyBrl = call.telephonyCostCents == null ? null : call.telephonyCostCents / 100;
  if (call.channel === "phone") {
    lines.push({ kind: "telephony", brl: telephonyBrl, usd: null });
    lines.push({ kind: "telephony_fixed", brl: call.telephonyMonthlyShareCents == null ? null : call.telephonyMonthlyShareCents / 100, usd: null });
  }
  const totalUsd = lines.reduce((sum, line) => sum + (line.usd ?? 0), 0);
  const known = lines.every((line) => line.brl !== null);
  return { lines, totalBrl: known ? lines.reduce((sum, line) => sum + (line.brl ?? 0), 0) : null, totalUsd };
}
