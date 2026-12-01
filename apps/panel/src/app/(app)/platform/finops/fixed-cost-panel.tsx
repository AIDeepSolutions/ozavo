"use client";

import { useState, type FormEvent } from "react";
import en from "../../../../i18n/en/platform-finops";
import es from "../../../../i18n/es/platform-finops";
import ptBR from "../../../../i18n/pt-BR/platform-finops";
import { fill } from "../../../../i18n/locales";
import { useDict, useLocale } from "../../../../i18n/provider";
import { api } from "../../../../ui/api";
import { formatBrl } from "../../../../ui/format";
import { Button, Field, Notice, Panel, TextInput } from "../../../../ui/kit";
import type { PlatformFinopsView } from "../../../../ui/platform-tenants";

type Costs = PlatformFinopsView["installation"];
export function FixedCostPanel({ data, reload }: { data: Costs; reload(): void }) {
  const t = useDict(ptBR, en, es);
  const locale = useLocale();
  const [vps, setVps] = useState(data.vpsCents === null ? "" : (data.vpsCents / 100).toFixed(2));
  const [asaas, setAsaas] = useState(data.asaasCents === null ? "" : (data.asaasCents / 100).toFixed(2));
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const brl = (value: number | null): string => value === null ? t.notInformed : formatBrl(value, locale);
  async function save(event: FormEvent) {
    event.preventDefault();
    setStatus("saving");
    try {
      await api("/platform/finops/fixed-costs", { method: "PUT", body: { month: data.month, vpsCents: vps.trim() === "" ? null : Math.round(Number(vps) * 100), asaasCents: asaas.trim() === "" ? null : Math.round(Number(asaas) * 100) } });
      setStatus("saved");
      reload();
    } catch {
      setStatus("error");
    }
  }
  const rows = [
    [t.providersMonth, data.providerCents], [t.telephonyMonth, data.telephonyCents], [t.trunkFees, data.trunkFeesCents],
    [t.vps, data.vpsCents], [t.asaas, data.asaasCents], [t.realTotal, data.totalCents],
  ] as const;
  return (
    <Panel title={fill(t.fixedTitle, { month: data.month.slice(0, 7) })} description={t.allocationNote}>
      <form onSubmit={save} className="grid gap-3 sm:grid-cols-2">
        <Field label={t.vps} hint={t.blankUnknown}><TextInput type="number" min={0} max={20000000} step="0.01" value={vps} onChange={(event) => { setVps(event.target.value); setStatus("idle"); }} /></Field>
        <Field label={t.asaas} hint={t.asaasHint}><TextInput type="number" min={0} max={20000000} step="0.01" value={asaas} onChange={(event) => { setAsaas(event.target.value); setStatus("idle"); }} /></Field>
        <div><Button type="submit" disabled={status === "saving"}>{status === "saving" ? t.savingFixed : t.saveFixed}</Button></div>
      </form>
      {status === "saved" ? <Notice>{t.savedFixed}</Notice> : null}
      {status === "error" ? <Notice tone="fail">{t.saveError}</Notice> : null}
      <dl className="mt-4 grid gap-2">
        {rows.map(([label, value]) => <div key={label} className="flex justify-between gap-4"><dt>{label}</dt><dd className="data">{brl(value)}</dd></div>)}
        <div className="flex justify-between gap-4 border-t border-line pt-2 font-bold"><dt>{t.realPerMinute}</dt><dd className="data">{brl(data.costPerMinuteCents)}</dd></div>
      </dl>
      <p className="mt-2 text-muted">{t.targetNote}</p>
    </Panel>
  );
}
