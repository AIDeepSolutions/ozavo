import type { OrgQuery } from "@ozavo/core";
import { AgendaLockBusy, type AgendaClient } from "./agenda";

/** Quanto uma escrita espera a vez dela (neste processo e na trava do banco) antes de desistir em voz alta. */
export const AGENDA_LOCK_TIMEOUT_MS = 5000;

/**
 * Quantas escritas de agenda podem segurar uma conexão do pool ao mesmo tempo neste processo. Cada uma
 * segura a conexão durante todo o HTTP do Google (até ~30 s), e o pool (10, o padrão do `pg`) é o mesmo
 * que grava `call_events`: o resto fica livre para as ligações de todas as empresas (t932 M1).
 */
export const AGENDA_MAX_CONNECTIONS = 3;

/** `lock_not_available`: o Postgres desistiu de esperar a trava (`lock_timeout`). */
const LOCK_NOT_AVAILABLE = "55P03";

function isLockTimeout(error: unknown): boolean {
  for (let current: unknown = error, depth = 0; current instanceof Error && depth < 4; current = current.cause, depth += 1) {
    if ((current as { code?: unknown }).code === LOCK_NOT_AVAILABLE) return true;
  }
  return false;
}

/**
 * A vez de cada escrita de agenda dentro do processo, sem conexão do banco: quem espera fica em memória.
 * Uma fila por chave (empresa e agenda) e um teto de escritas com conexão aberta, para todas as chaves.
 * Esperou além do prazo na fila ou no teto: `AgendaLockBusy`, e nada foi enviado à agenda.
 */
export class AgendaGate {
  readonly #maxConnections: number;
  #active = 0;
  readonly #waiting: Array<() => void> = [];
  readonly #tails = new Map<string, Promise<void>>();

  constructor(maxConnections: number = AGENDA_MAX_CONNECTIONS) {
    if (!Number.isInteger(maxConnections) || maxConnections < 1) throw new Error(`AgendaGate needs at least one connection, got ${maxConnections}`);
    this.#maxConnections = maxConnections;
  }

  /** Escritas com conexão aberta agora (para teste e diagnóstico). */
  get active(): number {
    return this.#active;
  }

  async run<T>(key: string, timeoutMs: number, operation: () => Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<"expired">(resolve => { timer = setTimeout(() => resolve("expired"), timeoutMs); });
    const previous = this.#tails.get(key) ?? Promise.resolve();
    let releaseKey = (): void => undefined;
    const mine = new Promise<void>(resolve => { releaseKey = resolve; });
    // A próxima da mesma chave só anda quando a anterior E esta terminarem (ou desistirem).
    const tail = previous.then(() => mine);
    this.#tails.set(key, tail);
    void tail.then(() => { if (this.#tails.get(key) === tail) this.#tails.delete(key); });
    let slot = false;
    try {
      if ((await Promise.race([previous.then(() => "turn" as const), expired])) === "expired") throw new AgendaLockBusy();
      slot = await this.#acquire(expired);
      if (!slot) throw new AgendaLockBusy();
      clearTimeout(timer);
      return await operation();
    } finally {
      clearTimeout(timer);
      if (slot) this.#release();
      releaseKey();
    }
  }

  #acquire(expired: Promise<"expired">): Promise<boolean> {
    if (this.#active < this.#maxConnections) {
      this.#active += 1;
      return Promise.resolve(true);
    }
    return new Promise<boolean>(resolve => {
      const grant = (): void => resolve(true);
      this.#waiting.push(grant);
      void expired.then(() => {
        const index = this.#waiting.indexOf(grant);
        // Fora da fila = já recebeu a vaga de quem saiu: fica com ela.
        if (index >= 0) {
          this.#waiting.splice(index, 1);
          resolve(false);
        }
      });
    });
  }

  #release(): void {
    const next = this.#waiting.shift();
    // A vaga passa direto para o próximo da fila; sem ninguém esperando, ela volta.
    if (next) next();
    else this.#active -= 1;
  }
}

/** O portão do processo: todas as agendas de todas as empresas dividem o mesmo teto de conexões. */
const processGate = new AgendaGate();

/**
 * Trava por empresa e agenda, inclusive entre processos. A chave leva a empresa: `primary` é o nome
 * da agenda principal de toda conta Google, e uma chave só com ele punha todas as empresas na mesma fila.
 *
 * Duas camadas:
 * - no processo, o `AgendaGate`: a escrita espera a vez em memória, sem conexão do pool, e no máximo
 *   `AGENDA_MAX_CONNECTIONS` escritas (de quaisquer empresas) seguram conexão ao mesmo tempo. Reservas lentas
 *   no Google não esvaziam o pool que grava os eventos das ligações;
 * - entre processos, `pg_advisory_xact_lock` numa transação que dura a leitura e a escrita. Um `q` sem
 *   `transaction` a soltaria antes do POST, então a escrita recusa em vez de seguir sem trava.
 *
 * Quem pegou a vez segura uma conexão enquanto fala com o Google (até ~30 s): é o que o teto limita.
 * A espera tem prazo nas duas camadas (`lockTimeoutMs`; `lock_timeout` no banco): passou, a escrita vira
 * `AgendaLockBusy` (nada foi enviado à agenda), que a ferramenta diz em voz alta.
 */
export function serializeAgendaWrites(client: AgendaClient, calendarId: string, q: OrgQuery, options: { lockTimeoutMs?: number; gate?: AgendaGate } = {}): AgendaClient {
  const lockTimeoutMs = options.lockTimeoutMs ?? AGENDA_LOCK_TIMEOUT_MS;
  const gate = options.gate ?? processGate;
  const key = `org:${q.organizationId}:${calendarId}`;
  const locked = async <T>(operation: () => Promise<T>): Promise<T> => {
    const transaction = q.transaction;
    if (!transaction) throw new Error("Agenda write refused: the query adapter has no transaction to hold the calendar lock");
    return gate.run(key, lockTimeoutMs, async () => {
      let holding = false;
      try {
        return await transaction(async (tx) => {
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
    });
  };
  return {
    ...client,
    book: (input) => locked(() => client.book(input)),
    reschedule: (input) => locked(() => client.reschedule(input)),
    ...(client.cancel && { cancel: (input) => locked(() => client.cancel!(input)) }),
  };
}
