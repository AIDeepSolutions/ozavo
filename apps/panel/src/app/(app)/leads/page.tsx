"use client";
import { useEffect, useState } from "react";
import type { LeadCaptureRow, LeadResponseRow, LeadSettings } from "@ozavo/core";
import ptBR from "../../../i18n/pt-BR/leads";
import en from "../../../i18n/en/leads";
import es from "../../../i18n/es/leads";
import { fill } from "../../../i18n/locales";
import { useDict, useLocale } from "../../../i18n/provider";
import { ApiFailure, api, useApi } from "../../../ui/api";
import { formatDateTime } from "../../../ui/format";
import { Button, Field, Notice, PageHeader, Panel, Select, TextArea, TextInput } from "../../../ui/kit";
import { canOperateLeads, canSeeLeads } from "../../../ui/lead-access";
import { useMe } from "../../../ui/me";

// A tela só fala com as rotas `/leads`. A fila de resposta é simulada: não há botão que envie ou ligue.
type Dict = typeof ptBR;
interface Overview { settings: LeadSettings; captures: LeadCaptureRow[]; responses: LeadResponseRow[]; failed: number }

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

export default function LeadsPage() {
  const t = useDict(ptBR, en, es);
  const role = useMe()?.role;
  const allowed = canSeeLeads(role);
  const operate = canOperateLeads(role);
  const overview = useApi<Overview>(allowed ? "/leads" : null);
  const data = overview.data;
  return <>
    <PageHeader title={t.title} lead={t.lead} />
    <Notice tone="warn">{t.testMode}</Notice>
    {!allowed ? <Notice>{t.noAccess}</Notice> : null}
    {allowed && !operate ? <Notice>{t.readOnly}</Notice> : null}
    {data ? <>
      <Responses items={data.responses} operate={operate} reload={overview.reload} />
      <Captures data={data} operate={operate} reload={overview.reload} />
      {operate ? <Settings settings={data.settings} reload={overview.reload} /> : null}
    </> : null}
  </>;
}

function Responses({ items, operate, reload }: { items: LeadResponseRow[]; operate: boolean; reload(): void }) {
  const t = useDict(ptBR, en, es); const locale = useLocale(); const action = useRun();
  return <Panel title={t.responsesTitle} description={t.responsesHint}>
    {items.length === 0 ? <p className="text-muted">{t.responsesEmpty}</p> :
      <div className="overflow-auto"><table className="w-full text-left"><thead><tr><th>{t.name}</th><th>{t.phone}</th><th>{t.priority}</th><th>{t.due}</th>{operate ? <th /> : null}</tr></thead>
        <tbody>{items.map((r) => <tr key={r.id}><td>{r.name}</td><td>{r.phone}</td><td>{t.priorities[r.priority]}</td><td>{formatDateTime(String(r.dueAt), locale)}</td>
          {operate ? <td><Button busy={action.busy} onClick={() => action.run(async () => { await api(`/leads/responses/${r.id}`, { method: "POST" }); reload(); })}>{t.done}</Button></td> : null}</tr>)}</tbody></table></div>}
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
  </Panel>;
}

function Captures({ data, operate, reload }: { data: Overview; operate: boolean; reload(): void }) {
  const t = useDict(ptBR, en, es); const locale = useLocale(); const action = useRun();
  const retry = (id?: string) => action.run(async () => { await api("/leads/captures/retry", { method: "POST", body: id ? { id } : {} }); reload(); });
  return <Panel title={t.capturesTitle} description={data.failed > 0 ? fill(t.failedCount, { count: String(data.failed) }) : undefined}
    actions={operate && data.failed > 0 ? <Button busy={action.busy} onClick={() => retry()}>{t.retryAll}</Button> : undefined}>
    {data.captures.length === 0 ? <p className="text-muted">{t.capturesEmpty}</p> :
      <div className="overflow-auto"><table className="w-full text-left"><thead><tr><th>{t.when}</th><th>{t.name}</th><th>{t.phone}</th><th>{t.channel}</th><th>{t.origin}</th><th>{t.campaign}</th><th>{t.result}</th></tr></thead>
        <tbody>{data.captures.map((c) => <tr key={c.id}>
          <td>{formatDateTime(String(c.receivedAt), locale)}</td><td>{c.name ?? "—"}</td><td>{c.phone}</td><td>{t.channels[c.channel]}</td>
          <td>{[c.source, c.utm.medium].filter(Boolean).join(" / ")}</td><td>{c.campaign ?? "—"}</td>
          <td>{c.status === "failed" ? <>{t.statuses.failed}: {Object.hasOwn(t.errors, c.error ?? "") ? t.errors[c.error as keyof Dict["errors"]] : c.error}{operate ? <> <Button busy={action.busy} onClick={() => retry(c.id)}>{t.retry}</Button></> : null}</>
            : c.outcome ? t.outcomes[c.outcome as keyof Dict["outcomes"]] : t.statuses[c.status as keyof Dict["statuses"]]}</td>
        </tr>)}</tbody></table></div>}
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
  </Panel>;
}

const lines = (value: string): string[] => value.split("\n").map((v) => v.trim()).filter(Boolean);

function Settings({ settings, reload }: { settings: LeadSettings; reload(): void }) {
  const t = useDict(ptBR, en, es); const action = useRun();
  const [form, setForm] = useState({ ...settings, units: settings.units.join("\n"), grades: settings.grades.join("\n"), interests: settings.interests.join("\n") });
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const save = () => action.run(async () => {
    const { formSlug: _slug, ...rest } = form;
    await api("/leads", { method: "PUT", body: { ...rest, units: lines(form.units), grades: lines(form.grades), interests: lines(form.interests) } });
    reload();
  });
  return <Panel title={t.settingsTitle}>
    <label className="flex items-center gap-2"><input type="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} /><span>{t.enabled}</span></label>
    {settings.formSlug ? <Field label={t.formLink} hint={t.formLinkHint}><TextInput mono readOnly value={`${origin}/forms/${settings.formSlug}`} /></Field> : null}
    <Field label={t.schoolName}><TextInput value={form.schoolName} maxLength={200} onChange={(e) => set({ schoolName: e.target.value })} /></Field>
    <Field label={t.units}><TextArea rows={3} value={form.units} onChange={(e) => set({ units: e.target.value })} /></Field>
    <Field label={t.grades}><TextArea rows={3} value={form.grades} onChange={(e) => set({ grades: e.target.value })} /></Field>
    <Field label={t.interests}><TextArea rows={3} value={form.interests} onChange={(e) => set({ interests: e.target.value })} /></Field>
    <Field label={t.noticeVersion}><TextInput value={form.noticeVersion} maxLength={40} onChange={(e) => set({ noticeVersion: e.target.value })} /></Field>
    <Field label={t.noticeText}><TextArea rows={4} value={form.noticeText} maxLength={4000} onChange={(e) => set({ noticeText: e.target.value })} /></Field>
    <Field label={t.priority}><Select value={form.responsePriority} onChange={(e) => set({ responsePriority: e.target.value as LeadSettings["responsePriority"] })}>
      {(["high", "normal", "low"] as const).map((p) => <option key={p} value={p}>{t.priorities[p]}</option>)}</Select></Field>
    <Field label={t.windowStart}><TextInput type="time" value={form.responseWindowStart} onChange={(e) => set({ responseWindowStart: e.target.value })} /></Field>
    <Field label={t.windowEnd}><TextInput type="time" value={form.responseWindowEnd} onChange={(e) => set({ responseWindowEnd: e.target.value })} /></Field>
    <Button busy={action.busy} onClick={save}>{t.save}</Button>
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
  </Panel>;
}
