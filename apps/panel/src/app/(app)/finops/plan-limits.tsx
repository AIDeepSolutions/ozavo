"use client";

import en from "../../../i18n/en/finops";
import es from "../../../i18n/es/finops";
import { fill } from "../../../i18n/locales";
import ptBR from "../../../i18n/pt-BR/finops";
import { useDict, useLocale } from "../../../i18n/provider";
import { useApi } from "../../../ui/api";
import { useErrorText } from "../../../ui/errors";
import { formatBrl } from "../../../ui/format";
import { Notice, PageHeader, Panel, Skeleton } from "../../../ui/kit";
import type { PlanState, SchoolPlanId } from "../../../ui/types";

export const isSchoolPlanId = (plan: string): plan is SchoolPlanId => plan === "essencial" || plan === "crescimento" || plan === "performance";

/** Os limites e o consumo do plano de escola (RF-13). */
export function PlanLimits({ state }: { state: PlanState }) {
  const t = useDict(ptBR, en, es);
  const locale = useLocale();
  const plan = state.subscription;
  if (!plan || !isSchoolPlanId(plan.plan)) return <p className="text-muted">{t.school.none}</p>;
  const addon = state.school.recoveryAddon;
  const rows: Array<[string, string, string?]> = [
    [t.school.price, plan.monthlyPriceCents === 0 ? t.school.pending : formatBrl(plan.monthlyPriceCents, locale)],
    [t.school.voice, fill(t.school.of, { used: Math.ceil(state.consumedSeconds / 60), max: plan.includedMinutes })],
    [t.school.text, `${state.messageUsage?.textCredits ?? 0} / ${plan.includedTextCredits ?? 0}`, t.school.noChannel],
    [t.school.sends, `${state.messageUsage?.sends ?? 0} / ${plan.includedSends ?? 0}`, t.school.noChannel],
    [t.school.users, fill(t.school.of, { used: state.seats.used, max: plan.maxUsers ?? 0 })],
  ];
  return (
    <Panel title={`${t.school.title}: ${t.plans[plan.plan]}`}>
      <dl className="grid gap-3 md:grid-cols-2">
        {rows.map(([label, value, hint]) => (
          <div key={label}>
            <dt className="text-[0.87rem] text-muted">{label}</dt>
            <dd className="data">{value}</dd>
            {hint ? <dd className="text-[0.8rem] text-muted">{hint}</dd> : null}
          </div>
        ))}
      </dl>
      <p className="mt-4 text-[0.87rem] text-muted">{fill(t.school.addon, { text: addon.includedTextCredits, minutes: addon.includedMinutes, sends: addon.includedSends })}</p>
    </Panel>
  );
}

/** A tela do perfil financeiro: só o que é cobrança. */
export function BillingView() {
  const t = useDict(ptBR, en, es);
  const errorText = useErrorText();
  const plan = useApi<PlanState>("/finops/plan");
  return (
    <>
      <PageHeader title={t.school.billing} lead={t.platformOnly} />
      {plan.error && !plan.data ? <Notice tone="fail">{errorText(plan.error)}</Notice> : null}
      {!plan.data && !plan.error ? <Skeleton lines={4} /> : null}
      {plan.data ? <PlanLimits state={plan.data} /> : null}
    </>
  );
}
