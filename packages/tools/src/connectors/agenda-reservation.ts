import type { OrgQuery } from "@ozavo/core";
import type { AgendaClient } from "./agenda";

/**
 * Trava por agenda, inclusive entre processos/empresas que compartilham o mesmo calendário. A trava
 * (`pg_advisory_xact_lock`) só vale dentro de uma transação que dure a leitura e a escrita: um `q` sem
 * `transaction` a soltaria antes do POST, então a escrita recusa em vez de seguir sem trava.
 */
export function serializeAgendaWrites(client: AgendaClient, calendarId: string, q: OrgQuery): AgendaClient {
  const locked = <T>(operation: () => Promise<T>): Promise<T> => {
    const run = async (tx: OrgQuery): Promise<T> => {
      await tx.exec("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`google-calendar:${calendarId}`]);
      return operation();
    };
    if (!q.transaction) return Promise.reject(new Error("Agenda write refused: the query adapter has no transaction to hold the calendar lock"));
    return q.transaction(run);
  };
  return {
    ...client,
    book: (input) => locked(() => client.book(input)),
    reschedule: (input) => locked(() => client.reschedule(input)),
    ...(client.cancel && { cancel: (input) => locked(() => client.cancel!(input)) }),
  };
}
