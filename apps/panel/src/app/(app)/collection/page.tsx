"use client";
import { useState, type ReactNode } from "react";
import type { CollectionIndicators, CollectionOverview, CollectionRealSettings, CollectionPlanItem, CollectionPreviewRow, CollectionRules } from "@ozavo/core";
import ptBR from "../../../i18n/pt-BR/collection";
import en from "../../../i18n/en/collection";
import es from "../../../i18n/es/collection";
import { fill } from "../../../i18n/locales";
import { useDict, useLocale } from "../../../i18n/provider";
import { ApiFailure, api, useApi } from "../../../ui/api";
import { canOperateCollection, seesCollection } from "../../../ui/collection-access";
import { chargeHref } from "../../../ui/collection-link";
import { useNow } from "../../../ui/live";
import { useMe } from "../../../ui/me";
import { Button, Field, Notice, PageHeader, Panel, Select, TextArea, TextInput } from "../../../ui/kit";

// A tela só fala com as rotas `/collection`. O link de pagamento não é exibido nem clicável.
type Dict = typeof ptBR;
function useRun() {
  const t = useDict(ptBR, en, es);
  const [state, setState] = useState({ busy: false, error: "" });
  const run = async (task: () => Promise<unknown>): Promise<void> => {
    setState({ busy: true, error: "" });
    try { await task(); setState({ busy: false, error: "" }); }
    catch (error) {
      const code = error instanceof ApiFailure ? error.code : "";
      setState({ busy: false, error: Object.hasOwn(t.errors, code) ? t.errors[code as keyof Dict["errors"]] : error instanceof ApiFailure ? error.message : String(error) });
    }
  };
  return { ...state, run };
}
const money = (cents: number, locale: string): string => new Intl.NumberFormat(locale, { style: "currency", currency: "BRL" }).format(cents / 100);

export default function CollectionPage() {
  const t = useDict(ptBR, en, es);
  const me = useMe();
  const allowed = seesCollection(me);
  // O financeiro (RF-11) só vê: nenhum botão de ligar, importar, prévia, regra ou registro.
  const operates = allowed && canOperateCollection(me?.role);
  const overview = useApi<CollectionOverview>(allowed ? "/collection" : null);
  const data = overview.data;
  const real = useApi<CollectionRealSettings & { webhookUrl: string }>(operates && data?.settings.enabled ? "/collection/real" : null);
  return <>
    <PageHeader title={t.title} lead={t.lead} />
    <Notice tone="warn">{t.disclaimer}</Notice>
    {!allowed ? <Notice>{t.noAccess}</Notice> : null}
    {allowed && !operates ? <Notice>{t.readOnly}</Notice> : null}
    {data && !data.settings.enabled ? operates ? <Enable version={data.settings.disclaimerVersion} reload={overview.reload} /> : <Notice>{t.offReadOnly}</Notice> : null}
    {data?.settings.enabled ? operates ? <>
      <Import reload={overview.reload} />
      <Plan reload={overview.reload} />
      <Tasks data={data} reload={overview.reload} />
      <Debts data={data} reload={overview.reload} realEnabled={real.data?.enabled === true} />
      <RealMode state={real.data} reload={() => { real.reload(); overview.reload(); }} />
      <Indicators />
      <Rules rules={data.settings.rules} reload={overview.reload} />
      <Disable debts={data.debts.length} reload={overview.reload} />
    </> : <>
      <Tasks data={data} />
      <Debts data={data} />
      <Indicators />
    </> : null}
  </>;
}

function Enable({ version, reload }: { version: string; reload(): void }) {
  const t = useDict(ptBR, en, es); const action = useRun(); const [accept, setAccept] = useState(false);
  return <Panel title={t.offTitle}>
    <label className="flex items-start gap-2"><input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} /><span>{t.accept}</span></label>
    <Button busy={action.busy} disabled={!accept} onClick={() => action.run(async () => { await api("/collection", { method: "PUT", body: { enabled: true, accept, disclaimerVersion: version } }); reload(); })}>{t.enable}</Button>
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
  </Panel>;
}

