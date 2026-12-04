"use client";

import en from "../../../i18n/en/audit";
import es from "../../../i18n/es/audit";
import ptBR from "../../../i18n/pt-BR/audit";
import { useDict, useLocale } from "../../../i18n/provider";
import { useApi } from "../../../ui/api";
import { useErrorText } from "../../../ui/errors";
import { formatDateTime } from "../../../ui/format";
import { Notice, PageHeader, Panel, Skeleton } from "../../../ui/kit";

interface AuditEvent {
  source: "organization" | "funnel" | "call";
  kind: string;
  at: string;
  actor: string | null;
  recordId: string | null;
}

export default function AuditPage() {
  const t = useDict(ptBR, en, es);
  const locale = useLocale();
  const errorText = useErrorText();
  const events = useApi<AuditEvent[]>("/audit/events");
  return (
    <>
      <PageHeader title={t.title} lead={t.lead} />
      {events.error && !events.data ? <Notice tone="fail">{errorText(events.error)}</Notice> : null}
      {!events.data && !events.error ? <Skeleton lines={5} /> : null}
      {events.data?.length === 0 ? <p className="text-muted">{t.empty}</p> : null}
      {events.data?.length ? (
        <Panel title={t.title}>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[0.87rem]">
              <thead className="text-muted">
                <tr>
                  <th className="py-1 pr-4">{t.when}</th>
                  <th className="py-1 pr-4">{t.source}</th>
                  <th className="py-1 pr-4">{t.kind}</th>
                  <th className="py-1">{t.actor}</th>
                </tr>
              </thead>
              <tbody>
                {events.data.map((event, index) => (
                  <tr key={index} className="border-t border-line">
                    <td className="data py-1 pr-4 whitespace-nowrap">{formatDateTime(event.at, locale)}</td>
                    <td className="py-1 pr-4">{t.sources[event.source]}</td>
                    <td className="data py-1 pr-4">{event.kind}</td>
                    <td className="py-1">{event.actor ?? t.system}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      ) : null}
    </>
  );
}
