import { ProviderConnectError } from "../provider-socket";
import {
  CARTESIA_KEY_LABELS,
  CartesiaQuotaError,
  type CartesiaKeyChoice,
  type CartesiaKeyPosition,
  type CartesiaKeyRing,
  type CartesiaKeyRotation,
} from "./cartesia-keys";
import { openCartesiaTts, type CartesiaTts, type CartesiaTtsOptions, type TtsHandlers } from "./cartesia-tts";

export interface CartesiaFailoverOptions extends Omit<CartesiaTtsOptions, "apiKey"> {
  /** A chave da Cartesia da chave do motor (a principal). */
  primaryKey: string;
  /** Em que chave o processo está para esta principal, e para onde ir quando acaba o crédito. */
  ring: CartesiaKeyRing;
  /** Cada troca feita nesta ligação, e o esgotamento de todas. Nunca recebe a chave. */
  onRotation?(rotation: CartesiaKeyRotation): void;
  /** Abre uma conexão de síntese (testes trocam; padrão: `openCartesiaTts`). */
  open?: typeof openCartesiaTts;
}

interface Active {
  tts: CartesiaTts;
  position: CartesiaKeyPosition;
}

/**
 * A síntese da Cartesia com rodízio de chaves. Para a sessão é a mesma `CartesiaTts`: quando a
 * conta da chave em uso fica sem crédito (`CartesiaQuotaError`, ou 402 no handshake), fecha essa
 * conexão, abre outra com a chave seguinte do anel e manda de novo o texto dos contextos que ainda
 * não terminaram. A ligação não cai.
 *
 * Uma entrega audível por contexto: o áudio vira som no momento em que sai em `audio`. Contexto que
 * já entregou PCM não é sintetizado de novo (a pessoa ouviria o início duas vezes): a fala fica
 * cortada onde parou, o resto do texto dele é descartado e o `done` sai quando chega o trecho final.
 * A próxima fala já usa a reserva. A exceção é o contexto cujo áudio ainda não tocou (a frase de
 * ponte guardada em cache): se `handlers.restart` aceitar, o PCM parcial é descartado e ele sai
 * inteiro pela chave nova.
 *
 * O aviso da troca (`onRotation`) só sai depois de a conexão nova abrir.
 *
 * Qualquer outro erro passa adiante como antes, sem trocar. Sem chave seguinte, o erro de crédito
 * passa adiante e a sessão falha como falhava antes do rodízio.
 */
