"use client";

import { HandWaving, UserCheck } from "@phosphor-icons/react";
import { useState } from "react";
import en from "../../../i18n/en/handoffs";
import es from "../../../i18n/es/handoffs";
import { fill } from "../../../i18n/locales";
import ptBR from "../../../i18n/pt-BR/handoffs";
import { useDict, useLocale } from "../../../i18n/provider";
import { api, useApi } from "../../../ui/api";
import { useAction, useErrorText } from "../../../ui/errors";
import { formatDateTime, formatPhone } from "../../../ui/format";
import { Badge, Button, EmptyState, Field, Notice, PageHeader, Skeleton, TextInput } from "../../../ui/kit";
import { useLive } from "../../../ui/live";
import type { Handoff, HandoffList } from "../../../ui/types";

const VIEWS = ["open", "mine", "closed"] as const;
type View = (typeof VIEWS)[number];

/**
 * A fila de atendimento humano de texto (RF-04): quem assume suspende a automação daquele telefone,
 * e devolver a retoma. O motivo e o resumo vêm do agente (ou de quem pôs na fila).
 */
export default function HandoffsPage() {
  const t = useDict(ptBR, en, es);
  const errorText = useErrorText();
  const [view, setView] = useState<View>("open");
  const list = useApi<HandoffList>(`/handoffs?view=${view}`);
  useLive(list.reload);
  const items = list.data?.items ?? [];

  return (
    <>
      <PageHeader title={t.title} lead={t.lead} />
      <div role="group" aria-label={t.title} className="flex flex-wrap gap-1">
        {VIEWS.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={view === option}
            onClick={() => setView(option)}
            className={`h-8 cursor-pointer rounded-full border px-3 text-[0.87rem] transition-colors duration-[120ms] ${view === option ? "border-ink bg-ink font-bold text-bg" : "border-line-strong text-muted hover:border-muted hover:text-ink"}`}
          >
            {t.views[option]}
          </button>
        ))}
      </div>
      {list.error && !list.data ? <Notice tone="fail">{errorText(list.error)}</Notice> : null}
      {list.data === undefined && !list.error ? <Skeleton /> : null}
      {list.data && items.length === 0 ? (
        <EmptyState icon={<HandWaving size={32} weight="duotone" aria-hidden />} title={t.empty[view]}>
          <p>{t.emptyBody}</p>
        </EmptyState>
      ) : null}
      <ul className="grid gap-3">
        {items.map((item) => (
          <HandoffItem key={item.id} item={item} userId={list.data?.userId ?? ""} canForce={list.data?.canForceRelease === true} onChanged={list.reload} />
        ))}
      </ul>
    </>
  );
}

function HandoffItem({ item, userId, canForce, onChanged }: { item: Handoff; userId: string; canForce: boolean; onChanged(): void }) {
  const t = useDict(ptBR, en, es);
  const locale = useLocale();
  const action = useAction();
  const [releasing, setReleasing] = useState(false);
  const [note, setNote] = useState("");
  const mine = item.assignedUserId === userId;
  const run = (task: () => Promise<unknown>): void =>
    void action.run(task).then((ok) => {
      if (ok) setReleasing(false);
      onChanged();
    });

  return (
    <li className="grid gap-3 rounded-md border border-line bg-surface px-5 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h2 className="data text-[1.07rem] font-bold">{formatPhone(item.phone)}</h2>
        <Badge tone={item.status === "waiting" ? "warn" : item.status === "attending" ? "accent" : "neutral"}>{t.status[item.status]}</Badge>
      </div>
      <dl className="grid gap-1 text-[0.87rem]">
        <div className="flex gap-1.5">
          <dt className="text-muted">{t.reason}</dt>
          <dd className="font-bold">{item.reason}</dd>
        </div>
        <div className="flex gap-1.5">
          <dt className="text-muted">{t.since}</dt>
          <dd className="data">{formatDateTime(item.createdAt, locale)}</dd>
          <dd className="text-muted">· {t.requestedBy[item.requestedBy]}</dd>
        </div>
        {item.assignedName ? (
          <div className="flex gap-1.5">
            <dt className="text-muted">{t.attendant}</dt>
            <dd className="font-bold">{item.assignedName}</dd>
          </div>
        ) : null}
      </dl>
      <div className="grid gap-1">
        <p className="text-[0.87rem] text-muted">{t.summary}</p>
        <p className="max-w-[72ch] whitespace-pre-line">{item.summary}</p>
      </div>
      {item.status !== "closed" ? <p className="text-[0.87rem] text-muted">{t.automationOff}</p> : <p className="text-[0.87rem] text-muted">{t.automationOn}</p>}
      {item.status === "closed" ? (
        <div className="grid gap-1 border-t border-line pt-3">
          <p className="text-[0.87rem] text-muted">{fill(t.closedBy, { name: item.history.find((entry) => entry.kind === "human_handoff_released")?.actorName ?? t.anonymous, when: item.closedAt ? formatDateTime(item.closedAt, locale) : "" })}</p>
          {item.closingNote ? <p className="whitespace-pre-line">{item.closingNote}</p> : null}
        </div>
      ) : null}
      {item.history.length > 0 ? (
        <details className="border-t border-line pt-3 text-[0.87rem]">
          <summary className="cursor-pointer text-muted">{t.history}</summary>
          <ol className="mt-2 grid gap-1">
            {item.history.map((entry) => (
              <li key={`${entry.kind}-${entry.at}`} className="flex gap-1.5">
                <span className="data text-muted">{formatDateTime(entry.at, locale)}</span>
                <span>{t.event[entry.kind]}</span>
                <span className="text-muted">· {entry.actorName ?? t.anonymous}</span>
              </li>
            ))}
          </ol>
        </details>
      ) : null}

      {item.status === "waiting" ? (
        <div className="flex flex-wrap gap-2 border-t border-line pt-3">
          <Button variant="primary" icon={<UserCheck size={18} weight="duotone" aria-hidden />} busy={action.busy} onClick={() => run(() => api(`/handoffs/${item.id}/assume`, { body: {} }))}>
            {t.assume}
          </Button>
          {!releasing ? <Button variant="ghost" onClick={() => setReleasing(true)}>{t.release}</Button> : null}
        </div>
      ) : null}
      {item.status === "attending" && !(mine || canForce) ? <p className="text-[0.87rem] text-muted">{t.notYours}</p> : null}
      {item.status === "attending" && (mine || canForce) && !releasing ? (
        <div className="border-t border-line pt-3">
          <Button variant="primary" onClick={() => setReleasing(true)}>{t.release}</Button>
        </div>
      ) : null}
      {releasing ? (
        <form
          className="grid gap-3 border-t border-line pt-3"
          onSubmit={(event) => {
            event.preventDefault();
            run(() => api(`/handoffs/${item.id}/release`, { body: { note: note || undefined } }));
          }}
        >
          <Field label={t.releaseNote} hint={t.releaseNoteHint}>
            <TextInput value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} autoFocus />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" busy={action.busy}>{t.confirmRelease}</Button>
            <Button variant="ghost" onClick={() => setReleasing(false)}>{t.keepIt}</Button>
          </div>
        </form>
      ) : null}
      {action.error ? <Notice tone="fail">{action.error}</Notice> : null}
    </li>
  );
}
