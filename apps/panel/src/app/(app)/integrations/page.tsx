"use client";

import { useState } from "react";
import en from "../../../i18n/en/integrations";
import es from "../../../i18n/es/integrations";
import ptBR from "../../../i18n/pt-BR/integrations";
import { useDict } from "../../../i18n/provider";
import { api, useApi } from "../../../ui/api";
import { useErrorText } from "../../../ui/errors";
import { Badge, Notice, PageHeader, Panel, Skeleton } from "../../../ui/kit";

type Exception = { id: string; reason: string; attempts: number; status: "open" | "queued"; createdAt: string };
type Report = { id: string; adapter: string; status: string; checked: number; divergences: number; startedAt: string };

export default function IntegrationsPage() {
  const t = useDict(ptBR, en, es); const errorText = useErrorText(); const [discard, setDiscard] = useState("");
  const state = useApi<{ exceptions: Exception[] }>("/integrations/exceptions"); const reports = useApi<{ reports: Report[] }>("/integrations/reconciliation");
  const act = async (id: string, action: "reprocess" | "discard") => { await api(`/integrations/exceptions/${id}`, { method: "POST", body: action === "discard" ? { action, reason: discard } : { action } }); setDiscard(""); state.reload(); };
  return <><PageHeader title={t.title} lead={t.lead} />
    {state.error && !state.data ? <Notice tone="fail">{errorText(state.error)}</Notice> : null}
    {!state.data && !state.error ? <Skeleton lines={4} /> : null}
    {state.data?.exceptions.length === 0 ? <p className="text-muted">{t.empty}</p> : null}
    {state.data?.exceptions.length ? <Panel title={t.title}><div className="grid gap-3">{state.data.exceptions.map((item) => <div key={item.id} className="grid gap-2 rounded-md border border-line p-4 md:grid-cols-[1fr_auto]"><div><p>{item.reason}</p><p className="text-[0.87rem] text-muted">{t.attempts}: {item.attempts} · <Badge tone={item.status === "queued" ? "accent" : "neutral"}>{item.status === "queued" ? t.queued : t.open}</Badge></p></div><div className="flex flex-wrap items-center gap-2"><button type="button" className="rounded-xs border border-line px-3 py-1.5 font-bold" onClick={() => void act(item.id, "reprocess")}>{t.reprocess}</button><input aria-label={t.discardReason} value={discard} onChange={(event) => setDiscard(event.target.value)} placeholder={t.discardReason} className="rounded-xs border border-line px-2 py-1.5" /><button type="button" className="rounded-xs border border-line px-3 py-1.5 font-bold" onClick={() => void act(item.id, "discard")} disabled={!discard.trim()}>{t.discard}</button></div></div>)}</div></Panel> : null}
    <Panel title={t.reports}><div className="grid gap-2">{reports.data?.reports.map((report) => <p key={report.id} className="text-muted">{report.adapter}: {report.checked} {t.checked}, {report.divergences} {t.divergences}</p>) ?? <p className="text-muted">{t.empty}</p>}</div></Panel>
  </>;
}
