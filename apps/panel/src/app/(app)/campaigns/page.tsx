"use client";
import { useState } from "react";
import type { CampaignItemRow, CampaignPlaybook, CampaignPlaybookId, CampaignRunResult, CampaignSettings, CampaignSummary } from "@ozavo/core";
import ptBR from "../../../i18n/pt-BR/campaigns";
import en from "../../../i18n/en/campaigns";
import es from "../../../i18n/es/campaigns";
import { fill } from "../../../i18n/locales";
import { useDict, useLocale } from "../../../i18n/provider";
import { ApiFailure, api, useApi } from "../../../ui/api";
import { canApproveCampaigns, canOperateCampaigns, canSeeCampaigns } from "../../../ui/campaign-access";
import { formatDateTime } from "../../../ui/format";
import { Button, Field, Notice, PageHeader, Panel, Select, TextArea, TextInput } from "../../../ui/kit";
import { useMe } from "../../../ui/me";

// A tela só fala com as rotas `/campaigns`. O disparo é simulado: não há botão que envie ou ligue.
type Dict = typeof ptBR;
interface Overview { settings: CampaignSettings; playbooks: Record<CampaignPlaybookId, CampaignPlaybook>; campaigns: CampaignSummary[] }
const label = <T extends Record<string, string>>(map: T, key: string | null): string => (key !== null && Object.hasOwn(map, key) ? map[key as keyof T] ?? key : key ?? "—");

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

export default function CampaignsPage() {
  const t = useDict(ptBR, en, es);
  const role = useMe()?.role;
  const allowed = canSeeCampaigns(role);
  const operate = canOperateCampaigns(role);
  const overview = useApi<Overview>(allowed ? "/campaigns" : null);
  const data = overview.data;
  return <>
    <PageHeader title={t.title} lead={t.lead} />
    <Notice tone="warn">{t.testMode}</Notice>
    {!allowed ? <Notice>{t.noAccess}</Notice> : null}
    {allowed && !operate ? <Notice>{t.readOnly}</Notice> : null}
    {data ? <>
      {operate ? <Controls settings={data.settings} reload={overview.reload} /> : data.settings.paused ? <Notice tone="warn">{t.pausedNotice}</Notice> : null}
      <List data={data} operate={operate} approve={canApproveCampaigns(role)} reload={overview.reload} />
      {operate ? <Create playbooks={data.playbooks} reload={overview.reload} /> : null}
      {operate ? <OptOut reload={overview.reload} /> : null}
      {operate ? <Settings settings={data.settings} reload={overview.reload} /> : null}
    </> : null}
  </>;
}

function Controls({ settings, reload }: { settings: CampaignSettings; reload(): void }) {
  const t = useDict(ptBR, en, es); const action = useRun();
  const [result, setResult] = useState<CampaignRunResult | null>(null);
  return <Panel actions={<>
    <Button busy={action.busy} onClick={() => action.run(async () => { await api("/campaigns/pause", { method: "POST", body: { paused: !settings.paused } }); reload(); })}>{settings.paused ? t.resume : t.pause}</Button>
    <Button busy={action.busy} onClick={() => action.run(async () => { setResult(await api<CampaignRunResult>("/campaigns/run", { method: "POST" })); reload(); })}>{t.run}</Button>
  </>}>
    {settings.paused ? <Notice tone="warn">{t.pausedNotice}</Notice> : null}
    {result ? <p className="text-muted">{fill(t.runResult, { sent: String(result.sent), deferred: String(result.deferred), cancelled: String(result.cancelled), stopped: String(result.stopped) })}</p> : null}
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
  </Panel>;
}

