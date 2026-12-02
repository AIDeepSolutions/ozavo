"use client";
import { useEffect, useState } from "react";
import ptBR from "../../../i18n/pt-BR/privacy";
import en from "../../../i18n/en/privacy";
import es from "../../../i18n/es/privacy";
import { useDict } from "../../../i18n/provider";
import { fill } from "../../../i18n/locales";
import { api } from "../../../ui/api";
import { ActionStatus, useAction } from "../../../ui/errors";
import { Button, Field, Notice, Panel, TextArea, TextInput } from "../../../ui/kit";

export function LgpdPolicyPanel({ declaration, days: current, onChanged }: { declaration: string; days: number | null; onChanged: () => void }) {
  const t = useDict(ptBR, en, es);
  const legal = useAction();
  const retention = useAction();
  const [text, setText] = useState(declaration);
  const [days, setDays] = useState(current === null ? "" : String(current));
  const [confirming, setConfirming] = useState<number | null>(null);
  useEffect(() => { setText(declaration); }, [declaration]);
  useEffect(() => { setDays(current === null ? "" : String(current)); }, [current]);
  const saveDays = (next: number | null): void => {
    void retention.run(() => api("/privacy/personal-data-retention", { method: "PUT", body: { days: next } })).then(ok => {
      if (ok) { setConfirming(null); onChanged(); }
    });
  };
  return <>
    <Panel title={t.legalTitle} description={t.legalLead}>
      <form className="grid max-w-xl gap-4" onSubmit={event => {
        event.preventDefault();
        void legal.run(() => api("/privacy/legal-basis", { method: "PUT", body: { declaration: text } })).then(ok => { if (ok) onChanged(); });
      }}>
        <Field label={t.legalField} hint={t.legalHint}>
          <TextArea maxLength={500} value={text} onChange={event => setText(event.target.value)} />
        </Field>
        <Button type="submit" busy={legal.busy}>{t.legalSave}</Button>
        <ActionStatus action={legal} />
      </form>
    </Panel>
    <Panel title={t.personalTitle} description={t.personalLead}>
      <form className="grid max-w-xl gap-4" onSubmit={event => {
        event.preventDefault();
        const next = days.trim() === "" ? null : Number(days);
        if (next !== null && (current === null || next < current)) setConfirming(next);
        else saveDays(next);
      }}>
        <p>{current === null ? t.personalDisabled : fill(t.personalCurrent, { days: current })}</p>
        <Field label={t.retentionDays} hint={t.personalHint}>
          <TextInput type="number" min={30} max={3650} step={1} value={days} onChange={event => { setDays(event.target.value); setConfirming(null); }} />
        </Field>
        {confirming === null ? <Button type="submit" busy={retention.busy}>{t.save}</Button> : <Notice tone="fail">
          <p>{fill(t.personalConfirm, { days: confirming })}</p>
          <p>{t.personalConfirmBody}</p>
          <Button variant="danger" busy={retention.busy} onClick={() => saveDays(confirming)}>{fill(t.personalConfirmYes, { days: confirming })}</Button>
          <Button variant="ghost" onClick={() => setConfirming(null)}>{t.personalCancel}</Button>
        </Notice>}
        <ActionStatus action={retention} />
      </form>
    </Panel>
  </>;
}
