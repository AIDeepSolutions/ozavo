"use client";
import { useState } from "react";
import type { FunnelOpportunity, FunnelPreviewRow, FunnelStage } from "@ozavo/core";
import ptBR from "../../../i18n/pt-BR/funnel";
import en from "../../../i18n/en/funnel";
import es from "../../../i18n/es/funnel";
import { useDict } from "../../../i18n/provider";
import { api, useApi } from "../../../ui/api";
import { useAction, useErrorText } from "../../../ui/errors";
import { Button, Field, Notice, PageHeader, Panel, Select, TextArea, TextInput } from "../../../ui/kit";
import { useCan } from "../../../ui/me";
interface Report {
  items: FunnelOpportunity[]; contacts: number; enrolled: number; losses: Record<string, number>; csv: string;
  stages: { stage: FunnelStage; count: number; reached: number; conversion: number | null }[];
}
interface StageEvent { id: string; at: string; fromStage: FunnelStage | null; toStage: FunnelStage; actor: string; reason: string | null }
function download(csv: string, name: string) {
  const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a"); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url);
}
export default function FunnelPage() {
  const t = useDict(ptBR,en,es); const errors = useErrorText(); const canConfigure = useCan("funnel.import");
  const [from,setFrom] = useState(""); const [until,setUntil] = useState(""); const [source,setSource] = useState(""); const [campaign,setCampaign] = useState(""); const [unitFilter,setUnitFilter] = useState("");
  const query = new URLSearchParams(); if (from) query.set("from",from); if (until) query.set("until",until); if (source) query.set("source",source); if (campaign) query.set("campaign",campaign); if (unitFilter) query.set("unit",unitFilter);
  const report = useApi<Report>(`/funnel?${query}`);
  return <>
    <PageHeader title={t.title} lead={t.lead} actions={<Button disabled={!report.data} onClick={() => report.data && download(report.data.csv,"funnel.csv")}>{t.export}</Button>} />
    <div className="grid gap-3 md:grid-cols-5">
      <Field label={t.from}><TextInput type="date" value={from} onChange={e => setFrom(e.target.value)} /></Field>
      <Field label={t.until}><TextInput type="date" value={until} onChange={e => setUntil(e.target.value)} /></Field>
      <Field label={t.source}><TextInput value={source} maxLength={200} onChange={e => setSource(e.target.value)} /></Field>
      <Field label={t.campaign}><TextInput value={campaign} maxLength={200} onChange={e => setCampaign(e.target.value)} /></Field>
      <Field label={t.unitFilter}><TextInput value={unitFilter} maxLength={200} onChange={e => setUnitFilter(e.target.value)} /></Field>
    </div>
    {report.error ? <Notice tone="fail">{errors(report.error)}</Notice> : null}
    <Notice>{t.cohort}</Notice>
    {report.data ? <>
      <div className="flex gap-6"><p>{t.contacts}: {report.data.contacts}</p><p>{t.enrolled}: {report.data.enrolled}</p></div>
      <div className="grid gap-3 md:grid-cols-4">{report.data.stages.map(s => <Panel key={s.stage} title={t.stages[s.stage]}><p>{t.count}: {s.count}</p><p>{t.reached}: {s.reached}</p><p>{t.conversion}: {s.conversion === null ? "—" : `${Math.round(s.conversion * 100)}%`}</p></Panel>)}</div>
      <Panel title={t.losses}>{Object.entries(report.data.losses).map(([reason,count]) => <p key={reason}>{reason}: {count}</p>)}</Panel>
      {report.data.items.length === 0 ? <Notice>{t.empty}</Notice> : null}
      {report.data.items.map(item => <Opportunity key={item.id} item={item} reload={report.reload} />)}
    </> : null}
    {canConfigure ? <ImportContacts reload={report.reload} /> : null}
  </>;
}
function ImportContacts({ reload }: { reload(): void }) {
  const t = useDict(ptBR,en,es); const action = useAction();
  const [csv,setCsv] = useState(""); const [unit,setUnit] = useState(""); const [period,setPeriod] = useState("");
  const [rows,setRows] = useState<FunnelPreviewRow[] | null>(null); const [result,setResult] = useState<{ imported: number; rejected: number } | null>(null);
  return <Panel title={t.importTitle} description={t.importHint}>
    <Button onClick={() => download("nome,telefone,email,identificador,origem,estagio,interesse,ultimo_contato,base_contato,situacao,motivo_perda\r\nPessoa fictícia,+5531999990000,,exemplo,site,new,curso,,consentimento,active,", "funnel-template.csv")}>{t.format}</Button>
    <Field label={t.unit}><TextInput value={unit} maxLength={200} onChange={e => { setUnit(e.target.value); setRows(null); }} /></Field>
    <Field label={t.period}><TextInput value={period} maxLength={200} onChange={e => { setPeriod(e.target.value); setRows(null); }} /></Field>
    <Field label={t.csv}><TextArea value={csv} maxLength={2_000_000} rows={6} onChange={e => { setCsv(e.target.value); setRows(null); setResult(null); }} /></Field>
    <Button busy={action.busy} disabled={!csv} onClick={() => action.run(async () => { setRows(null); setResult(null); const preview = await api<{ rows: FunnelPreviewRow[] }>("/funnel/import",{ body: { csv,unit,period } }); setRows(preview.rows); })}>{t.preview}</Button>
    {rows ? <>
      <div className="max-h-72 overflow-auto"><table className="w-full text-left"><thead><tr><th>{t.line}</th><th>{t.name}</th><th>{t.status}</th></tr></thead><tbody>{rows.map(r => <tr key={r.line}><td>{r.line}</td><td>{r.data?.name ?? "—"}</td><td>{t.statuses[r.status]}</td></tr>)}</tbody></table></div>
      <Button busy={action.busy} onClick={() => action.run(async () => { const batch = await api<{ imported: number; rejected: number }>("/funnel/import",{ body: { csv,unit,period,confirm: true } }); setResult(batch); setRows(null); reload(); })}>{t.confirm}</Button>
    </> : null}
    {result ? <Notice>{t.imported}: {result.imported} / {result.imported + result.rejected}</Notice> : null}
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
  </Panel>;
}
function Opportunity({ item,reload }: { item: FunnelOpportunity; reload(): void }) {
  const t = useDict(ptBR,en,es); const action = useAction(); const errors = useErrorText();
  const [stage,setStage] = useState<FunnelStage>(item.stage); const [reason,setReason] = useState(""); const [show,setShow] = useState(false);
  const history = useApi<StageEvent[]>(show ? `/funnel/${item.id}/events` : null);
  const last = history.data?.[0];
  const change = (next: FunnelStage, reversalOf?: string) => action.run(async () => { await api(`/funnel/${item.id}/stage`,{ body: { stage: next,reason,reversalOf } }); setStage(next); reload(); history.reload(); });
  return <Panel title={item.name} description={`${item.unit} · ${item.period} · ${item.interest} · ${item.source}`}>
    <p>{t.stages[item.stage]}</p>
    <div className="flex flex-wrap items-end gap-3">
      <Field label={t.stage}><Select value={stage} onChange={e => setStage(e.target.value as FunnelStage)}>{(Object.keys(t.stages) as FunnelStage[]).map(s => <option key={s} value={s}>{t.stages[s]}</option>)}</Select></Field>
      <Field label={t.reason}><TextInput value={reason} maxLength={500} onChange={e => setReason(e.target.value)} /></Field>
      <Button busy={action.busy} disabled={stage === item.stage} onClick={() => change(stage)}>{t.change}</Button>
      <Button onClick={() => setShow(!show)}>{t.history}</Button>
      {show && last?.fromStage && item.stage !== "opt_out" ? <Button busy={action.busy} disabled={!reason.trim()} onClick={() => change(last.fromStage!,last.id)}>{t.reverse}</Button> : null}
    </div>
    {show ? <ul>{history.data?.map(e => <li key={e.id}>{e.at} · {e.actor} · {e.fromStage ? t.stages[e.fromStage] : "—"} → {t.stages[e.toStage]} · {e.reason}</li>)}</ul> : null}
    {history.error ? <Notice tone="fail">{errors(history.error)}</Notice> : null}
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
  </Panel>;
}
