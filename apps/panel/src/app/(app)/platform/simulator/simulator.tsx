"use client";

import type { InternalView, SaleSimulation, SchoolPlanDefinition, SchoolPlanId } from "@ozavo/core";
import { useState, type FormEvent } from "react";
import en from "../../../../i18n/en/platform-simulator";
import es from "../../../../i18n/es/platform-simulator";
import { fill } from "../../../../i18n/locales";
import ptBR from "../../../../i18n/pt-BR/platform-simulator";
import { useDict, useLocale } from "../../../../i18n/provider";
import { ApiFailure, api } from "../../../../ui/api";
import { useErrorText } from "../../../../ui/errors";
import { formatBrl } from "../../../../ui/format";
import type { Locale } from "../../../../i18n/locales";
import { Button, Field, Notice, PageHeader, Panel, TextInput } from "../../../../ui/kit";
import { reaisToCents, wholeNumber } from "../../../../ui/platform-tenants";

type FieldKey = "calls" | "duration" | "answered" | "peak" | "spend" | "setup" | "overage";
type Draft = Record<FieldKey, string>;
interface Result {
  simulation: SaleSimulation;
  internal: InternalView | null;
}

const OPTIONAL: ReadonlySet<FieldKey> = new Set(["peak", "spend", "setup", "overage"]);
const MONEY: ReadonlySet<FieldKey> = new Set(["spend", "setup", "overage"]);

/** "2,5" ou "2.5" -> 2.5; `null` se não for número positivo. */
function decimal(text: string): number | null {
  const clean = text.trim().replace(",", ".");
  return /^\d+(\.\d+)?$/.test(clean) && Number(clean) > 0 ? Number(clean) : null;
}

/** Lê o rascunho: o que veio vazio e é opcional fica de fora (o servidor trata como "não informado"). */
function parse(draft: Draft): { body: Record<string, number>; wrong: Set<FieldKey> } {
  const wrong = new Set<FieldKey>();
  const body: Record<string, number> = {};
  const names: Record<FieldKey, string> = {
    calls: "callsPerMonth",
    duration: "averageMinutes",
    answered: "answeredPercent",
    peak: "peakConcurrentCalls",
    spend: "currentMonthlySpendCents",
    setup: "setupFeeCents",
    overage: "overagePriceCentsPerMinute",
  };
  for (const key of Object.keys(names) as FieldKey[]) {
    const text = draft[key].trim();
    if (text === "" && OPTIONAL.has(key)) continue;
    const value = MONEY.has(key) ? reaisToCents(text) : key === "duration" ? decimal(text) : wholeNumber(text);
    const outOfRange = value === null || (key === "answered" && (value < 1 || value > 100)) || ((key === "calls" || key === "peak") && value < 1);
    if (outOfRange) wrong.add(key);
    else body[names[key]] = value;
  }
  return { body, wrong };
}

/** Dia `AAAA-MM-DD` por extenso curto no idioma da tela, sem fuso. */
const tableDate = (day: string, locale: Locale): string => new Intl.DateTimeFormat(locale, { dateStyle: "short", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="grid gap-0.5 rounded-md border border-line bg-surface p-4">
      <dt className="text-[0.87rem] font-bold text-muted">{label}</dt>
      <dd className="data text-[1.25rem] font-bold">{value}</dd>
      {hint ? <dd className="text-[0.87rem] text-muted">{hint}</dd> : null}
    </div>
  );
}

/**
 * Exemplo de escola: os planos da especificação "Ozavo Educação" (RF-13), como estão no catálogo.
 * Sem preço na especificação, a mensalidade aparece "a definir"; nada aqui é inventado.
 */
