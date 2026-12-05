import type { OrgQuery } from "@ozavo/core";
import { AgendaLockBusy, type AgendaClient } from "./agenda";

/** Quanto uma escrita espera a trava da agenda antes de desistir em voz alta. */
export const AGENDA_LOCK_TIMEOUT_MS = 5000;

/** `lock_not_available`: o Postgres desistiu de esperar a trava (`lock_timeout`). */
const LOCK_NOT_AVAILABLE = "55P03";

function isLockTimeout(error: unknown): boolean {
  for (let current: unknown = error, depth = 0; current instanceof Error && depth < 4; current = current.cause, depth += 1) {
    if ((current as { code?: unknown }).code === LOCK_NOT_AVAILABLE) return true;
  }
  return false;
}

/**
 * Trava por empresa e agenda, inclusive entre processos. A chave leva a empresa: `primary` é o nome
 * da agenda principal de toda conta Google, e uma chave só com ele punha todas as empresas na mesma fila.
 *
 * A trava (`pg_advisory_xact_lock`) só vale dentro de uma transação que dure a leitura e a escrita: um `q` sem
 * `transaction` a soltaria antes do POST, então a escrita recusa em vez de seguir sem trava.
 *
 * Quem espera a trava segura uma conexão do pool enquanto a outra reserva fala com o Google (até ~30 s).
 * `lock_timeout` limita essa espera: passou do prazo, a conexão volta ao pool e a escrita vira `AgendaLockBusy`
 * (nada foi enviado à agenda), que a ferramenta diz em voz alta.
 */
export function serializeAgendaWrites(client: AgendaClient, calendarId: string, q: OrgQuery, options: { lockTimeoutMs?: number } = {}): AgendaClient {
  const lockTimeoutMs = options.lockTimeoutMs ?? AGENDA_LOCK_TIMEOUT_MS;
  const key = `org:${q.organizationId}:${calendarId}`;
  const locked = async <T>(operation: () => Promise<T>): Promise<T> => {
    if (!q.transaction) throw new Error("Agenda write refused: the query adapter has no transaction to hold the calendar lock");
    let holding = false;
    try {
      return await q.transaction(async (tx) => {
        // `set_config(..., true)` é o `SET LOCAL` com parâmetro: vale só nesta transação.
        await tx.exec("select set_config('lock_timeout', $1, true)", [`${lockTimeoutMs}ms`]);
        await tx.exec("select pg_advisory_xact_lock(hashtextextended($1, 0))", [key]);
        holding = true;
        return operation();
      });
    } catch (error) {
      // Só a espera pela trava vira "ocupada": depois de pegá-la, o erro é da agenda e segue como veio.
      if (!holding && isLockTimeout(error)) throw new AgendaLockBusy({ cause: error });
      throw error;
    }
  };
  return {
    ...client,
    book: (input) => locked(() => client.book(input)),
    reschedule: (input) => locked(() => client.reschedule(input)),
    ...(client.cancel && { cancel: (input) => locked(() => client.cancel!(input)) }),
  };
}
