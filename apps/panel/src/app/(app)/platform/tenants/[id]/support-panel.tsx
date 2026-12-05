"use client";

import { useState, type FormEvent } from "react";
import { ApiFailure, api } from "../../../../../ui/api";
import { Button, Field, Notice, Panel, TextArea } from "../../../../../ui/kit";
import { useTenantsDict, useTenantsError } from "../shared";

/** "Entrar na empresa": motivo obrigatório; ao entrar, o painel recarrega já como a empresa, em modo suporte. */
export function SupportPanel({ tenantId }: { tenantId: string }) {
  const t = useTenantsDict();
  const errorText = useTenantsError();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const enter = (event: FormEvent): void => {
    event.preventDefault();
    setBusy(true);
    setError("");
    void api(`/platform/tenants/${tenantId}/support`, { body: { reason } }).then(
      () => window.location.assign("/settings"),
      (failure: unknown) => {
        setError(failure instanceof ApiFailure && failure.code === "platform_role" ? t.support.readOnly : errorText(failure));
        setBusy(false);
      },
    );
  };
  return (
    <Panel title={t.support.title} description={t.support.lead}>
      <form onSubmit={enter} className="grid gap-3">
        <Notice>{t.support.privacy}</Notice>
        <Field label={t.support.reasonLabel} hint={t.support.reasonHint}>
          <TextArea required minLength={10} maxLength={500} rows={2} value={reason} onChange={(event) => setReason(event.target.value)} />
        </Field>
        <div>
          <Button type="submit" variant="primary" busy={busy} disabled={reason.trim().length < 10}>
            {t.support.enter}
          </Button>
        </div>
        {error ? <Notice tone="fail">{error}</Notice> : null}
      </form>
    </Panel>
  );
}