function SchoolExample({ plans }: { plans: Readonly<Record<SchoolPlanId, SchoolPlanDefinition>> }) {
  const t = useDict(ptBR, en, es);
  const locale = useLocale();
  const number = (value: number): string => value.toLocaleString(locale);
  return (
    <div className="min-w-0">
      <Panel title={t.school.title} description={t.school.lead}>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[0.92rem]">
            <caption className="sr-only">{t.school.title}</caption>
            <thead className="text-[0.87rem] font-bold text-muted">
              <tr>
                <th scope="col" className="py-2 pr-4">{t.columns.plan}</th>
                <th scope="col" className="py-2 pr-4">{t.school.columns.text}</th>
                <th scope="col" className="py-2 pr-4">{t.school.columns.voice}</th>
                <th scope="col" className="py-2 pr-4">{t.school.columns.sends}</th>
                <th scope="col" className="py-2 pr-4">{t.school.columns.users}</th>
                <th scope="col" className="py-2">{t.columns.price}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {(Object.keys(plans) as SchoolPlanId[]).map((id) => (
                <tr key={id}>
                  <th scope="row" className="py-3 pr-4">{t.school.plans[id]}</th>
                  <td className="data py-3 pr-4">{number(plans[id].includedTextCredits)}</td>
                  <td className="data py-3 pr-4">{number(plans[id].includedMinutes)}</td>
                  <td className="data py-3 pr-4">{number(plans[id].includedSends)}</td>
                  <td className="data py-3 pr-4">{number(plans[id].maxUsers)}</td>
                  <td className="py-3">{plans[id].monthlyPriceCents === null ? t.school.priceTbd : formatBrl(plans[id].monthlyPriceCents, locale)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-[0.87rem] text-muted">{t.school.source}</p>
      </Panel>
    </div>
  );
}

export default function PlatformSimulatorPage({ schoolPlans }: { schoolPlans: Readonly<Record<SchoolPlanId, SchoolPlanDefinition>> }) {
  const t = useDict(ptBR, en, es);
  const locale = useLocale();
  const errorText = useErrorText();
  const [draft, setDraft] = useState<Draft>({ calls: "", duration: "", answered: "100", peak: "", spend: "", setup: "", overage: "" });
  const [wrong, setWrong] = useState<Set<FieldKey>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [internalMode, setInternalMode] = useState(false);
  const [result, setResult] = useState<Result | null>(null);

  const brl = (cents: number | null): string => (cents === null ? t.notInformed : formatBrl(cents, locale));
  const number = (value: number): string => value.toLocaleString(locale);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const parsed = parse(draft);
    setWrong(parsed.wrong);
    if (parsed.wrong.size > 0) return;
    setInternalMode(false);
    setBusy(true);
    setError("");
    void api<Result>("/platform/simulator", { method: "POST", body: parsed.body })
      .then(setResult, (failure: unknown) => setError(failure instanceof ApiFailure && failure.code === "platform_only" ? t.forbidden : errorText(failure)))
      .finally(() => setBusy(false));
  };

  const input = (key: FieldKey, label: string, hint?: string, mode: "numeric" | "decimal" = "numeric") => (
    <Field label={label} hint={hint} error={wrong.has(key) ? t.invalid : undefined}>
      <TextInput mono inputMode={mode} value={draft[key]} onChange={(event) => setDraft({ ...draft, [key]: event.target.value })} required={!OPTIONAL.has(key)} aria-invalid={wrong.has(key)} />
    </Field>
  );

  const sim = result?.simulation;
  const chosen = sim?.quotes.find((quote) => quote.plan === sim.recommended) ?? null;
  return (
    <>
      <PageHeader title={t.title} lead={t.lead} />
      <Panel title={t.inputsTitle}>
        <form onSubmit={submit} className="grid gap-4">
          <div className="grid gap-4 md:grid-cols-3">
            {input("calls", t.callsPerMonth)}
            {input("duration", t.averageMinutes, undefined, "decimal")}
            {input("answered", t.answeredPercent, t.answeredHint)}
            {input("peak", t.peak, t.peakHint)}
            {input("spend", t.currentSpend, t.currentSpendHint, "decimal")}
            {input("setup", t.setupFee, t.setupFeeHint, "decimal")}
            {input("overage", t.overagePrice, t.overageHint, "decimal")}
          </div>
          <div>
            <Button type="submit" variant="primary" busy={busy}>
              {t.submit}
            </Button>
          </div>
          {error ? <Notice tone="fail">{error}</Notice> : null}
        </form>
      </Panel>

      <SchoolExample plans={schoolPlans} />

      {sim ? (
        <>
          <Panel title={t.resultTitle} description={fill(t.minutes, { n: number(sim.minutesPerMonth), calls: number(sim.answeredCalls) })} tone="accent">
            {sim.recommended === null ? <Notice tone="warn">{t.noPlan}</Notice> : null}
            <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Stat label={t.recommended} value={sim.recommended === null ? t.customPlan : t.plans[sim.recommended]} />
              <Stat label={t.monthly} value={brl(sim.customer.monthlyCents)} hint={chosen ? fill(t.included, { n: number(chosen.includedMinutes) }) : undefined} />
              <Stat label={t.setup} value={brl(sim.customer.setupFeeCents)} />
              <Stat label={t.firstYear} value={brl(sim.customer.firstYearCents)} />
            </dl>
          </Panel>

          <Panel title={t.roiTitle}>
            {sim.roi.monthlySavingsCents !== null && sim.roi.monthlySavingsCents < 0 ? <Notice tone="warn">{t.noSavings}</Notice> : null}
            <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Stat label={t.current} value={brl(sim.roi.currentMonthlySpendCents)} />
              <Stat label={t.savings} value={brl(sim.roi.monthlySavingsCents)} hint={sim.roi.savingsPercent === null ? undefined : fill(t.savingsPercent, { n: number(sim.roi.savingsPercent) })} />
              <Stat label={t.firstYearSavings} value={brl(sim.roi.firstYearSavingsCents)} hint={sim.roi.firstYearRoiPercent === null ? undefined : `${t.roi}: ${number(sim.roi.firstYearRoiPercent)}%`} />
              <Stat label={t.payback} value={sim.roi.paybackMonths === null ? t.notInformed : fill(t.paybackMonths, { n: number(sim.roi.paybackMonths) })} />
            </dl>
          </Panel>

          <div className="min-w-0">
            <Panel title={t.plansTitle}>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[0.92rem]">
                  <caption className="sr-only">{t.plansTitle}</caption>
                  <thead className="text-[0.87rem] font-bold text-muted">
                    <tr>
                      <th scope="col" className="py-2 pr-4">{t.columns.plan}</th>
                      <th scope="col" className="py-2 pr-4">{t.columns.price}</th>
                      <th scope="col" className="py-2 pr-4">{t.columns.included}</th>
                      <th scope="col" className="py-2 pr-4">{t.columns.channels}</th>
                      <th scope="col" className="py-2 pr-4">{t.columns.overage}</th>
                      <th scope="col" className="py-2">{t.columns.total}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {sim.quotes.map((quote) => (
                      <tr key={quote.plan} className={quote.plan === sim.recommended ? "font-bold" : ""}>
                        <th scope="row" className="py-3 pr-4">{t.plans[quote.plan]}</th>
                        <td className="data py-3 pr-4">{formatBrl(quote.monthlyPriceCents, locale)}</td>
                        <td className="data py-3 pr-4">{number(quote.includedMinutes)}</td>
                        <td className="data py-3 pr-4">{number(quote.maxConcurrentCalls)}</td>
                        <td className="data py-3 pr-4">{number(quote.overageMinutes)}</td>
                        <td className="data py-3">{brl(quote.monthlyTotalCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          </div>

          <Panel title={t.assumptionsTitle}>
            <ul className="grid list-disc gap-1 pl-5 text-[0.92rem]">
              <li>{fill(t.assumptions.minutes, { answered: sim.assumptions.answeredPercent, duration: number(sim.assumptions.averageMinutes) })}</li>
              <li>{fill(t.assumptions.prices, { date: tableDate(sim.assumptions.priceTableDate, locale) })}</li>
              <li>
                {sim.assumptions.overagePriceCentsPerMinute === null ? t.assumptions.overageMissing : fill(t.assumptions.overage, { price: formatBrl(sim.assumptions.overagePriceCentsPerMinute, locale) })}
              </li>
              <li>{sim.assumptions.peakConcurrentCalls === null ? t.assumptions.peakMissing : fill(t.assumptions.peak, { n: sim.assumptions.peakConcurrentCalls })}</li>
              {!sim.assumptions.setupFeeInformed ? <li>{t.assumptions.setupMissing}</li> : null}
              {!sim.assumptions.currentSpendInformed ? <li>{t.assumptions.spendMissing}</li> : null}
              <li>{t.assumptions.roi}</li>
            </ul>
          </Panel>

          {result.internal ? (
            <div className="rounded-md border border-line bg-sunken p-4">
              <Button type="button" aria-expanded={internalMode} aria-controls="simulator-internal" onClick={() => setInternalMode(!internalMode)}>{t.internalMode}</Button>
              {internalMode ? (
                <div id="simulator-internal">
                  <h2 className="mt-3 font-bold">{t.internalTitle}</h2>
                  <p className="mt-2 text-[0.87rem] text-muted">{t.internalLead}</p>
                  <p className="mt-2 text-[0.87rem]">
                    {result.internal.cost.month === null
                      ? t.internalProvisional
                      : fill(t.internalDerivation, { month: result.internal.cost.month.slice(0, 7), minutes: number(result.internal.cost.consumedMinutes) })}
                  </p>
                  {result.internal.cost.provisional && result.internal.cost.month !== null ? <p className="mt-1 text-[0.87rem] text-muted">{t.internalOpenMonth}</p> : null}
                  {result.internal.cost.missing.length > 0 ? (
                    <div className="mt-2">
                      <Notice tone="warn">{fill(t.internalMissing, { parts: result.internal.cost.missing.map((gap) => t.gaps[gap]).join(", ") })}</Notice>
                    </div>
                  ) : null}
                  <dl className="mt-3 grid gap-3 sm:grid-cols-3">
                    <Stat label={t.internalCostPerMinute} value={brl(result.internal.cost.centsPerMinute)} />
                    <Stat label={t.internalCost} value={brl(result.internal.costCents)} />
                    <Stat label={t.internalMargin} value={brl(result.internal.marginCents)} hint={result.internal.marginPercent === null ? undefined : `${number(result.internal.marginPercent)}%`} />
                  </dl>
                </div>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}
    </>
  );
}
