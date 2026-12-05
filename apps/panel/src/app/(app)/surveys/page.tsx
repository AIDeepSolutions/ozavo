"use client";
import { useState } from "react";
import ptBR from "../../../i18n/pt-BR/surveys";
import en from "../../../i18n/en/surveys";
import es from "../../../i18n/es/surveys";
import { fill } from "../../../i18n/locales";
import { useDict } from "../../../i18n/provider";
import { ApiFailure, api, useApi } from "../../../ui/api";
import { useMe } from "../../../ui/me";
import { Badge, Button, Field, Notice, PageHeader, Panel, TextInput } from "../../../ui/kit";
import { Invites, type Question } from "./invites";
import { canHandleRetentionTasks, canOperateSurveys, canSeeSurveys } from "../../../ui/survey-access";

// A tela só fala com as rotas `/surveys`. A fila é simulada: nada sai daqui. Toda frase vem do dicionário:
// o servidor guarda só fatos (tipo, motivo, nota, comentário), e a frase da tarefa é montada aqui.
type Dict = typeof ptBR;
interface SurveyRow { id: string; name: string; status: keyof Dict["statuses"]; questions: Question[]; counts: { queued: number; answered: number; skipped: number; cancelled: number } | null }
interface Task { id: string; name: string; kind: keyof Dict["taskKinds"]; reason: keyof Dict["taskReasons"]; rating: number | null; summary: string | null }
interface Overview { settings: { enabled: boolean; dissatisfactionMax: number }; surveys: SurveyRow[]; tasks: Task[] }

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

export default function SurveysPage() {
  const t = useDict(ptBR, en, es);
  const role = useMe()?.role;
  const allowed = canSeeSurveys(role);
  const operate = canOperateSurveys(role);
  const overview = useApi<Overview>(allowed ? "/surveys" : null);
  const data = overview.data;
  return <>
    <PageHeader title={t.title} lead={t.lead} />
    <Notice tone="warn">{t.disclaimer}</Notice>
    {!allowed ? <Notice>{t.noAccess}</Notice> : null}
    {data && !data.settings.enabled ? <Panel title={t.offTitle} description={t.offHint}>
      {operate ? <Toggle on={false} max={data.settings.dissatisfactionMax} reload={overview.reload} /> : null}
    </Panel> : null}
    {data?.settings.enabled ? <>
      {operate ? <NewSurvey reload={overview.reload} /> : null}
      <Surveys data={data} operate={operate} reload={overview.reload} />
      <Tasks tasks={data.tasks} handle={canHandleRetentionTasks(role)} reload={overview.reload} />
      {operate ? <Settings max={data.settings.dissatisfactionMax} reload={overview.reload} /> : null}
    </> : null}
  </>;
}

function Toggle({ on, max, reload }: { on: boolean; max: number; reload(): void }) {
  const t = useDict(ptBR, en, es); const action = useRun();
  return <div className="grid justify-start gap-2">
    <Button busy={action.busy} onClick={() => action.run(async () => { await api("/surveys", { method: "PUT", body: { enabled: !on, dissatisfactionMax: max } }); reload(); })}>{on ? t.disable : t.enable}</Button>
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
  </div>;
}

function Settings({ max, reload }: { max: number; reload(): void }) {
  const t = useDict(ptBR, en, es); const action = useRun(); const [value, setValue] = useState(String(max));
  return <Panel title={t.settingsTitle}>
    <Field label={t.dissatisfactionMax}><TextInput type="number" min={1} max={4} value={value} onChange={(e) => setValue(e.target.value)} /></Field>
    <Button busy={action.busy} onClick={() => action.run(async () => { await api("/surveys", { method: "PUT", body: { enabled: true, dissatisfactionMax: Number(value) } }); reload(); })}>{t.save}</Button>
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
    <Toggle on max={max} reload={reload} />
  </Panel>;
}

