"use client";

import { use, useEffect, useState, type FormEvent } from "react";
import en from "../../../i18n/en/leads";
import es from "../../../i18n/es/leads";
import { fill } from "../../../i18n/locales";
import ptBR from "../../../i18n/pt-BR/leads";
import { useDict } from "../../../i18n/provider";
import { ApiFailure, api } from "../../../ui/api";
import { BrandSignature } from "../../../ui/brand";
import { useErrorText } from "../../../ui/errors";
import { Button, Field, Notice, Select, Skeleton, TextInput } from "../../../ui/kit";
import { LocaleSelect } from "../../../ui/shell";

interface Form { schoolName: string; units: string[]; grades: string[]; interests: string[]; noticeVersion: string; noticeText: string }
const UTM = ["source", "medium", "campaign", "term", "content"] as const;

/** Pública (RF-02): o formulário da escola. Sem login; só adulto; autorização com a versão do aviso. */
export default function LeadFormPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  const t = useDict(ptBR, en, es).form;
  const errorText = useErrorText();
  const [form, setForm] = useState<Form | null>(null);
  const [missing, setMissing] = useState(false);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api<Form>(`/forms/${encodeURIComponent(slug)}`).then(setForm, () => setMissing(true));
  }, [slug]);

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!form) return;
    const data = new FormData(event.currentTarget);
    const text = (name: string): string | undefined => { const v = String(data.get(name) ?? "").trim(); return v || undefined; };
    const query = new URLSearchParams(window.location.search);
    const utm = Object.fromEntries(UTM.flatMap((k) => { const v = query.get(`utm_${k}`)?.trim(); return v ? [[k, v.slice(0, 200)]] : []; }));
    setBusy(true); setError("");
    try {
      await api(`/forms/${encodeURIComponent(slug)}`, { body: {
        name: text("name"), phone: text("phone"), email: text("email"), interest: text("interest"), unit: text("unit"), grade: text("grade"),
        consent: data.get("consent") === "on", noticeVersion: form.noticeVersion, utm, website: text("website"),
      } });
      setSent(true);
    } catch (failure) {
      setError(failure instanceof ApiFailure && failure.code === "too_many_attempts" ? t.tooMany : failure instanceof ApiFailure && failure.code === "notice_outdated" ? t.outdated : errorText(failure));
    } finally {
      setBusy(false);
    }
  };

  const choice = (name: string, label: string, options: string[]) => options.length === 0 ? null : (
    <Field label={label}><Select name={name} defaultValue=""><option value="">{t.choose}</option>{options.map((o) => <option key={o} value={o}>{o}</option>)}</Select></Field>
  );

  return (
    <main className="mx-auto grid min-h-dvh max-w-[480px] content-center gap-8 px-5 py-10">
      <div className="rise grid gap-6">
        <div className="flex items-center justify-between"><span className="font-bold">{form?.schoolName}</span><LocaleSelect /></div>
        {!form && !missing ? <Skeleton lines={5} /> : null}
        {missing ? <Notice>{t.unavailable}</Notice> : null}
        {sent ? <Notice tone="ok">{t.sent}</Notice> : null}
        {form && !sent ? (
          <form onSubmit={(event) => void submit(event)} className="grid gap-4">
            <div className="grid gap-1"><h1 className="text-[1.75rem] leading-tight font-extrabold">{t.title}</h1><p className="text-muted">{t.lead}</p></div>
            <Field label={t.adult}><TextInput name="name" required maxLength={200} autoComplete="name" /></Field>
            <Field label={t.phone}><TextInput name="phone" required maxLength={40} inputMode="tel" autoComplete="tel" /></Field>
            <Field label={t.email}><TextInput name="email" type="email" maxLength={200} autoComplete="email" /></Field>
            {choice("interest", t.interest, form.interests)}
            {choice("unit", t.unit, form.units)}
            {choice("grade", t.grade, form.grades)}
            {/* Armadilha para robô: fora da tela e fora da navegação por teclado. */}
            <div aria-hidden="true" className="absolute -left-[9999px]"><label>{t.honeypot}<input name="website" tabIndex={-1} autoComplete="off" /></label></div>
            <p className="max-h-40 overflow-auto rounded-xs border border-line p-3 text-[0.87rem] whitespace-pre-line text-muted">{form.noticeText}</p>
            <label className="flex items-start gap-2"><input type="checkbox" name="consent" required /><span>{fill(t.consent, { version: form.noticeVersion })}</span></label>
            <Field label="" error={error}><Button type="submit" variant="primary" busy={busy}>{t.submit}</Button></Field>
          </form>
        ) : null}
      </div>
      <BrandSignature />
    </main>
  );
}
