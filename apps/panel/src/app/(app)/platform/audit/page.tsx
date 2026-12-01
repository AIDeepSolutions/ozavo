"use client";

import { ClockCounterClockwise } from "@phosphor-icons/react";
import Link from "next/link";
import { useState } from "react";
import en from "../../../../i18n/en/platform-audit";
import es from "../../../../i18n/es/platform-audit";
import { fill } from "../../../../i18n/locales";
import ptBR from "../../../../i18n/pt-BR/platform-audit";
import { useDict, useLocale } from "../../../../i18n/provider";
import { useApi } from "../../../../ui/api";
import { formatDateTime } from "../../../../ui/format";
import { EmptyState, Field, PageHeader, Panel, Select, Skeleton } from "../../../../ui/kit";
import type { PlatformAuditEntry, TenantRow } from "../../../../ui/platform-tenants";
import { LoadFailure } from "../tenants/shared";

type Dict = typeof ptBR;

function actionText(t: Dict, entry: PlatformAuditEntry): string {
  if (entry.kind === "tenant_status_changed") {
    const status = String(entry.payload.status ?? "");
    return fill(t.kinds.tenant_status_changed, { status: Object.hasOwn(t.status, status) ? t.status[status as keyof Dict["status"]] : status });
  }
  return Object.hasOwn(t.kinds, entry.kind) && entry.kind !== "other" ? t.kinds[entry.kind as Exclude<keyof Dict["kinds"], "other">] : fill(t.kinds.other, { kind: entry.kind });
}

/** A trilha de ações da plataforma, com filtro por empresa. Só dono ou administrador da plataforma. */
export default function PlatformAuditPage() {
  const t = useDict(ptBR, en, es);
  const locale = useLocale();
  const [tenantId, setTenantId] = useState("");
  const tenants = useApi<TenantRow[]>("/platform/tenants");
  const state = useApi<{ events: PlatformAuditEntry[] }>(tenantId === "" ? "/platform/audit" : `/platform/audit?tenantId=${tenantId}`);
  if (state.error && !state.data) return <LoadFailure error={state.error} />;
  const events = state.data?.events;

  return (
    <>
      <PageHeader title={t.title} lead={t.lead} />
      <Panel description={t.limitNote}>
        <div className="grid gap-4">
          <div className="max-w-sm">
            <Field label={t.filter}>
              <Select value={tenantId} onChange={(event) => setTenantId(event.target.value)}>
                <option value="">{t.allTenants}</option>
                {(tenants.data ?? []).map((tenant) => (
                  <option key={tenant.organizationId} value={tenant.organizationId}>
                    {tenant.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          {!events ? <Skeleton lines={5} /> : null}
          {events && events.length === 0 ? <EmptyState icon={<ClockCounterClockwise size={32} weight="duotone" aria-hidden />} title={t.empty} /> : null}
          {events && events.length > 0 ? (
            <div className="min-w-0 overflow-x-auto">
              <table className="w-full text-left text-[0.92rem]">
                <caption className="sr-only">{t.title}</caption>
                <thead className="text-[0.8rem] font-bold text-muted">
                  <tr>
                    <th scope="col" className="py-2 pr-4">{t.when}</th>
                    <th scope="col" className="py-2 pr-4">{t.who}</th>
                    <th scope="col" className="py-2 pr-4">{t.what}</th>
                    <th scope="col" className="py-2 pr-4">{t.where}</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((entry) => (
                    <tr key={entry.id} className="border-t border-line align-top">
                      <td className="data py-2 pr-4 text-muted">{formatDateTime(entry.at, locale)}</td>
                      <td className="py-2 pr-4">{entry.actor?.name ?? t.removedUser}</td>
                      <td className="py-2 pr-4">{actionText(t, entry)}</td>
                      <td className="py-2 pr-4">
                        {entry.tenant ? (
                          <Link href={`/platform/tenants/${entry.tenant.organizationId}`} className="underline underline-offset-4">
                            {entry.tenant.name}
                          </Link>
                        ) : (
                          <span className="text-muted">{t.platformItself}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      </Panel>
    </>
  );
}
