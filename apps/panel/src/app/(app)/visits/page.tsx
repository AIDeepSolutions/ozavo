"use client";
import { useState } from "react";
import type { VisitMessageKind, VisitStatus } from "@ozavo/core";
import ptBR from "../../../i18n/pt-BR/visits";
import en from "../../../i18n/en/visits";
import es from "../../../i18n/es/visits";
import { fill } from "../../../i18n/locales";
import { useDict, useLocale } from "../../../i18n/provider";
import { ApiFailure, api, useApi } from "../../../ui/api";
import { formatDateTime } from "../../../ui/format";
import { useMe } from "../../../ui/me";
import { Badge, Button, Field, Notice, PageHeader, Panel, Select, TextInput } from "../../../ui/kit";
import { canConfigureVisits, canUseVisits } from "../../../ui/visits-access";

// A tela só fala com as rotas `/visits`. A fila é simulada: nada sai daqui.
type Dict = typeof ptBR;
interface Visit { id: string; opportunityId: string | null; guardianName: string; phone: string; startsAt: string; status: VisitStatus; next: VisitStatus[]; canReschedule: boolean }
interface Message { id: string; visitId: string; kind: VisitMessageKind; reason: keyof Dict["reasons"]; dueAt: string; status: keyof Dict["states"]; guardianName: string; startsAt: string }
interface Overview { settings: { enabled: boolean; reminderHours: number }; visits: Visit[]; messages: Message[] }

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
/** Uma chave por clique: o mesmo pedido repetido (rede, duplo clique) não muda nada duas vezes. */
const requestKey = (): string => globalThis.crypto.randomUUID();
const firstName = (name: string): string => name.trim().split(/\s+/)[0] ?? name;

export default function VisitsPage() {
  const t = useDict(ptBR, en, es);
  const role = useMe()?.role;
  const allowed = canUseVisits(role);
  const overview = useApi<Overview>(allowed ? "/visits" : null);
  const data = overview.data;
  return <>
    <PageHeader title={t.title} lead={t.lead} />
    <Notice tone="warn">{t.disclaimer}</Notice>
    {!allowed ? <Notice>{t.noAccess}</Notice> : null}
    {data && !data.settings.enabled ? <Panel title={t.offTitle} description={t.offHint}>
      {canConfigureVisits(role) ? <Toggle on={false} reload={overview.reload} /> : null}
    </Panel> : null}
    {data?.settings.enabled ? <>
      <NewVisit reload={overview.reload} />
      <Visits data={data} reload={overview.reload} />
      <Queue data={data} />
      {canConfigureVisits(role) ? <Settings hours={data.settings.reminderHours} reload={overview.reload} /> : null}
    </> : null}
  </>;
}

function Toggle({ on, reload }: { on: boolean; reload(): void }) {
  const t = useDict(ptBR, en, es); const action = useRun();
  return <div className="grid justify-start gap-2">
    <Button busy={action.busy} onClick={() => action.run(async () => { await api("/visits", { method: "PUT", body: { enabled: !on } }); reload(); })}>{on ? t.disable : t.enable}</Button>
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
  </div>;
}

function Settings({ hours, reload }: { hours: number; reload(): void }) {
  const t = useDict(ptBR, en, es); const action = useRun(); const [value, setValue] = useState(String(hours));
  return <Panel title={t.settingsTitle}>
    <Field label={t.reminderHours}><TextInput type="number" min={1} max={168} value={value} onChange={(e) => setValue(e.target.value)} /></Field>
    <Button busy={action.busy} onClick={() => action.run(async () => { await api("/visits", { method: "PUT", body: { enabled: true, reminderHours: Number(value) } }); reload(); })}>{t.save}</Button>
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
    <Toggle on reload={reload} />
  </Panel>;
}