// Desligar apaga os débitos: o primeiro botão só abre a confirmação, que diz o que vai junto.
function Disable({ debts, reload }: { debts: number; reload(): void }) {
  const t = useDict(ptBR, en, es); const action = useRun(); const [asking, setAsking] = useState(false);
  if (!asking) return <div className="grid justify-start gap-2"><Button onClick={() => setAsking(true)}>{t.disable}</Button></div>;
  return <Panel title={t.disableTitle}>
    <Notice tone="warn">{fill(t.disableWarning, { count: debts })}</Notice>
    <div className="flex gap-2">
      <Button onClick={() => setAsking(false)}>{t.cancel}</Button>
      <Button variant="danger" busy={action.busy} onClick={() => action.run(async () => { await api("/collection", { method: "PUT", body: { enabled: false } }); setAsking(false); reload(); })}>{t.disableConfirm}</Button>
    </div>
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
  </Panel>;
}

function Import({ reload }: { reload(): void }) {
  const t = useDict(ptBR, en, es); const action = useRun(); const now = useNow(60_000);
  const [csv, setCsv] = useState(""); const [rows, setRows] = useState<CollectionPreviewRow[] | null>(null); const [result, setResult] = useState("");
  const template = () => {
    const updated = new Date(now).toISOString();
    const content = `referencia,responsavel,telefone,vencimento,valor_atualizado,situacao,link_pagamento,atualizado_em\r\nTESTE-001,Pessoa fictícia,+5531999990000,${updated.slice(0, 10)},100.00,aberto,https://pagamentos.example.com/teste-001,${updated}`;
    const url = URL.createObjectURL(new Blob(["﻿", content], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a"); a.href = url; a.download = "cobranca-modelo.csv"; a.click(); URL.revokeObjectURL(url);
  };
  return <Panel title={t.importTitle} description={t.importHint}>
    <Button onClick={template}>{t.template}</Button>
    <Field label={t.csv}><TextArea value={csv} maxLength={2_000_000} rows={6} onChange={(e) => { setCsv(e.target.value); setRows(null); setResult(""); }} /></Field>
    <Button busy={action.busy} disabled={!csv} onClick={() => action.run(async () => { setRows(null); setResult(""); setRows((await api<{ rows: CollectionPreviewRow[] }>("/collection/import", { body: { csv } })).rows); })}>{t.preview}</Button>
    {rows ? <>
      <div className="max-h-72 overflow-auto"><table className="w-full text-left"><thead><tr><th>{t.line}</th><th>{t.reference}</th><th>{t.status}</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.line}><td>{r.line}</td><td>{r.reference}</td><td>{t.rowStatuses[r.status]}{r.suspends ? ` · ${t.suspendsOnEntry}: ${t.suspensions[r.suspends]}` : null}</td></tr>)}</tbody></table></div>
      <Button busy={action.busy} onClick={() => action.run(async () => { const batch = await api<Record<string, number>>("/collection/import", { body: { csv, confirm: true } }); setResult(fill(t.result, batch)); setRows(null); reload(); })}>{t.confirm}</Button>
    </> : null}
    {result ? <Notice>{result}</Notice> : null}
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
  </Panel>;
}

function Plan({ reload }: { reload(): void }) {
  const t = useDict(ptBR, en, es); const action = useRun(); const [steps, setSteps] = useState<CollectionPlanItem[] | null>(null);
  return <Panel title={t.planTitle} description={t.planHint}>
    <Button busy={action.busy} onClick={() => action.run(async () => { setSteps((await api<{ steps: CollectionPlanItem[] }>("/collection/preview", { method: "POST" })).steps); reload(); })}>{t.planRun}</Button>
    {steps?.length === 0 ? <Notice>{t.planEmpty}</Notice> : null}
    {steps?.length ? <>
      <div className="overflow-auto"><table className="w-full text-left"><thead><tr><th>{t.reference}</th><th>{t.step}</th><th>{t.action}</th><th>{t.when}</th></tr></thead>
        <tbody>{steps.map((s) => <tr key={s.debtId}><td>{s.reference}</td><td>{t.events[s.event]}{s.suspension ? ` · ${t.suspensions[s.suspension]}` : null}</td><td>{t.actions[s.action]}</td><td>{s.scheduledOn ?? "—"}</td></tr>)}</tbody></table></div>
      {steps.some((s) => s.message) ? <Notice><strong>{t.identityMessageTitle}</strong><p>{t.identityMessage}</p></Notice> : null}
    </> : null}
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
  </Panel>;
}