export async function openCartesiaFailoverTts(options: CartesiaFailoverOptions, handlers: TtsHandlers): Promise<CartesiaTts> {
  const { primaryKey, ring, onRotation, open: openOne = openCartesiaTts, ...base } = options;
  // Texto já pedido de cada contexto que ainda não terminou: é o que vai de novo pela chave nova.
  const pending = new Map<string, Array<{ text: string; final: boolean }>>();
  const cancelled = new Set<string>();
  // Contextos que já entregaram PCM nesta conexão, e os que ficaram cortados por uma troca.
  const delivered = new Set<string>();
  const truncated = new Set<string>();
  // Cada conexão tem a sua geração; o que chega de uma conexão já trocada é descartado.
  let generation = 0;
  let active: Active | undefined;
  let switching: Promise<void> | undefined;
  let closed = false;
  let carried = 0;

  const report = (from: CartesiaKeyPosition, to: CartesiaKeyPosition | undefined): void => {
    onRotation?.({
      from,
      to,
      fromLabel: CARTESIA_KEY_LABELS[from],
      toLabel: to === undefined ? undefined : CARTESIA_KEY_LABELS[to],
      reason: "quota_exceeded",
      at: base.clock.now(),
    });
  };

  const handlersFor = (gen: number): TtsHandlers => ({
    audio: (contextId, pcm) => {
      if (gen !== generation || truncated.has(contextId)) return;
      delivered.add(contextId);
      handlers.audio(contextId, pcm);
    },
    done: (contextId) => {
      if (gen !== generation || truncated.has(contextId)) return;
      pending.delete(contextId);
      delivered.delete(contextId);
      handlers.done(contextId);
    },
    firstAudio: (contextId, ms) => {
      if (gen === generation) handlers.firstAudio(contextId, ms);
    },
    error: (error) => {
      if (gen !== generation) return;
      if (error instanceof CartesiaQuotaError) rotate(error);
      else handlers.error(error);
    },
    failed: (error) => {
      if (gen === generation) handlers.failed(error);
    },
  });

  /**
   * Abre com a chave escolhida; 402 no handshake também é falta de crédito e passa para a seguinte.
   * As trocas (`hops`, mais as feitas aqui) só são anunciadas quando uma conexão abre, ou quando
   * acabam as chaves; se o handshake falhar por outro motivo, nenhuma troca é anunciada.
   */
  const connect = async (first: CartesiaKeyChoice, hops: Array<[CartesiaKeyPosition, CartesiaKeyPosition]> = []): Promise<Active> => {
    let choice = first;
    for (;;) {
      const gen = ++generation;
      try {
        const opened = { tts: await openOne({ ...base, apiKey: choice.key }, handlersFor(gen)), position: choice.position };
        for (const [from, to] of hops) report(from, to);
        return opened;
      } catch (error) {
        if (!(error instanceof ProviderConnectError && error.httpStatus === 402)) throw error;
        const next = ring.exhausted(primaryKey, choice.position);
        if (!next) {
          for (const [from, to] of hops) report(from, to);
          report(choice.position, undefined);
          throw new CartesiaQuotaError();
        }
        hops.push([choice.position, next.position]);
        choice = next;
      }
    }
  };

  /** Fecha sem som o contexto cortado: o `done` sai quando o trecho final dele já foi pedido. */
  const finishTruncated = (contextId: string): void => {
    pending.delete(contextId);
    truncated.delete(contextId);
    handlers.done(contextId);
  };

  const rotate = (error: CartesiaQuotaError): void => {
    const old = active;
    if (!old || closed) return;
    active = undefined;
    // A partir daqui nada da conexão velha chega à sessão (nem a queda que costuma vir junto com o erro).
    generation++;
    carried += old.tts.drainCharacters();
    void old.tts.close();
    // O que já tocou não se repete; o que só foi guardado (ponte) recomeça se a sessão aceitar.
    for (const contextId of delivered) {
      if (!pending.has(contextId) || handlers.restart?.(contextId) === true) continue;
      if (pending.get(contextId)?.some((piece) => piece.final)) finishTruncated(contextId);
      else truncated.add(contextId);
    }
    delivered.clear();
    const next = ring.exhausted(primaryKey, old.position);
    if (!next) {
      report(old.position, undefined);
      handlers.error(error);
      return;
    }
    switching = (async () => {
      try {
        const opened = await connect(next, [[old.position, next.position]]);
        if (closed) {
          await opened.tts.close();
          return;
        }
        active = opened;
        for (const [contextId, pieces] of pending) {
          if (truncated.has(contextId)) continue;
          for (const piece of pieces) opened.tts.speak(contextId, piece.text, piece.final);
        }
      } catch (failure) {
        if (!closed) handlers.error(failure instanceof Error ? failure : new Error(String(failure)));
      } finally {
        switching = undefined;
      }
    })();
  };

  active = await connect(ring.current(primaryKey));

  return {
    speak(contextId, text, final) {
      if (cancelled.has(contextId)) return;
      if (truncated.has(contextId)) {
        if (final) finishTruncated(contextId);
        return;
      }
      const pieces = pending.get(contextId) ?? [];
      pieces.push({ text, final });
      pending.set(contextId, pieces);
      // Durante a troca o texto só fica guardado: a conexão nova manda tudo ao abrir.
      if (!switching) active?.tts.speak(contextId, text, final);
    },
    cancel(contextId) {
      if (cancelled.has(contextId)) return;
      cancelled.add(contextId);
      pending.delete(contextId);
      delivered.delete(contextId);
      if (truncated.delete(contextId)) return;
      if (!switching) active?.tts.cancel(contextId);
    },
    drainCharacters() {
      const value = carried + (active?.tts.drainCharacters() ?? 0);
      carried = 0;
      return value;
    },
    async close() {
      closed = true;
      await switching;
      await active?.tts.close();
    },
  };
}