function NewVisit({ reload }: { reload(): void }) {
  const t = useDict(ptBR, en, es); const action = useRun();
  const [name, setName] = useState(""); const [phone, setPhone] = useState(""); const [when, setWhen] = useState(""); const [ref, setRef] = useState("");
  const submit = () => action.run(async () => {
    await api("/visits", { body: { guardianName: name, phone, startsAt: new Date(when).toISOString(), ...(ref ? { appointmentRef: ref } : {}), requestKey: requestKey() } });
    setName(""); setPhone(""); setWhen(""); setRef(""); reload();
  });
  return <Panel title={t.newTitle} description={t.newHint}>
    <div className="grid gap-3 md:grid-cols-4">
      <Field label={t.guardianName}><TextInput value={name} maxLength={200} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label={t.phone}><TextInput value={phone} maxLength={40} onChange={(e) => setPhone(e.target.value)} /></Field>
      <Field label={t.startsAt}><TextInput type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} /></Field>
      <Field label={t.appointmentRef}><TextInput value={ref} maxLength={200} onChange={(e) => setRef(e.target.value)} /></Field>
    </div>
    <Button busy={action.busy} disabled={!name || !phone || !when} onClick={submit}>{t.create}</Button>
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
  </Panel>;
}

function Visits({ data, reload }: { data: Overview; reload(): void }) {
  const t = useDict(ptBR, en, es); const locale = useLocale();
  return <Panel title={t.listTitle}>
    {data.visits.length === 0 ? <p>{t.empty}</p> : null}
    {data.visits.map((visit) => <div key={visit.id} className="grid gap-2 border-t border-line pt-3">
      <p className="flex flex-wrap items-center gap-2"><strong>{visit.guardianName}</strong> · <span className="data">{visit.phone}</span> · {formatDateTime(visit.startsAt, locale)} <Badge>{t.statuses[visit.status]}</Badge>{visit.opportunityId ? <Badge tone="accent">{t.funnelLinked}</Badge> : null}</p>
      <Report visit={visit} reload={reload} />
    </div>)}
  </Panel>;
}

function Report({ visit, reload }: { visit: Visit; reload(): void }) {
  const t = useDict(ptBR, en, es); const action = useRun();
  const [status, setStatus] = useState<VisitStatus | "">(""); const [when, setWhen] = useState("");
  if (visit.next.length === 0 && !visit.canReschedule) return null;
  return <div className="flex flex-wrap items-end gap-3">
    {visit.next.length > 0 ? <>
      <Field label={t.report}><Select value={status} onChange={(e) => setStatus(e.target.value as VisitStatus)}><option value="" />{visit.next.map((s) => <option key={s} value={s}>{t.statuses[s]}</option>)}</Select></Field>
      <Button busy={action.busy} disabled={!status} onClick={() => action.run(async () => { await api(`/visits/${visit.id}`, { body: { status, requestKey: requestKey() } }); setStatus(""); reload(); })}>{t.report}</Button>
    </> : null}
    {visit.canReschedule ? <>
      <Field label={t.reschedule}><TextInput type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} /></Field>
      <Button busy={action.busy} disabled={!when} onClick={() => action.run(async () => { await api(`/visits/${visit.id}`, { body: { status: "scheduled", startsAt: new Date(when).toISOString(), requestKey: requestKey() } }); setWhen(""); reload(); })}>{t.rescheduleButton}</Button>
    </> : null}
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
  </div>;
}

function Queue({ data }: { data: Overview }) {
  const t = useDict(ptBR, en, es); const locale = useLocale();
  return <Panel title={t.queueTitle} description={t.queueHint}>
    {data.messages.length === 0 ? <p>{t.queueEmpty}</p> : null}
    {data.messages.length > 0 ? <div className="overflow-auto"><table className="w-full text-left">
      <thead><tr><th>{t.when}</th><th>{t.kind}</th><th>{t.reason}</th><th>{t.state}</th><th>{t.text}</th></tr></thead>
      <tbody>{data.messages.map((m) => <tr key={m.id}>
        <td>{formatDateTime(m.dueAt, locale)}</td><td>{t.kinds[m.kind]}</td><td>{t.reasons[m.reason]}</td>
        <td><Badge tone={m.status === "simulated" ? "ok" : m.status === "blocked" ? "fail" : "neutral"}>{t.states[m.status]}</Badge></td>
        <td>{fill(t.messages[m.kind], { name: firstName(m.guardianName), date: formatDateTime(m.startsAt, locale) })}</td>
      </tr>)}</tbody>
    </table></div> : null}
  </Panel>;
}
