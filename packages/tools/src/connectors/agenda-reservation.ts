import type { OrgQuery } from "@ozavo/core";
import type { AgendaClient } from "./agenda";

/** Trava por agenda, inclusive entre processos/empresas que compartilham o mesmo calendário. */
export function serializeAgendaWrites(client: AgendaClient, calendarId: string, q: OrgQuery): AgendaClient {
  const locked = <T>(operation: () => Promise<T>): Promise<T> => {
    const run = async (tx: OrgQuery): Promise<T> => {
      await tx.exec("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`google-calendar:${calendarId}`]);
      return operation();
    };
    return q.transaction ? q.transaction(run) : run(q);
  };
  return {
    ...client,
    book: (input) => locked(() => client.book(input)),
    reschedule: (input) => locked(() => client.reschedule(input)),
    ...(client.cancel && { cancel: (input) => locked(() => client.cancel!(input)) }),
  };
}
