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
 * não terminaram (a fala em curso sai inteira, do começo, pela chave nova). A ligação não cai.
 *
 * Qualquer outro erro passa adiante como antes, sem trocar. Sem chave seguinte, o erro de crédito
 * passa adiante e a sessão falha como falhava antes do rodízio.
 */
export async function openCartesiaFailoverTts(options: CartesiaFailoverOptions, handlers: TtsHandlers): Promise<CartesiaTts> {
  const { primaryKey, ring, onRotation, open: openOne = openCartesiaTts, ...base } = options;
  // Texto já pedido de cada contexto que ainda não terminou: é o que vai de novo pela chave nova.
  const pending = new Map<string, Array<{ text: string; final: boolean }>>();
  const cancelled = new Set<string>();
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
      if (gen === generation) handlers.audio(contextId, pcm);
    },
    done: (contextId) => {
      if (gen !== generation) return;
      pending.delete(contextId);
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

  /** Abre com a chave escolhida; 402 no handshake também é falta de crédito e passa para a seguinte. */
  const connect = async (first: CartesiaKeyChoice): Promise<Active> => {
    let choice = first;
    for (;;) {
      const gen = ++generation;
      try {
        return { tts: await openOne({ ...base, apiKey: choice.key }, handlersFor(gen)), position: choice.position };
      } catch (error) {
        if (!(error instanceof ProviderConnectError && error.httpStatus === 402)) throw error;
        const next = ring.exhausted(primaryKey, choice.position);
        report(choice.position, next?.position);
        if (!next) throw new CartesiaQuotaError();
        choice = next;
      }
    }
  };

  const rotate = (error: CartesiaQuotaError): void => {
    const old = active;
    if (!old || closed) return;
    active = undefined;
    // A partir daqui nada da conexão velha chega à sessão (nem a queda que costuma vir junto com o erro).
    generation++;
    carried += old.tts.drainCharacters();
    void old.tts.close();
    const next = ring.exhausted(primaryKey, old.position);
    report(old.position, next?.position);
    if (!next) {
      handlers.error(error);
      return;
    }
    switching = (async () => {
      try {
        const opened = await connect(next);
        if (closed) {
          await opened.tts.close();
          return;
        }
        active = opened;
        for (const [contextId, pieces] of pending) for (const piece of pieces) opened.tts.speak(contextId, piece.text, piece.final);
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