function List({ data, operate, approve, reload }: { data: Overview; operate: boolean; approve: boolean; reload(): void }) {
  const t = useDict(ptBR, en, es); const action = useRun();
  const [open, setOpen] = useState<string | null>(null);
  const step = (id: string, path: string) => action.run(async () => { await api(`/campaigns/${id}/${path}`, { method: "POST", ...(path === "schedule" ? { body: {} } : {}) }); reload(); });
  return <Panel title={t.listTitle}>
    {data.campaigns.length === 0 ? <p className="text-muted">{t.empty}</p> :
      <div className="overflow-auto"><table className="w-full text-left"><thead><tr><th>{t.name}</th><th>{t.playbook}</th><th>{t.channel}</th><th>{t.status}</th><th>{t.counts}</th><th>{t.monitor}</th><th /></tr></thead>
        <tbody>{data.campaigns.map((c) => <tr key={c.id}>
          <td>{c.name}</td><td>{t.playbooks[c.playbook]}</td><td>{t.channels[c.channel]}</td><td>{t.statuses[c.status]}</td>
          <td>{(Object.entries(c.counts) as [keyof Dict["itemStatuses"], number][]).filter(([, n]) => n > 0).map(([k, n]) => `${t.itemStatuses[k]}: ${n}`).join(" · ") || "—"}</td>
          <td>{[c.touches, c.delivered, c.replied, c.errors].join(" / ")}</td>
          <td className="flex flex-wrap gap-2">
            {operate && (c.status === "draft" || c.status === "previewed") ? <Button busy={action.busy} onClick={() => step(c.id, "preview")}>{t.preview}</Button> : null}
            {approve && c.status === "previewed" ? <Button busy={action.busy} onClick={() => step(c.id, "approve")}>{t.approve}</Button> : null}
            {operate && c.status === "approved" ? <Button busy={action.busy} onClick={() => step(c.id, "schedule")}>{t.schedule}</Button> : null}
            <Button onClick={() => setOpen(open === c.id ? null : c.id)}>{open === c.id ? t.hide : t.details}</Button>
          </td>
        </tr>)}</tbody></table></div>}
    {open ? <Items id={open} playbook={data.campaigns.find((c) => c.id === open)?.playbook ?? null} playbooks={data.playbooks} operate={operate} reload={reload} /> : null}
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
  </Panel>;
}

function Items({ id, playbook, playbooks, operate, reload }: { id: string; playbook: CampaignPlaybookId | null; playbooks: Overview["playbooks"]; operate: boolean; reload(): void }) {
  const t = useDict(ptBR, en, es); const locale = useLocale(); const action = useRun();
  const detail = useApi<{ items: CampaignItemRow[] }>(`/campaigns/${id}`);
  const events = ["delivered", "error", "no_reply", "opt_out", ...(playbook ? playbooks[playbook].stops : [])];
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const record = (item: string) => action.run(async () => { await api(`/campaigns/items/${item}`, { method: "POST", body: { event: chosen[item] ?? "delivered" } }); detail.reload(); reload(); });
  return <div className="overflow-auto"><table className="w-full text-left"><thead><tr><th>{t.name}</th><th>{t.phone}</th><th>{t.status}</th><th>{t.reason}</th><th>{t.attempts}</th><th>{t.due}</th><th>{t.lastResult}</th>{operate ? <th>{t.simulate}</th> : null}</tr></thead>
    <tbody>{(detail.data?.items ?? []).map((i) => <tr key={i.id}>
      <td>{i.name}</td><td>{i.phone}</td><td>{t.itemStatuses[i.status]}</td>
      <td>{i.skipReason ? label(t.skipReasons, i.skipReason) : i.stopReason ? label(t.events, i.stopReason) : i.reason}</td>
      <td>{i.attempts}</td><td>{i.dueAt ? formatDateTime(String(i.dueAt), locale) : "—"}</td><td>{label(t.events, i.lastResult)}</td>
      {operate ? <td>{i.status === "sent" || i.status === "queued" ? <span className="flex gap-2">
        <Select value={chosen[i.id] ?? "delivered"} onChange={(e) => setChosen((c) => ({ ...c, [i.id]: e.target.value }))}>
          {(i.status === "sent" ? events : ["opt_out"]).map((e) => <option key={e} value={e}>{label(t.events, e)}</option>)}</Select>
        <Button busy={action.busy} onClick={() => record(i.id)}>{t.apply}</Button></span> : null}</td> : null}
    </tr>)}</tbody></table>
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
  </div>;
}

const lines = (value: string): string[] => value.split("\n").map((v) => v.trim()).filter(Boolean);

