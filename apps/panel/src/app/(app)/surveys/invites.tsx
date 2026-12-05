"use client";
import { useState } from "react";
import ptBR from "../../../i18n/pt-BR/surveys";
import en from "../../../i18n/en/surveys";
import es from "../../../i18n/es/surveys";
import { useDict } from "../../../i18n/provider";
import { ApiFailure, api, useApi } from "../../../ui/api";
import { Badge, Button, Field, Notice, Select, TextInput } from "../../../ui/kit";

// Os convites de uma pesquisa e a resposta informada à mão. Moram fora de `page.tsx` porque a página do
// Next só exporta a própria página, e o teste de tela precisa montar esta peça sozinha.
type Dict = typeof ptBR;
export type Question = { id: string; kind: "scale" | "yes_no" | "text"; prompt: string; role?: string };
interface Invite { id: string; name: string; status: keyof Dict["inviteStates"]; skipReason: keyof Dict["skipReasons"] | null }
interface Detail { invites: Invite[] }
interface Sent { taskId: string | null; blocked: "opt_out" | "do_not_call" | null }

export function Invites({ surveyId, questions, operate, reload }: { surveyId: string; questions: Question[]; operate: boolean; reload(): void }) {
  const t = useDict(ptBR, en, es);
  const detail = useApi<Detail>(`/surveys/${surveyId}`);
  const [answering, setAnswering] = useState<string | null>(null);
  // O desfecho da resposta mora aqui, e não no <Answer>: registrar fecha o formulário, e o aviso de
  // "nada foi gravado" (ou de resposta registrada) precisa continuar na tela depois disso.
  const [outcome, setOutcome] = useState<{ text: string; warn: boolean } | null>(null);
  const invites = detail.data?.invites ?? [];
  const done = (sent: Sent): void => {
    setOutcome(sent.blocked ? { text: t.blocked[sent.blocked], warn: true } : { text: sent.taskId ? t.answeredTask : t.answered, warn: false });
    setAnswering(null); detail.reload(); reload();
  };
  return <div className="grid gap-2 rounded-sm bg-sunken p-3">
    <strong>{t.invitesTitle}</strong>
    {outcome ? <Notice tone={outcome.warn ? "warn" : "ok"}>{outcome.text}</Notice> : null}
    {detail.data && invites.length === 0 ? <p>{t.noInvites}</p> : null}
    {invites.map((invite) => <div key={invite.id} className="grid gap-2">
      <p className="flex flex-wrap items-center gap-2">{invite.name} <Badge tone={invite.status === "queued" ? "accent" : invite.status === "answered" ? "ok" : "neutral"}>{t.inviteStates[invite.status]}</Badge>
        {invite.skipReason ? <span className="text-muted">{t.skipReasons[invite.skipReason]}</span> : null}
        {operate && invite.status === "queued" ? <Button onClick={() => { setOutcome(null); setAnswering(answering === invite.id ? null : invite.id); }}>{t.answerTitle}</Button> : null}</p>
      {answering === invite.id ? <Answer inviteId={invite.id} questions={questions} done={done} /> : null}
    </div>)}
  </div>;
}

function Answer({ inviteId, questions, done }: { inviteId: string; questions: Question[]; done(sent: Sent): void }) {
  const t = useDict(ptBR, en, es);
  const [state, setState] = useState({ busy: false, error: "" });
  const [values, setValues] = useState<Record<string, string>>({});
  type Ans = { question: string; kind: "scale"; rating: number } | { question: string; kind: "yes_no"; yes: boolean } | { question: string; kind: "text"; text: string };
  const answers = questions.flatMap((q): Ans[] => {
    const v = values[q.id] ?? "";
    if (v === "") return [];
    if (q.kind === "scale") return [{ question: q.id, kind: "scale" as const, rating: Number(v) }];
    if (q.kind === "yes_no") return [{ question: q.id, kind: "yes_no" as const, yes: v === "yes" }];
    return [{ question: q.id, kind: "text" as const, text: v }];
  });
  const send = async (): Promise<void> => {
    setState({ busy: true, error: "" });
    try {
      const sent = await api<Sent>(`/surveys/invites/${inviteId}`, { body: { answers } });
      setState({ busy: false, error: "" });
      done(sent);
    } catch (error) {
      const code = error instanceof ApiFailure ? error.code : "";
      setState({ busy: false, error: Object.hasOwn(t.errors, code) ? t.errors[code as keyof Dict["errors"]] : error instanceof ApiFailure ? error.message : String(error) });
    }
  };
  return <div className="grid gap-3 md:grid-cols-3">
    {questions.map((q) => <Field key={q.id} label={q.prompt}>
      {q.kind === "text" ? <TextInput value={values[q.id] ?? ""} maxLength={1000} onChange={(e) => setValues({ ...values, [q.id]: e.target.value })} /> :
        <Select value={values[q.id] ?? ""} onChange={(e) => setValues({ ...values, [q.id]: e.target.value })}>
          <option value="">{t.choose}</option>
          {q.kind === "scale" ? [1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>) : <><option value="yes">{t.yes}</option><option value="no">{t.no}</option></>}
        </Select>}
    </Field>)}
    <div className="grid content-end gap-2">
      <Button busy={state.busy} disabled={answers.length === 0} onClick={send}>{t.send}</Button>
      {state.error ? <Notice tone="fail">{state.error}</Notice> : null}
    </div>
  </div>;
}