/** Sem `reload`, só leitura: a lista sem os botões de concluir e de devolver à régua. */
function Tasks({ data, reload }: { data: CollectionOverview; reload?: () => void }) {
  const t = useDict(ptBR, en, es); const action = useRun();
  const close = (id: string, release: boolean) => action.run(async () => { await api(`/collection/tasks/${id}`, { body: { release } }); reload?.(); });
  return <Panel title={t.tasksTitle}>
    {data.tasks.length === 0 ? <p>{t.tasksEmpty}</p> : null}
    {data.tasks.map((task) => <div key={task.id} className="flex flex-wrap items-center gap-3"><span>{task.reference} · {t.suspensions[task.reason]}</span>
      {reload ? <Button busy={action.busy} onClick={() => close(task.id, false)}>{t.close}</Button> : null}
      {reload && task.reason !== "paid" && task.reason !== "stale" ? <Button busy={action.busy} onClick={() => close(task.id, true)}>{t.release}</Button> : null}
    </div>)}
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
  </Panel>;
}

/** Sem `reload`, só leitura: os débitos sem o formulário de registro. */
function Debts({ data, reload, realEnabled = false }: { data: CollectionOverview; reload?: () => void; realEnabled?: boolean }) {
  const t = useDict(ptBR, en, es); const locale = useLocale(); const action = useRun();
  return <Panel title={t.debtsTitle}>
    {data.debts.length === 0 ? <p>{t.empty}</p> : null}
    {data.debts.map((debt) => <div key={debt.id} className="grid gap-2 border-t border-line pt-3">
      <p><strong>{debt.reference}</strong> · {t.responsible}: {debt.name} · {t.dueOn}: {debt.dueOn} · {t.amount}: {money(debt.amountCents, locale)} · {t.situation}: {t.debtStatuses[debt.status]}{debt.suspension ? ` · ${t.suspensions[debt.suspension]}` : null}</p>
      {debt.chargeStatus ? <p>{t.chargeStatus}: {t.chargeStatuses[debt.chargeStatus]}{chargeHref(debt.chargeUrl) ? <> · <a className="underline" href={chargeHref(debt.chargeUrl)!} target="_blank" rel="noreferrer noopener">{t.chargeLink}</a></> : null}</p> : null}
      {reload && realEnabled && debt.status !== "paid" && !debt.suspension && (!debt.chargeStatus || debt.chargeStatus === "received" || debt.chargeStatus === "refunded")
        ? <div><Button busy={action.busy} onClick={() => action.run(async () => { await api(`/collection/debts/${debt.id}/charge`, { method: "POST" }); reload(); })}>{t.charge}</Button>{action.error ? <Notice tone="fail">{action.error}</Notice> : null}</div> : null}
      {reload && debt.status !== "paid" ? <Record id={debt.id} reload={reload} /> : null}
    </div>)}
  </Panel>;
}

function Record({ id, reload }: { id: string; reload(): void }) {
  const t = useDict(ptBR, en, es); const action = useRun();
  const [kind, setKind] = useState<keyof Dict["recordKinds"]>("attempt");
  const [date, setDate] = useState(""); const [installments, setInstallments] = useState("1"); const [discount, setDiscount] = useState("0"); const [down, setDown] = useState("0");
  const body = () => kind === "promise" ? { kind, date } : kind === "agreement" ? { kind, installments: Number(installments), discountPercent: Number(discount), downPaymentPercent: Number(down) } : { kind };
  return <div className="flex flex-wrap items-end gap-3">
    <Field label={t.record}><Select value={kind} onChange={(e) => setKind(e.target.value as keyof Dict["recordKinds"])}>{(Object.keys(t.recordKinds) as (keyof Dict["recordKinds"])[]).map((k) => <option key={k} value={k}>{t.recordKinds[k]}</option>)}</Select></Field>
    {kind === "promise" ? <Field label={t.promiseDate}><TextInput type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field> : null}
    {kind === "agreement" ? <>
      <Field label={t.installments}><TextInput type="number" min={1} value={installments} onChange={(e) => setInstallments(e.target.value)} /></Field>
      <Field label={t.discount}><TextInput type="number" min={0} max={100} value={discount} onChange={(e) => setDiscount(e.target.value)} /></Field>
      <Field label={t.downPayment}><TextInput type="number" min={0} max={100} value={down} onChange={(e) => setDown(e.target.value)} /></Field>
    </> : null}
    <Button busy={action.busy} disabled={kind === "promise" && !date} onClick={() => action.run(async () => { await api(`/collection/debts/${id}`, { body: body() }); reload(); })}>{t.record}</Button>
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
  </div>;
}