function NewSurvey({ reload }: { reload(): void }) {
  const t = useDict(ptBR, en, es); const action = useRun();
  const [name, setName] = useState(""); const [satisfaction, setSatisfaction] = useState(t.defaults.satisfaction);
  const [leaving, setLeaving] = useState(t.defaults.leaving); const [free, setFree] = useState("");
  const submit = () => action.run(async () => {
    const questions: Question[] = [
      { id: "nps", kind: "scale", prompt: satisfaction, role: "satisfaction" },
      { id: "leave", kind: "yes_no", prompt: leaving, role: "leaving_intent" },
      ...(free.trim() ? [{ id: "free", kind: "text" as const, prompt: free }] : []),
    ];
    await api("/surveys", { body: { name, questions } });
    setName(""); setFree(""); reload();
  });
  return <Panel title={t.newTitle} description={t.newHint}>
    <div className="grid gap-3 md:grid-cols-2">
      <Field label={t.name}><TextInput value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label={t.qSatisfaction}><TextInput value={satisfaction} maxLength={200} onChange={(e) => setSatisfaction(e.target.value)} /></Field>
      <Field label={t.qLeaving}><TextInput value={leaving} maxLength={200} onChange={(e) => setLeaving(e.target.value)} /></Field>
      <Field label={t.qFree}><TextInput value={free} maxLength={200} placeholder={t.defaults.free} onChange={(e) => setFree(e.target.value)} /></Field>
    </div>
    <Button busy={action.busy} disabled={!name.trim() || !satisfaction.trim() || !leaving.trim()} onClick={submit}>{t.create}</Button>
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
  </Panel>;
}

function Surveys({ data, operate, reload }: { data: Overview; operate: boolean; reload(): void }) {
  const t = useDict(ptBR, en, es);
  return <Panel title={t.listTitle}>
    {data.surveys.length === 0 ? <p>{t.empty}</p> : null}
    {data.surveys.map((survey) => <SurveyItem key={survey.id} survey={survey} operate={operate} reload={reload} />)}
  </Panel>;
}

function SurveyItem({ survey, operate, reload }: { survey: SurveyRow; operate: boolean; reload(): void }) {
  const t = useDict(ptBR, en, es); const action = useRun();
  const [message, setMessage] = useState<{ text: string; warn: boolean } | null>(null);
  const [open, setOpen] = useState(false);
  const counts = survey.counts ?? { queued: 0, answered: 0, skipped: 0, cancelled: 0 };
  return <div className="grid gap-2 border-t border-line pt-3">
    <p className="flex flex-wrap items-center gap-2"><strong>{survey.name}</strong> <Badge tone={survey.status === "active" ? "ok" : "neutral"}>{t.statuses[survey.status]}</Badge> <span className="text-muted">{fill(t.counts, counts)}</span></p>
    <div className="flex flex-wrap items-center gap-2">
      {operate && survey.status !== "closed" ? <Button busy={action.busy} onClick={() => action.run(async () => {
        const result = await api<{ invited: number; truncated: boolean }>(`/surveys/${survey.id}/launch`, { method: "POST" });
        setMessage({ text: `${fill(t.launched, { invited: result.invited })}${result.truncated ? ` ${t.truncated}` : ""}`, warn: result.truncated });
        reload();
      })}>{t.launch}</Button> : null}
      {operate && survey.status !== "closed" ? <Button busy={action.busy} onClick={() => action.run(async () => { await api(`/surveys/${survey.id}/close`, { method: "POST" }); reload(); })}>{t.close}</Button> : null}
      {survey.status !== "draft" ? <Button onClick={() => setOpen(!open)}>{open ? t.hideInvites : t.invites}</Button> : null}
    </div>
    {message ? <Notice tone={message.warn ? "warn" : "ok"}>{message.text}</Notice> : null}
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
    {open ? <Invites surveyId={survey.id} questions={survey.questions} operate={operate} reload={reload} /> : null}
  </div>;
}

function Tasks({ tasks, handle, reload }: { tasks: Task[]; handle: boolean; reload(): void }) {
  const t = useDict(ptBR, en, es); const action = useRun();
  return <Panel title={t.tasksTitle} description={t.tasksHint}>
    {tasks.length === 0 ? <p>{t.tasksEmpty}</p> : null}
    {tasks.map((task) => <div key={task.id} className="grid gap-1 border-t border-line pt-3">
      <p className="flex flex-wrap items-center gap-2"><strong>{task.name}</strong> <Badge tone="warn">{t.taskKinds[task.kind]}{task.rating !== null ? ` · ${fill(t.taskRating, { rating: task.rating })}` : ""}</Badge> <span className="text-muted">{t.taskReasons[task.reason]}</span></p>
      {task.summary ? <p>{fill(t.taskComment, { text: task.summary })}</p> : null}
      {handle ? <div><Button busy={action.busy} onClick={() => action.run(async () => { await api(`/surveys/tasks/${task.id}/close`, { method: "POST" }); reload(); })}>{t.done}</Button></div> : null}
    </div>)}
    {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
  </Panel>;
}