function Create({ playbooks, reload }: { playbooks: Overview["playbooks"]; reload(): void }) {
  const t = useDict(ptBR, en, es); const action = useRun();
  const [form, setForm] = useState({ name: "", playbook: "historical_lead" as CampaignPlaybookId, channel: "text", grade: "", conditions: "", link: "", eventName: "", deadline: "", pending: "" });
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const params = (): Record<string, unknown> => {
    if (form.playbook === "grade_vacancy") return { grade: form.grade, conditions: form.conditions };
    if (form.playbook === "referral_event") return { link: form.link, ...(form.eventName ? { eventName: form.eventName } : {}) };
    if (form.playbook === "re_enrollment") return { deadline: form.deadline, contactIds: lines(form.pending) };
    return {};
  };
  const create = () => action.run(async () => { await api("/campaigns", { method: "POST", body: { name: form.name, playbook: form.playbook, channel: form.channel, params: params() } }); set({ name: "" }); reload(); });
  return <Panel title={t.newTitle}>
    <Field label={t.name}><TextInput value={form.name} maxLength={120} onChange={(e) => set({ name: e.target.value })} /></Field>
    <Field label={t.playbook}><Select value={form.playbook} onChange={(e) => set({ playbook: e.target.value as CampaignPlaybookId, channel: "text" })}>
      {(Object.keys(playbooks) as CampaignPlaybookId[]).map((p) => <option key={p} value={p}>{t.playbooks[p]}</option>)}</Select></Field>
    <Field label={t.channel}><Select value={form.channel} onChange={(e) => set({ channel: e.target.value })}>
      {playbooks[form.playbook].channels.map((c) => <option key={c} value={c}>{t.channels[c]}</option>)}</Select></Field>
    {form.playbook === "grade_vacancy" ? <>
      <Field label={t.grade}><TextInput value={form.grade} maxLength={120} onChange={(e) => set({ grade: e.target.value })} /></Field>
      <Field label={t.conditions}><TextArea rows={3} value={form.conditions} maxLength={500} onChange={(e) => set({ conditions: e.target.value })} /></Field>
    </> : null}
    {form.playbook === "referral_event" ? <>
      <Field label={t.link}><TextInput value={form.link} maxLength={500} onChange={(e) => set({ link: e.target.value })} /></Field>
      <Field label={t.eventName}><TextInput value={form.eventName} maxLength={120} onChange={(e) => set({ eventName: e.target.value })} /></Field>
    </> : null}
    {form.playbook === "re_enrollment" ? <>
      <Field label={t.deadline}><TextInput type="date" value={form.deadline} onChange={(e) => set({ deadline: e.target.value })} /></Field>
      <Field label={t.pendingIds}><TextArea rows={4} value={form.pending} onChange={(e) => set({ pending: e.target.value })} /></Field>
    </> : null}
    <Button busy={action.busy} onClick={create}>{t.create}</Button>
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
  </Panel>;
}

function OptOut({ reload }: { reload(): void }) {
  const t = useDict(ptBR, en, es); const action = useRun();
  const [phone, setPhone] = useState("");
  return <Panel title={t.optOutTitle} description={t.optOutHint}>
    <Field label={t.phone}><TextInput value={phone} maxLength={40} onChange={(e) => setPhone(e.target.value)} /></Field>
    <Button busy={action.busy} onClick={() => action.run(async () => { await api("/campaigns/opt-out", { method: "POST", body: { phone } }); setPhone(""); reload(); })}>{t.optOut}</Button>
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
  </Panel>;
}

function Settings({ settings, reload }: { settings: CampaignSettings; reload(): void }) {
  const t = useDict(ptBR, en, es); const action = useRun();
  const [form, setForm] = useState(settings);
  const set = (patch: Partial<CampaignSettings>) => setForm((f) => ({ ...f, ...patch }));
  const number = (key: "maxTouchesPerPeriod" | "periodDays" | "maxAttempts" | "retryAfterDays", text: string) =>
    <Field label={text}><TextInput type="number" min={1} value={form[key]} onChange={(e) => set({ [key]: Number(e.target.value) })} /></Field>;
  const save = () => action.run(async () => {
    const { paused: _p, pausedAt: _a, ...body } = form;
    await api("/campaigns", { method: "PUT", body });
    reload();
  });
  return <Panel title={t.settingsTitle}>
    <label className="flex items-center gap-2"><input type="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} /><span>{t.enabled}</span></label>
    {number("maxTouchesPerPeriod", t.maxTouches)}
    {number("periodDays", t.periodDays)}
    {number("maxAttempts", t.maxAttempts)}
    {number("retryAfterDays", t.retryAfterDays)}
    <Field label={t.windowStart}><TextInput type="time" value={form.windowStart} onChange={(e) => set({ windowStart: e.target.value })} /></Field>
    <Field label={t.windowEnd}><TextInput type="time" value={form.windowEnd} onChange={(e) => set({ windowEnd: e.target.value })} /></Field>
    <Button busy={action.busy} onClick={save}>{t.save}</Button>
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
  </Panel>;
}