function Indicators() {
  const t = useDict(ptBR, en, es); const locale = useLocale(); const now = useNow(60_000);
  const today = new Date(now).toISOString().slice(0, 10);
  const [from, setFrom] = useState(""); const [until, setUntil] = useState("");
  const period = { from: from || `${today.slice(0, 8)}01`, until: until || today };
  const report = useApi<CollectionIndicators>(period.from <= period.until ? `/collection/indicators?from=${period.from}&until=${period.until}` : null);
  const r = report.data; const i = t.indicators;
  const amount = (v: { count: number; amountCents: number }) => `${v.count} · ${money(v.amountCents, locale)}`;
  const lines: [string, string | number][] = r ? [
    [i.eligibleContacts, r.eligibleContacts], [i.overdueTracked, money(r.overdueTrackedCents, locale)], [i.suspended, r.suspended],
    [i.attempts, r.attempts], [i.agreements, r.agreements], [i.promises, r.promises], [i.reconciled, r.reconciled.count],
    [i.recovered, money(r.reconciled.amountCents, locale)], [i.associated, amount(r.associated)], [i.spontaneous, amount(r.spontaneous)],
    [t.chargesIndicators.generated, amount(r.charges.generated)], [t.chargesIndicators.received, amount(r.charges.received)], [t.chargesIndicators.open, amount(r.charges.open)],
  ] : [];
  return <Panel title={t.indicatorsTitle} description={t.indicatorsHint}>
    <div className="grid gap-3 md:grid-cols-2">
      <Field label={t.from}><TextInput type="date" value={period.from} onChange={(e) => setFrom(e.target.value)} /></Field>
      <Field label={t.until}><TextInput type="date" value={period.until} onChange={(e) => setUntil(e.target.value)} /></Field>
    </div>
    <dl className="grid gap-1">{lines.map(([label, value]) => <div key={label} className="flex justify-between gap-3"><dt>{label}</dt><dd className="data">{value}</dd></div>)}</dl>
  </Panel>;
}

function Rules({ rules, reload }: { rules: CollectionRules; reload(): void }) {
  const t = useDict(ptBR, en, es); const action = useRun(); const [draft, setDraft] = useState(rules);
  const number = (label: string, value: number, set: (n: number) => void) => <Field label={label}><TextInput type="number" value={String(value)} onChange={(e) => set(Number(e.target.value))} /></Field>;
  const group = (title: string, on: boolean, toggle: (v: boolean) => void, fields: ReactNode) => <fieldset className="grid gap-2 border-t border-line pt-3">
    <legend className="font-bold">{title}</legend>
    <label className="flex items-center gap-2"><input type="checkbox" checked={on} onChange={(e) => toggle(e.target.checked)} /><span>{t.enabled}</span></label>
    <div className="grid gap-3 md:grid-cols-4">{fields}</div>
  </fieldset>;
  const { beforeDue: before, earlyOverdue: early, persistentOverdue: late, agreement, promise } = draft;
  return <Panel title={t.rulesTitle} description={t.rulesHint}>
    {number(t.staleAfterHours, draft.staleAfterHours, (staleAfterHours) => setDraft({ ...draft, staleAfterHours }))}
    {group(t.events.before_due, before.enabled, (enabled) => setDraft({ ...draft, beforeDue: { ...before, enabled } }), number(t.daysBefore, before.days, (days) => setDraft({ ...draft, beforeDue: { ...before, days } })))}
    {group(t.events.early_overdue, early.enabled, (enabled) => setDraft({ ...draft, earlyOverdue: { ...early, enabled } }), number(t.daysLate, early.days, (days) => setDraft({ ...draft, earlyOverdue: { ...early, days } })))}
    {group(t.events.persistent_overdue, late.enabled, (enabled) => setDraft({ ...draft, persistentOverdue: { ...late, enabled } }), <>
      {number(t.daysLate, late.days, (days) => setDraft({ ...draft, persistentOverdue: { ...late, days } }))}
      <Field label={t.channel}><Select value={late.channel} onChange={(e) => setDraft({ ...draft, persistentOverdue: { ...late, channel: e.target.value as "whatsapp" | "voice" } })}><option value="whatsapp">{t.whatsapp}</option><option value="voice">{t.voice}</option></Select></Field>
      {number(t.maxAttempts, late.maxAttempts, (maxAttempts) => setDraft({ ...draft, persistentOverdue: { ...late, maxAttempts } }))}
    </>)}
    {group(t.events.agreement_request, agreement.enabled, (enabled) => setDraft({ ...draft, agreement: { ...agreement, enabled } }), <>
      {number(t.maxInstallments, agreement.maxInstallments, (maxInstallments) => setDraft({ ...draft, agreement: { ...agreement, maxInstallments } }))}
      {number(t.maxDiscount, agreement.maxDiscountPercent, (maxDiscountPercent) => setDraft({ ...draft, agreement: { ...agreement, maxDiscountPercent } }))}
      {number(t.minDownPayment, agreement.minDownPaymentPercent, (minDownPaymentPercent) => setDraft({ ...draft, agreement: { ...agreement, minDownPaymentPercent } }))}
      <Field label={t.validUntil}><TextInput type="date" value={agreement.validUntil ?? ""} onChange={(e) => setDraft({ ...draft, agreement: { ...agreement, validUntil: e.target.value || null } })} /></Field>
    </>)}
    {group(t.events.payment_promise, promise.enabled, (enabled) => setDraft({ ...draft, promise: { ...promise, enabled } }), number(t.followUpDays, promise.followUpDays, (followUpDays) => setDraft({ ...draft, promise: { ...promise, followUpDays } })))}
    <Button busy={action.busy} onClick={() => action.run(async () => { await api("/collection", { method: "PUT", body: { enabled: true, rules: draft } }); reload(); })}>{t.save}</Button>
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
  </Panel>;
}

