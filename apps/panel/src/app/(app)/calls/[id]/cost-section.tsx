"use client";

import enCost from "../../../../i18n/en/call-cost";
import esCost from "../../../../i18n/es/call-cost";
import { fill, type Locale } from "../../../../i18n/locales";
import ptBRCost from "../../../../i18n/pt-BR/call-cost";
import { useDict } from "../../../../i18n/provider";
import { costLines } from "../../../../ui/call-cost";
import { formatBrl, formatDuration, formatMoney } from "../../../../ui/format";
import type { CallDetail } from "../../../../ui/types";

/** O custo da chamada por componente, em reais com o dólar ao lado. É o custo operacional, não o preço ao cliente. */
export function CostSection({ call, locale }: { call: CallDetail; locale: Locale }) {
  const t = useDict(ptBRCost, enCost, esCost);
  const { lines, totalBrl } = costLines(call);
  const rules: Record<string, string> = { minute: t.ruleMinute, second: t.ruleSecond, "30_6": t.rule30, "6_6": t.rule66 };
  const label = (line: (typeof lines)[number]): string => {
    if (line.kind === "tts") return fill(t.tts, { n: String(line.characters ?? 0) });
    if (line.kind === "telephony_fixed") return call.telephonyMonthlyShareProvisional ? t.fixedProvisional : t.fixedFinal;
    if (line.kind === "telephony") {
      return line.brl === null
        ? t.telephonyMissing
        : fill(t.telephony, { time: formatDuration(call.telephonyBilledSeconds ?? 0), rule: rules[call.telephonyRounding ?? "minute"] ?? t.ruleMinute });
    }
    return t[line.kind];
  };
  const brl = (value: number | null): string => (value === null ? "" : formatBrl(Math.round(value * 100), locale));
  return (
    <section className="grid max-w-[72ch] gap-1.5" aria-label={t.title}>
      <h2 className="text-[0.8rem] font-bold text-muted">{t.title}</h2>
      <dl className="grid gap-1">
        {lines.map((line) => (
          <div key={line.kind} className="flex flex-wrap items-baseline justify-between gap-x-4">
            <dt className={line.kind === "telephony" && line.brl === null ? "text-muted italic" : ""}>{label(line)}</dt>
            <dd className="data">
              {line.brl !== null ? brl(line.brl) : line.usd !== null ? formatMoney(Math.round(line.usd * 100), locale) : t.notInformed}
              {line.brl !== null && line.usd !== null ? <span className="ml-2 text-[0.8rem] text-muted">{fill(t.usd, { value: line.usd.toFixed(4) })}</span> : null}
            </dd>
          </div>
        ))}
        <div className="flex justify-between gap-x-4 border-t border-line pt-1 font-bold">
          <dt>{t.total}</dt>
          <dd className="data">{totalBrl !== null ? brl(totalBrl) : t.totalUnknown}</dd>
        </div>
      </dl>
      <p className="text-[0.8rem] text-muted">{call.usdBrlRate ? fill(t.rate, { rate: call.usdBrlRate.toFixed(2) }) : t.noRate}</p>
      <p className="text-[0.8rem] text-muted">{t.note}</p>
    </section>
  );
}
