"use client";

import { useState } from "react";
import type { AgentsDictionary } from "../../../i18n/pt-BR/agents";
import { fill } from "../../../i18n/locales";
import { Button, Field, Panel, TextArea } from "../../../ui/kit";
import { buildInstructions, canAdvance, EMPTY_ANSWERS, PURPOSES, TONES, type InstructionAnswers } from "./instruction-builder";

export function InstructionWizard({ t, onComplete, onScratch }: {
  t: AgentsDictionary["wizard"];
  onComplete(instructions: string): void;
  onScratch(): void;
}) {
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<InstructionAnswers>(EMPTY_ANSWERS);
  const set = <K extends keyof InstructionAnswers>(key: K, value: InstructionAnswers[K]): void =>
    setAnswers((current) => ({ ...current, [key]: value }));
  const textQuestion = (key: "company" | "autonomy" | "handoff" | "never", hint: string) => (
    <Field label={t[key]} hint={hint}>
      <TextArea value={answers[key]} onChange={(event) => set(key, event.target.value)} rows={4} maxLength={2000} required />
    </Field>
  );

  return (
    <Panel title={t.title} description={t.lead}>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (!canAdvance(answers, step)) return;
        if (step === 5) onComplete(buildInstructions(answers, t));
        else setStep(step + 1);
      }} className="grid gap-5">
        <p role="status" aria-live="polite" className="text-muted">{fill(t.progress, { n: step + 1 })}</p>
        <div key={step}>
          {step === 0 ? textQuestion("company", t.companyHint) : null}
          {step === 1 ? (
            <fieldset className="grid gap-3">
              <legend className="mb-3 font-bold">{t.purposes}</legend>
              {PURPOSES.map((purpose) => (
                <label key={purpose} className="flex items-center gap-3">
                  <input type="checkbox" checked={answers.purposes.includes(purpose)} onChange={(event) => set("purposes", event.target.checked ? [...answers.purposes, purpose] : answers.purposes.filter((item) => item !== purpose))} />
                  {purpose === "other" ? t.other : t.purposeOptions[purpose]}
                </label>
              ))}
              {answers.purposes.includes("other") ? <Field label={t.otherHint}><TextArea value={answers.other} onChange={(event) => set("other", event.target.value)} required maxLength={2000} /></Field> : null}
            </fieldset>
          ) : null}
          {step === 2 ? textQuestion("autonomy", t.autonomyHint) : null}
          {step === 3 ? textQuestion("handoff", t.handoffHint) : null}
          {step === 4 ? textQuestion("never", t.neverHint) : null}
          {step === 5 ? (
            <fieldset className="grid gap-3">
              <legend className="mb-3 font-bold">{t.tone}</legend>
              {TONES.map((tone) => (
                <label key={tone} className="flex items-center gap-3">
                  <input type="radio" name="tone" checked={answers.tone === tone} onChange={() => set("tone", tone)} />
                  {t.toneOptions[tone]}
                </label>
              ))}
            </fieldset>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-3">
          <Button disabled={step === 0} onClick={() => setStep(step - 1)}>{t.back}</Button>
          <Button type="submit" variant="primary" disabled={!canAdvance(answers, step)}>{step === 5 ? t.finish : t.next}</Button>
          <Button variant="ghost" onClick={onScratch}>{t.scratch}</Button>
        </div>
      </form>
    </Panel>
  );
}
