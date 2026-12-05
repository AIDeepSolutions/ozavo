"use client";

import { use, useState } from "react";
import en from "../../../../i18n/en/leads";
import es from "../../../../i18n/es/leads";
import ptBR from "../../../../i18n/pt-BR/leads";
import { useDict } from "../../../../i18n/provider";
import { api } from "../../../../ui/api";
import { Button, Notice } from "../../../../ui/kit";
import { LocaleSelect } from "../../../../ui/shell";

/** Pública: o contato confirma o próprio telefone (double opt-in). O link só mostra o botão; confirmar é um POST. */
export default function ConfirmLeadPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const t = useDict(ptBR, en, es).confirm;
  const [state, setState] = useState<"idle" | "busy" | "done" | "invalid">("idle");

  const confirm = async (): Promise<void> => {
    setState("busy");
    try {
      await api(`/forms/confirm/${encodeURIComponent(token)}`, { body: {} });
      setState("done");
    } catch {
      setState("invalid");
    }
  };

  return (
    <main className="mx-auto grid min-h-dvh max-w-[480px] content-center gap-6 px-5 py-10">
      <div className="flex justify-end"><LocaleSelect /></div>
      <h1 className="text-[1.75rem] leading-tight font-extrabold">{t.title}</h1>
      {state === "done" ? <Notice tone="ok">{t.done}</Notice> : state === "invalid" ? <Notice>{t.invalid}</Notice> : (
        <>
          <p className="text-muted">{t.body}</p>
          <Button variant="primary" busy={state === "busy"} onClick={() => void confirm()}>{t.button}</Button>
        </>
      )}
    </main>
  );
}
