import { createHash } from "node:crypto";
import type { Clock } from "@ozavo/core";

/**
 * Rodízio das chaves da Cartesia: a principal (a da chave do motor, cifrada no banco) e até duas
 * reservas do processo de voz (`CARTESIA_API_KEY_BKP1`, `CARTESIA_API_KEY_BKP2`). A troca só acontece
 * quando a Cartesia diz que acabou o crédito ou a cota da conta; rede, 5xx, voz inválida e limite de
 * concorrência seguem o caminho de sempre, sem trocar.
 *
 * O erro de crédito, na documentação oficial (https://docs.cartesia.ai/use-the-api/api-errors.md,
 * consultada em 2026-12-04, para `Cartesia-Version` 2026-03-01 em diante; este motor usa 2026-08-14):
 * envelope `{ type: "error", status_code, error_code, title, message, request_id, context_id? }`, e
 * `error_code: "quota_exceeded"` = "The account has exceeded quota (for example credits or agents
 * usage)". A página não diz o `status_code` desse caso; 402 (pagamento) também conta, e o texto
 * "insufficient credits" / "out of credits" / "quota" também, para o caso de o provedor mandar o
 * envelope antigo. `concurrency_limited` (429) NÃO é falta de crédito.
 *
 * A chave ativa vale para o processo todo (e para as próximas ligações), uma por chave principal:
 * duas empresas com chaves diferentes não trocam uma pela outra. A volta para a principal acontece
 * no reinício do processo ou, sozinha, depois de `retryPrimaryAfterMs` (1 h) na reserva.
 *
 * Nenhuma chave, nem pedaço dela, sai daqui em log, evento ou mensagem: só a posição.
 */

/** Posição da chave na ordem: 0 é a principal. */
export type CartesiaKeyPosition = 0 | 1 | 2;

export const CARTESIA_KEY_LABELS: Record<CartesiaKeyPosition, string> = { 0: "principal", 1: "backup 1", 2: "backup 2" };

/** Uma hora na reserva e a próxima ligação tenta a principal de novo (o crédito pode ter sido recarregado). */
export const CARTESIA_RETRY_PRIMARY_MS = 60 * 60 * 1000;

export interface CartesiaKeyRotation {
  from: CartesiaKeyPosition;
  /** `undefined`: não há próxima; todas as chaves estão sem crédito. */
  to: CartesiaKeyPosition | undefined;
  fromLabel: string;
  toLabel: string | undefined;
  reason: "quota_exceeded" | "retry_primary";
  at: Date;
}

export interface CartesiaKeyChoice {
  key: string;
  position: CartesiaKeyPosition;
}

export interface CartesiaKeyRing {
  /** A chave a usar agora para esta principal. */
  current(primary: string): CartesiaKeyChoice;
  /**
   * A chave da posição `position` ficou sem crédito: passa para a seguinte e a devolve, ou
   * `undefined` se não há outra. Se outra ligação já passou adiante, devolve a atual sem trocar de novo.
   */
  exhausted(primary: string, position: CartesiaKeyPosition): CartesiaKeyChoice | undefined;
}

export interface CartesiaKeyRingOptions {
  /** As reservas, em ordem. Vazias e repetidas são ignoradas. */
  reserves?: readonly (string | undefined)[];
  clock: Pick<Clock, "now">;
  retryPrimaryAfterMs?: number;
  /** Cada troca (e o esgotamento de todas). Nunca recebe a chave. */
  onRotation?(rotation: CartesiaKeyRotation): void;
}

const fingerprint = (key: string): string => createHash("sha256").update(key).digest("hex");

export function createCartesiaKeyRing(options: CartesiaKeyRingOptions): CartesiaKeyRing {
  const reserves = (options.reserves ?? []).map((key) => key?.trim() ?? "").filter((key) => key !== "");
  const retryAfter = options.retryPrimaryAfterMs ?? CARTESIA_RETRY_PRIMARY_MS;
  // Por principal (pela impressão digital, nunca a chave em claro): posição ativa e desde quando.
  const state = new Map<string, { position: CartesiaKeyPosition; since: number; exhausted: boolean }>();

  const ordered = (primary: string): string[] => {
    const keys = [primary];
    for (const key of reserves) if (!keys.includes(key) && keys.length < 3) keys.push(key);
    return keys;
  };
  const choice = (primary: string, position: CartesiaKeyPosition): CartesiaKeyChoice => ({ key: ordered(primary)[position] ?? primary, position });
  const notify = (from: CartesiaKeyPosition, to: CartesiaKeyPosition | undefined, reason: CartesiaKeyRotation["reason"]): void => {
    options.onRotation?.({ from, to, fromLabel: CARTESIA_KEY_LABELS[from], toLabel: to === undefined ? undefined : CARTESIA_KEY_LABELS[to], reason, at: options.clock.now() });
  };

  return {
    current(primary) {
      const id = fingerprint(primary);
      const active = state.get(id);
      if (!active) return choice(primary, 0);
      if (options.clock.now().getTime() - active.since >= retryAfter) {
        state.delete(id);
        notify(active.position, 0, "retry_primary");
        return choice(primary, 0);
      }
      return choice(primary, active.position);
    },
    exhausted(primary, position) {
      const id = fingerprint(primary);
      const active = state.get(id) ?? { position: 0 as CartesiaKeyPosition, since: options.clock.now().getTime(), exhausted: false };
      // Outra ligação já trocou: segue com a atual, sem anunciar outra troca.
      if (active.position !== position) return active.exhausted ? undefined : choice(primary, active.position);
      const keys = ordered(primary);
      const next = position + 1;
      if (next >= keys.length) {
        if (!active.exhausted) notify(position, undefined, "quota_exceeded");
        state.set(id, { ...active, exhausted: true });
        return undefined;
      }
      const to = next as CartesiaKeyPosition;
      state.set(id, { position: to, since: options.clock.now().getTime(), exhausted: false });
      notify(position, to, "quota_exceeded");
      return choice(primary, to);
    },
  };
}

/** O erro da Cartesia diz que acabou o crédito ou a cota da conta (e só isso: concorrência não conta). */
export function isCartesiaQuotaError(error: { status_code?: number; error_code?: string | null; title?: string; message?: string }): boolean {
  if (error.error_code === "quota_exceeded") return true;
  if (error.error_code === "concurrency_limited") return false;
  if (error.status_code === 402) return true;
  const text = `${error.title ?? ""} ${error.message ?? ""}`;
  return /insufficient[^.]{0,20}credit|out of credits|no credits|credit limit|quota/i.test(text) && !/concurren/i.test(text);
}

/** Erro da síntese por falta de crédito ou cota. A mensagem nunca repete o texto do provedor. */
export class CartesiaQuotaError extends Error {
  constructor() {
    super("Cartesia: a conta da chave em uso ficou sem crédito");
  }
}

let processRing: CartesiaKeyRing | undefined;

/**
 * As reservas do processo de voz. Chamado uma vez na partida (`apps/voice/src/main.ts`); sem a
 * chamada, ou com as reservas vazias, a principal é a única chave, como antes do rodízio.
 */
export function configureCartesiaKeyRing(options: CartesiaKeyRingOptions): CartesiaKeyRing {
  processRing = createCartesiaKeyRing(options);
  return processRing;
}

export function processCartesiaKeyRing(clock: Pick<Clock, "now">): CartesiaKeyRing {
  return (processRing ??= createCartesiaKeyRing({ clock }));
}