/** Chave "Recupera real" (sandbox) desta escola. Ligar exige o gate jurídico; a chave do Asaas nunca volta do servidor. */
function RealMode({ state, reload }: { state: (CollectionRealSettings & { webhookUrl: string }) | undefined; reload(): void }) {
  const t = useDict(ptBR, en, es); const action = useRun(); const locale = useLocale();
  const [apiKey, setApiKey] = useState(""); const [gate, setGate] = useState(false); const [token, setToken] = useState("");
  if (!state) return null;
  const save = (enabled: boolean, rotate = false) => action.run(async () => {
    const saved = await api<{ webhookToken: string | null }>("/collection/real", { method: "PUT", body: { enabled, ...(gate && { confirmGate: true, gateVersion: state.gateVersion }), ...(apiKey && { apiKey }), ...(rotate && { rotateWebhookToken: true }) } });
    setToken(saved.webhookToken ?? ""); setApiKey(""); setGate(false); reload();
  });
  return <Panel title={t.realTitle} description={t.realHint}>
    <p><strong>{state.enabled ? t.realOn : t.realOff}</strong>{state.gateConfirmedAt ? ` · ${t.realConfirmedAt} ${new Date(state.gateConfirmedAt).toLocaleDateString(locale)}` : null}</p>
    {!state.gateConfirmedAt ? <label className="flex items-start gap-2"><input type="checkbox" checked={gate} onChange={(e) => setGate(e.target.checked)} /><span>{t.realGate}</span></label> : null}
    <Field label={t.realApiKey}><TextInput type="password" autoComplete="off" value={apiKey} placeholder={state.hasApiKey ? t.realApiKeyKept : undefined} onChange={(e) => setApiKey(e.target.value)} /></Field>
    <p className="break-all font-mono text-sm">{t.realWebhookUrl}: {state.webhookUrl}</p>
    {token ? <Notice tone="warn">{t.realToken}: <span className="break-all font-mono">{token}</span></Notice> : null}
    <div className="flex flex-wrap gap-2">
      <Button busy={action.busy} disabled={!state.gateConfirmedAt && !gate} onClick={() => save(true)}>{t.realSave}</Button>
      {state.hasWebhookToken ? <Button busy={action.busy} onClick={() => save(state.enabled, true)}>{t.realRotate}</Button> : null}
      {state.enabled ? <Button variant="danger" busy={action.busy} onClick={() => save(false)}>{t.realTurnOff}</Button> : null}
    </div>
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
  </Panel>;
}
