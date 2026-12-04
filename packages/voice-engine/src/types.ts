import { isIP } from "node:net";
import { isPublicAddress } from "@ozavo/core";
import { z } from "zod";
import type { AnalysisGuess } from "./analysis";
import type { OutcomeGuess } from "./outcome";
import type { LatencyOptions } from "./pipeline/latency";
import type { LlmProfileId } from "./pipeline/llm-profile";

/** Definição de ferramenta no formato que os motores entendem (JSON Schema em `parameters`). */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface VoiceSessionConfig {
  /** Entrada é o padrão; detecção de secretária só em saídas. */
  direction?: "inbound" | "outbound";
  instructions: string;
  /** Fala de abertura. O agente fala primeiro quando presente. */
  greeting?: string;
  voiceId?: string;
  /** BCP 47, ex.: "pt-BR". */
  language: string;
  tools: ToolSpec[];
  /**
   * Nomes e termos que podem aparecer na ligação, já conferidos pela regra de `@ozavo/core`
   * (`checkVocabulary`). É dica de reconhecimento, que o provedor pode ignorar, e não garantia de
   * que o agente vá entender. Vazia ou ausente, o motor envia ao provedor o mesmo de antes. O motor
   * em pipeline (R5) reaproveita este campo no serviço de transcrição dele.
   */
  vocabulary?: readonly string[];
  /**
   * Ambiente de quem liga. `noisy` ajusta a detecção de fala do provedor para ruído de fundo (obra,
   * música, pessoas falando): o fim de turno não espera o ruído acabar, e o ruído interrompe menos.
   * `normal` ou ausente, o motor envia ao provedor o mesmo de antes. Os valores de `noisy` são ponto
   * de partida (docs/specs/2026-11-14-ambiente-barulhento.md); o efeito real não foi medido.
   */
  listeningEnvironment?: ListeningEnvironment;
  /**
   * Perfil do modelo de texto do motor em pipeline (`pipeline/llm-profile.ts`): `a` (padrão), `b` (telefonia) ou `c` (Flash). Ausente
   * ou desconhecido vale `a`. Os motores de voz direta ignoram.
   */
  llmProfile?: LlmProfileId;
  /**
   * A base de conhecimento do agente nesta ligação (`knowledge-prompt.ts`). No modo `full` os documentos já estão em
   * `instructions` e este campo só diz isso à sessão (para registrar). No modo `rag` o motor em pipeline busca os trechos a
   * cada fala de quem ligou, por `search`. Ausente: o agente não tem base pronta, e nada muda.
   */
  knowledge?: KnowledgeConfig;
  /**
   * Ajustes de latência do motor em pipeline (`pipeline/latency.ts`): aquecimento, frase de ponte, especulação e fim de turno
   * rápido. Ausente, tudo ligado. Os motores de voz direta ignoram.
   */
  latency?: Partial<LatencyOptions>;
}

/** Um trecho devolvido pela busca (o mesmo formato de `KnowledgeHit` de `@ozavo/core`). */
export interface KnowledgeSearchHit {
  chunkId: string;
  sourceId: string;
  sourceName: string;
  position: number;
  section: string | null;
  content: string;
  tokenCount: number;
  /** Similaridade de cosseno (0 a 1), quando o trecho veio da busca por similaridade. */
  vectorScore: number | null;
  lexicalRank: number | null;
  /** Pontuação da fusão das duas buscas. */
  score: number;
}

export interface KnowledgeConfig {
  mode: "full" | "rag";
  /** O agente só responde pelo que está na base (a instrução já está em `instructions`; aqui vale para o aviso por turno). */
  only: boolean;
  /** Quantos trechos entram por turno (padrão 4). */
  topK?: number;
  /** Quanto o turno pode esperar pela busca, em ms (padrão 100). */
  budgetMs?: number;
  /** A busca na base da organização. `embedding` ausente: só por palavras. Só no modo `rag`. */
  search?(query: { question: string; embedding: readonly number[] | null; k: number }): Promise<KnowledgeSearchHit[]>;
}

/** Como o agente ajusta a detecção de fala do provedor. `normal` é o de sempre. */
export type ListeningEnvironment = "normal" | "noisy";

export interface Usage {
  seconds?: number;
  /** Tokens de entrada no preço cheio (áudio, quando o motor separa; todos, quando não separa). */
  inputTokens?: number;
  outputTokens?: number;
  /** Quando o motor separa: entrada de texto (instruções, resultados de ferramenta), entrada em cache e saída de texto. */
  textInputTokens?: number;
  cachedInputTokens?: number;
  textOutputTokens?: number;
  /** Caracteres enviados à síntese de voz, no motor em pipeline (o provedor cobra por caractere). */
  characters?: number;
  /**
   * Custo que o próprio provedor declarou na resposta, em centavos de dólar (o OpenRouter devolve o
   * valor cobrado de cada pedido). Entra na conta como está, sem passar pela tabela de preço.
   */
  providerCostCents?: number;
}

/** O que um motor mede por turno, em milissegundos. */
export interface TurnLatency {
  turn: number;
  /** Prazo do endpointing usado no turno. */
  endpointDelayMs: number;
  /** Do fim da fala de quem ligou ao primeiro texto do modelo. */
  llmFirstTokenMs: number;
  /** Do primeiro texto mandado à síntese ao primeiro áudio dela (TTFB). */
  ttfbMs: number;
  /** Do fim REAL da fala de quem ligou (pausa vista no áudio) ao primeiro som do agente: a frase de ponte conta. */
  rttMs: number;
  /** Do fim real da fala ao primeiro som do TEXTO do modelo (sem a ponte): o total honesto. Igual a `rttMs` quando não houve ponte. */
  answerMs?: number;
  /** Do fim real da fala à decisão de que o turno acabou (espera do STT e do prazo de fim de turno). */
  endpointMs?: number;
  /** Do pedido ao modelo ao primeiro texto dele (só o modelo e a rede). */
  modelMs?: number;
  /** Do primeiro texto do modelo à primeira frase entregue à síntese. */
  firstSentenceMs?: number;
  /** Provedor que respondeu (o do OpenRouter), quando declarado. */
  provider?: string;
  /** A frase de ponte tocou antes da resposta. */
  bridge?: boolean;
  /** O pedido ao modelo começou antes do fim de turno: `hit` aproveitou, `miss` descartou e refez. Ausente: sem especulação. */
  speculation?: "hit" | "miss";
  /** Quantas conexões de modelo foram refeitas neste turno por demora no primeiro texto. */
  retries?: number;
  /** O que deu o turno de quem ligou por encerrado: `pause` (pausa local + final), `speech_final`, `quiet` (palavras pararam de chegar), `utterance_end` ou `manual`. */
  endBy?: "pause" | "speech_final" | "quiet" | "utterance_end" | "manual";
  /** A classe da frase que fechou o turno (`closed`, `short`, `default`, `open`, `hesitation`, `dictation`): diz qual prazo valeu. */
  endKind?: "closed" | "short" | "default" | "open" | "hesitation" | "dictation";
  /** Depois de quantos ms do fim de turno anterior chegaram palavras novas de quem ligou (só até 2 s; o texto chega ~0,3 s depois da voz). Pode ser a continuação da frase (o prazo cortou) ou a resposta normal à fala do agente: só vale como corte se o texto continua a frase anterior. */
  resumedAfterMs?: number;
}

export interface VoiceSessionEvents {
  /** Fala do agente. Sempre PCM16 mono 8 kHz, em pedaços de qualquer tamanho. */
  audio(pcm16_8k: Buffer): void;
  transcript(turn: { speaker: "user" | "agent"; text: string }): void;
  toolCall(call: { id: string; name: string; args: unknown }): void;
  /** O usuário falou por cima: quem toca o áudio deve descartar o que ainda não saiu. */
  interrupted(): void;
  /**
   * Há sinal de que quem ligou está falando: início de fala detectado pelo provedor, ou um pedaço
   * novo de transcrição. Vem muitas vezes por turno. Não diz quando a fala acabou: é o que a guarda
   * contra o silêncio precisa saber, e é o que o provedor erra com ruído.
   *
   * `words` é verdadeiro quando o sinal é texto novo da transcrição de quem ligou, e falso quando é
   * só detecção de início de fala.
   */
  callerActivity(signal: { words: boolean }): void;
  /**
   * O motor concluiu se do outro lado atendeu uma pessoa ou uma caixa postal (secretária eletrônica).
   * Emitido no máximo uma vez, nos primeiros segundos. Só o motor em pipeline detecta; quem decide o
   * que fazer (deixar recado, desligar) é quem conduz a chamada.
   */
  answeringMachine(detection: AnsweringMachineDetection): void;
  /** Incremento desde o último `usage` (não é acumulado): quem mede custo soma os eventos. */
  usage(usage: Usage): void;
  /**
   * Latência medida de um turno do agente (só os motores que medem, hoje o pipeline): quem conduz
   * a chamada grava na linha do tempo (`turn_latency`).
   */
  turnMetrics(metrics: TurnLatency): void;
  /**
   * Uma chamada ao modelo de texto terminou (só o pipeline): o que se mede sem guardar conteúdo nem dado pessoal. Quem conduz a
   * chamada grava na linha do tempo (`llm_call`).
   */
  llmCall(call: LlmCallInfo): void;
  /** Seguido de `closed` quando é fatal; sozinho, a sessão continua. */
  error(error: Error): void;
  closed(reason: string): void;
}

/** Observabilidade de uma chamada ao modelo de texto. Nunca carrega texto da conversa. */
export interface LlmCallInfo {
  model?: string;
  provider?: string;
  /** Por que a resposta terminou (`stop`, `tool_calls`, `length`: este último é corte pelo teto de saída). */
  finishReason?: string;
  reasoningTokens?: number;
  promptTokens: number;
  cachedTokens: number;
  cacheWriteTokens?: number;
  completionTokens: number;
  /**
   * O provedor recusou `reasoning` ou `cache_control` (HTTP 4xx) e o pedido foi repetido sem eles; a sessão segue sem esses
   * parâmetros até acabar. Este registro não é uma chamada medida: os tokens vêm zerados.
   */
  fallback?: boolean;
  /** O status HTTP da recusa que causou o fallback. */
  fallbackStatus?: number;
  /** O que a base de conhecimento fez neste turno (sem o texto da conversa nem dos trechos). Ausente: o agente não tem base. */
  knowledge?: KnowledgeCallInfo;
  /** Para que serviu a chamada, quando não foi uma resposta: `warmup` (aquecimento) ou `speculative` (especulativa descartada). */
  purpose?: "warmup" | "speculative" | "retry";
  /** Do pedido ao primeiro texto, em ms. */
  firstTokenMs?: number;
}

/** Por que a busca não entregou tudo: a ligação seguiu sem os trechos ou só com os da busca por palavras. */
export type KnowledgeFallback = "embedding_late" | "embedding_failed" | "search_late" | "search_failed";

/** Registro de auditoria da base num turno. Nunca carrega a fala de ninguém nem o texto dos trechos. */
export interface KnowledgeCallInfo {
  mode: "full" | "rag";
  hits: Array<{ chunkId: string; sourceId: string; sourceName: string; position: number; section: string | null; score: number; vectorScore: number | null }>;
  /** Quanto o turno esperou pela busca além do que já esperava, em ms. Zero quando o resultado especulativo já estava pronto. */
  retrievalMs: number;
  /** A busca saiu do texto parcial da transcrição (antes do fim da fala). */
  speculative: boolean;
  /** O vetor da pergunta entrou na busca (senão, só palavras). */
  usedVector: boolean;
  /** Tokens de embedding gastos neste turno (o custo está no extrato da ligação). */
  embeddingTokens: number;
  /** Fala curta demais para precisar de busca (ok, sim, tchau, número): nada foi buscado. */
  skipped?: boolean;
  fallback?: KnowledgeFallback;
}

export interface AnsweringMachineDetection {
  verdict: "human" | "machine" | "unknown";
  /** O sinal que decidiu: frase típica, saudação longa, bipe, resposta curta ou prazo sem decisão. */
  reason: "phrase" | "long_greeting" | "beep" | "short_greeting" | "timeout";
}

export interface VoiceSession {
  on<K extends keyof VoiceSessionEvents>(event: K, handler: VoiceSessionEvents[K]): void;
  /** Áudio de quem ligou. Sempre PCM16 mono 8 kHz. */
  sendAudio(pcm16_8k: Buffer): void;
  sendToolResult(id: string, result: unknown): void;
  /** Pede ao motor uma fala com este conteúdo (aviso de gravação, desculpa, espera). */
  say(text: string): void;
  /**
   * Pede ao provedor que dê por encerrada a fala de quem ligou e responda ao que ouviu. A guarda
   * contra o silêncio chama isto quando o provedor não viu o fim do turno.
   */
  closeCallerTurn(): void;
  close(): Promise<void>;
}

export interface EnginePricing {
  /** Centavos de dólar por minuto de conversa, quando o provedor cobra por tempo. */
  centsPerMinute?: number;
  /** Centavos de dólar por milhão de tokens de áudio. */
  centsPerMillionInputTokens?: number;
  centsPerMillionOutputTokens?: number;
  /** Preços menores que o provedor cobra por texto e por entrada em cache. Sem eles, vale o preço cheio. */
  centsPerMillionTextInputTokens?: number;
  centsPerMillionCachedInputTokens?: number;
  centsPerMillionTextOutputTokens?: number;
  /** Centavos de dólar por milhão de caracteres sintetizados, quando a síntese cobra por caractere. */
  centsPerMillionCharacters?: number;
  /** Data em que o preço foi conferido na página do provedor (AAAA-MM-DD). */
  checkedOn: string;
  source: string;
}

export interface ConnectOptions {
  /** Sobrepõe o modelo padrão do motor. */
  model?: string;
  /** Sobrepõe a URL do WebSocket do provedor (testes apontam para um servidor falso). */
  baseUrl?: string;
  /** Prazo para a conexão abrir e, depois, para o provedor confirmar a sessão. Padrão: 10 s cada. */
  readyTimeoutMs?: number;
  /** Agendador do prazo (`setTimeout` por padrão). Devolve como cancelar. */
  schedule?: (fn: () => void, delayMs: number) => () => void;
  /** A chave de um provedor ficou sem crédito e o motor passou à reserva seguinte (só o pipeline troca, na Cartesia). */
  onProviderKeyRotation?(rotation: ProviderKeyRotation): void;
}

/** Uma troca de chave por falta de crédito, por posição. Nunca carrega a chave nem parte dela. */
export interface ProviderKeyRotation {
  provider: "cartesia";
  /** `principal`, `backup 1` ou `backup 2`. */
  from: string;
  /** A próxima posição; `null` quando não havia outra (todas sem crédito). */
  to: string | null;
  reason: "quota_exceeded";
}

/**
 * O provedor não respondeu no prazo ao abrir a sessão. Quem ligou já foi atendido: a chamada
 * precisa sair do silêncio, então quem chama `connect` trata isto como recusa, e não espera.
 */
export class EngineTimeoutError extends Error {}

/**
 * O resultado do teste de uma chave, num vocabulário fechado: a tela e a saúde traduzem o código,
 * e nunca repassam o texto do provedor.
 */
export const KEY_CHECK_RESULTS = [
  /** A chave foi aceita e dá acesso ao modelo que o motor usa. */
  "accepted",
  /** O provedor recusou a chave (inválida, revogada ou sem permissão). */
  "rejected",
  /** A chave foi aceita, mas o modelo que o motor usa não existe para ela. */
  "model_unavailable",
  /** O provedor disse que falta crédito ou que o limite de gasto da conta foi atingido. */
  "no_credit",
  /** O provedor não atende o país, a região ou o território de onde o servidor fala com ele. */
  "region_unavailable",
  /** O provedor pediu para esperar (limite de pedidos). */
  "rate_limited",
  /** Sem resposta no prazo, sem rede, ou erro do lado do provedor (5xx). */
  "unreachable",
  /** O provedor respondeu algo que não é o que a documentação descreve. */
  "unexpected_response",
  /** O motor não usa chave. */
  "not_needed",
] as const;
export type KeyCheckResult = (typeof KEY_CHECK_RESULTS)[number];

export interface KeyCheck {
  result: KeyCheckResult;
  /** O modelo conferido (o mesmo que `connect` abre). Ausente no motor sem chave. */
  model?: string;
}

export interface KeyCheckOptions {
  /** Sobrepõe o modelo padrão do motor. */
  model?: string;
  /** Sobrepõe a URL da API HTTP do provedor (testes apontam para um servidor falso). */
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Prazo da resposta. Padrão: 10 s; 30 s no pedido completo (`analyze`). */
  timeoutMs?: number;
  /** Agendador do prazo (`setTimeout` por padrão). Devolve como cancelar. */
  schedule?: (fn: () => void, delayMs: number) => () => void;
}

/** Uma voz do provedor. `style` é o descritor que a documentação dele usa ("Warm", "Bright"). */
export interface EngineVoice {
  id: string;
  style?: string;
  /** O provedor recomenda esta voz. A tela escreve o rótulo no idioma dela. */
  recommended?: boolean;
}

/** De onde veio uma declaração do provedor, como `pricing.checkedOn`: endereço e dia conferido. */
export interface LocationSource {
  url: string;
  /** `AAAA-MM-DD`. */
  checkedOn: string;
}

/**
 * Onde o áudio é processado. País só existe com fonte: o tipo não deixa declarar um sem a outra.
 * `undeclared` é o provedor que não publica o lugar, e isso precisa aparecer na tela, porque
 * silêncio ali se confunde com garantia.
 */
export type ProcessingLocation =
  | { kind: "this-server" }
  | { kind: "undeclared" }
  | { kind: "country"; country: string; source: LocationSource };

/** O que a classificação precisa saber: o que foi dito e o que o agente fez. */
export interface ClassifyInput {
  /** Falas da ligação, uma por linha, com quem falou. */
  transcript: string;
  /** Ferramentas chamadas na ligação, pelo nome. */
  tools: readonly string[];
  /**
   * Pede o formato completo: o desfecho e a análise da ligação na mesma resposta. Só vale para motor
   * com `analyzes`. Sem ele, o pedido é exatamente o só de desfecho.
   */
  analyze?: boolean;
}

export interface ClassifyOptions {
  fetch?: typeof fetch;
  /** Prazo da resposta. Padrão: 10 s; 30 s no pedido completo (`analyze`). */
  timeoutMs?: number;
  /** Agendador do prazo (`setTimeout` por padrão). Devolve como cancelar. */
  schedule?: (fn: () => void, delayMs: number) => () => void;
  /** Sobrepõe a URL da API HTTP do provedor (testes apontam para um servidor falso). */
  baseUrl?: string;
  /**
   * Sobrepõe o modelo do pedido de classificação. Sem ele, o modelo do motor — o mesmo de antes
   * desta opção existir. Só a classificação lê: a voz em tempo real tem o modelo dela.
   */
  model?: string;
}

/** Por que a classificação não leu um desfecho: o vocabulário do teste da chave, menos o que não é falha. */
export type ClassifyFailure = Exclude<KeyCheckResult, "accepted" | "not_needed">;

/**
 * O que a classificação devolve: o palpite, ou o motivo de não haver. Nos dois casos, o consumo
 * que o provedor declarou e o custo dele pelo preço do modelo de texto, para entrar no custo da
 * chamada (um 200 fora da forma também foi cobrado).
 *
 * O custo vem em duas vistas do mesmo número: `costMicrocents`, a exata, e `costCents`, ela
 * arredondada para cima. Quem lê uma ligação custa cerca de 0,03 centavo, então quem grava o
 * extrato usa o micro-centavo e arredonda uma vez só, no total da chamada.
 */
export type ClassifyResult = { model: string; usage: Usage; costCents: number; costMicrocents: number } & (
  // `analysis` só no pedido completo, já na forma e antes da checagem contra a transcrição.
  | { ok: true; guess: OutcomeGuess; analysis?: AnalysisGuess }
  // `status` é o HTTP da resposta; `null` quando ela não veio (prazo, rede).
  | { ok: false; failure: ClassifyFailure; status: number | null }
);

/** A transcrição de um lado da gravação: o texto, ou o motivo de não haver um, e sempre o custo. */
export type TranscribeResult = { model: string; usage: Usage; costCents: number } & (
  // `text` vazio é "o provedor ouviu e não achou fala", não falha.
  | { ok: true; text: string }
  | { ok: false; failure: ClassifyFailure; status: number | null }
);

export interface TranscribeInput {
  /** Um lado da chamada, WAV PCM16 mono. */
  audio: Uint8Array;
  /** Duração do áudio, para o preço por minuto quando o provedor não declara o consumo. */
  seconds: number;
  /** O idioma do agente (`pt-BR`). */
  language: string;
}

/** Transcreve áudio já gravado, depois da chamada. */
export interface RecordingTranscriber {
  /** O modelo que transcreve: o preço abaixo é o dele. */
  model: string;
  pricing: EnginePricing;
  /** O maior WAV mono que o provedor aceita num pedido, em bytes. Acima disto o pedido nem sai. */
  maxAudioBytes: number;
  /** Nunca lança: falha volta como `ok: false`, com o consumo que o provedor cobrou. */
  transcribe(apiKey: string, input: TranscribeInput, options?: ClassifyOptions): Promise<TranscribeResult>;
}

export interface VoiceEngine {
  id: string;
  label: string;
  /** Quem processa o áudio: `google`, `openai`, ou `none` (o motor simulado roda aqui mesmo). */
  provider: string;
  processingLocation: ProcessingLocation;
  /** As vozes que a tela oferece. */
  voices?: readonly EngineVoice[];
  /**
   * O provedor aceita voz fora de `voices` (a voz clonada da Cartesia, criada na conta de quem usa).
   * Com isso, a voz padrão da empresa vale mesmo sem estar na lista.
   */
  acceptsCustomVoices?: boolean;
  /** A voz usada quando o agente não escolheu nenhuma. */
  defaultVoice?: string;
  /** Verdadeiro para motores que não precisam de chave (o simulado). */
  keyless?: boolean;
  /**
   * Partes da chave, para motor que fala com mais de um provedor (o pipeline). Com isso, a tela pede
   * um campo por parte e grava a chave como um JSON `{ [id]: valor }`; sem isso, um campo só.
   * `label` é o nome do provedor, que não se traduz.
   */
  keyParts?: readonly { id: string; label: string }[];
  /**
   * Verdadeiro para motor que detecta caixa postal sozinho e emite `answeringMachine` (o pipeline).
   * Para os outros, quem conduz a chamada roda o mesmo detector sobre o áudio e a transcrição de
   * quem atendeu (`apps/voice/src/call-session.ts`), então toda ligação de saída tem AMD.
   */
  detectsAnsweringMachine?: boolean;
  /** O motor busca trechos da base de conhecimento a cada fala (`KnowledgeConfig.search`). Sem isto, só o modo "base inteira" vale. */
  retrievesKnowledge?: boolean;
  pricing: EnginePricing;
  connect(config: VoiceSessionConfig, apiKey: string, options?: ConnectOptions): Promise<VoiceSession>;
  /**
   * Lê a conversa e diz o desfecho comercial dela, com a confiança e a fala que o sustenta.
   *
   * Opcional de propósito: motor que não classifica apenas não declara o método, e a rotina não
   * grava nada. Nunca lança: provedor fora do ar, resposta estranha ou chave sem crédito voltam como
   * `ok: false` com o motivo, que a rotina registra na linha do tempo da chamada.
   */
  classifyOutcome?(apiKey: string, input: ClassifyInput, options?: ClassifyOptions): Promise<ClassifyResult>;
  /**
   * Verdadeiro para motor cujo `classifyOutcome` aceita destino próprio na classificação: `baseUrl`
   * e `model` de `ClassifyOptions`. Só esses motores ganham, no painel, os campos de endpoint e
   * modelo; motor sem a declaração classifica no endereço oficial dele.
   */
  classifyTarget?: boolean;
  /**
   * O preço, por milhão de tokens, que este motor cobra por um modelo de classificação — quando o
   * projeto o conhece. É o que autoriza gravar um modelo **sem** endpoint: sem endpoint o pedido vai
   * ao próprio provedor do motor, que cobra, e o custo só é medido se o preço do modelo estiver
   * aqui. O painel recusa ao salvar o modelo fora daqui, e o motor, na hora do pedido, troca o
   * modelo gravado por fora pelo modelo de tabela (o medido). Modelo com endpoint não precisa disto:
   * quem cobra é o provedor do endpoint.
   */
  classifyPricing?(model: string): EnginePricing | undefined;
  /**
   * Verdadeiro para motor cujo `classifyOutcome` atende `analyze` e devolve a análise da ligação.
   * Motor sem a declaração não analisa, e a rotina registra o motivo na linha do tempo.
   */
  analyzes?: boolean;

  /**
   * Transcreve a gravação de uma chamada que ficou sem texto, um lado por vez. Opcional como
   * `classifyOutcome`: motor que não declara não transcreve, e o painel diz isso.
   */
  transcription?: RecordingTranscriber;

  /**
   * Confere a chave sem abrir sessão de voz e sem gastar: a chamada mais barata do provedor que
   * prova que a chave vale e alcança o modelo de `connect`. Nunca lança, nunca registra a chave.
   */
  checkKey(apiKey: string, options?: KeyCheckOptions): Promise<KeyCheck>;
}

// Mora aqui, e não em outcome.ts, porque o painel importa valor só por `@ozavo/voice-engine/types`:
// o índice puxa load.ts, cujo `new URL("./engines", import.meta.url)` o Turbopack não resolve.
/**
 * Classificação do desfecho ligada, por organização (chave `calls.outcome_enabled` em `settings`).
 * Ausente é desligada, de fábrica: cada ligação classificada é uma chamada paga ao provedor, com a
 * transcrição em texto, e quem atualiza não passa a gastar nem a enviar sem decidir. Só `true` liga.
 */
export const OUTCOME_SETTING = "calls.outcome_enabled";
export const outcomeEnabledOf = (stored: unknown): boolean => stored === true;

/**
 * Análise da ligação no fim ligada, por organização (chave `calls.analysis_enabled` em `settings`).
 * Ausente é desligada, de fábrica, pelo mesmo motivo do desfecho. Com ela ligada, o pedido ao
 * provedor é o completo, e o desfecho é gravado junto. Só `true` liga.
 */
export const ANALYSIS_SETTING = "calls.analysis_enabled";
export const analysisEnabledOf = (stored: unknown): boolean => stored === true;

/**
 * Transcrever a gravação de uma chamada sem texto, por organização (chave `calls.transcription_enabled`).
 * Ausente é desligada, de fábrica: o áudio gravado vai ao provedor do motor e cada transcrição é paga.
 * Só `true` liga.
 */
export const TRANSCRIPTION_SETTING = "calls.transcription_enabled";
export const transcriptionEnabledOf = (stored: unknown): boolean => stored === true;

/**
 * Transcrever sozinho, ao fim da chamada, a gravação que terminou sem fala nenhuma (chave
 * `calls.auto_transcription_enabled`). Ausente é desligada, de fábrica: cada chamada sem texto vira
 * um pedido pago ao provedor, sem ninguém pedir. Só vale com `calls.transcription_enabled` também
 * ligada, que é a licença para o áudio sair para o provedor. Só `true` liga.
 */
export const AUTO_TRANSCRIPTION_SETTING = "calls.auto_transcription_enabled";
export const autoTranscriptionEnabledOf = (stored: unknown): boolean => stored === true;

/**
 * Endpoint, modelo e chave da **classificação**, por motor, juntos numa configuração só
 * (`engine.<id>.classify_target` em `settings`).
 *
 * Existem porque a classificação é a tarefa em que o provedor compatível com OpenAI (DeepSeek,
 * Qwen, OpenRouter, Groq) resolve: uma chamada curta, saída em JSON, uma vez por ligação. Sem
 * eles, quem não tem chave OpenAI ou Google não classifica nada. A voz em tempo real continua nos
 * endpoints oficiais: provedor compatível não oferece áudio bidirecional.
 *
 * Ausentes valem o padrão do motor, que é o de hoje: OpenAI em `https://api.openai.com/v1`, com
 * `gpt-5-nano` e a chave do motor. Com endpoint, a chave é a dele (`apiKey`, cifrada), dada a esse
 * endereço: a chave do motor nunca vai a um endpoint configurado, e trocar o endpoint pede a chave
 * de novo. Só o modelo, sem endpoint, continua na OpenAI com a chave do motor — e só se o motor
 * souber o preço dele (`classifyPricing`): o painel recusa gravar outro, e o motor usa o modelo de
 * tabela quando um já gravado cai fora dela, para não cobrar sem medir.
 */
export const engineClassifyTargetSetting = (engineId: string): string => `engine.${engineId}.classify_target`;

/** O destino da classificação, quando o dono configurou um; vazio é o padrão do motor. */
export interface ClassifyTarget {
  baseUrl?: string;
  model?: string;
}

/** Como a configuração fica gravada: só os campos de texto, sem validar o conteúdo. `apiKey` vem cifrada. */
export interface StoredClassifyTarget {
  baseUrl?: string;
  model?: string;
  apiKey?: string;
}

// Campo que não é texto, ou vazio, é como se não estivesse gravado.
const storedText = z.string().min(1).optional().catch(undefined);
const storedClassifyTarget = z.object({ baseUrl: storedText, model: storedText, apiKey: storedText }).catch({});

export const storedClassifyTargetOf = (stored: unknown): StoredClassifyTarget => storedClassifyTarget.parse(stored);

const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/;

/**
 * O endereço serve como destino da classificação? Só `https`, porque a chave do provedor vai no
 * cabeçalho e um `http` a entregaria em claro; sem usuário e senha na URL; e, quando o host é um
 * IP, só IP público, pela mesma lista da guarda de rede dos conectores. Nome de host é conferido
 * de novo na hora do pedido, com o DNS resolvido, pela própria guarda.
 */
export const isClassifyBaseUrl = (value: string): boolean => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (url.protocol !== "https:" || host === "" || url.username !== "" || url.password !== "") return false;
  if (host === "localhost" || host.endsWith(".localhost")) return false;
  return isIP(host) === 0 || isPublicAddress(host);
};

/** O endereço gravado, sem a barra final (o caminho é colado depois), ou `undefined` se não serve. */
export const classifyBaseUrlOf = (stored: unknown): string | undefined => {
  if (typeof stored !== "string") return undefined;
  const value = stored.trim().replace(/\/+$/, "");
  return isClassifyBaseUrl(value) ? value : undefined;
};

/** O nome do modelo: o que o provedor publica (`deepseek-chat`, `qwen/qwen3-32b`), ou `undefined`. */
export const classifyModelOf = (stored: unknown): string | undefined => {
  if (typeof stored !== "string") return undefined;
  const value = stored.trim();
  return MODEL_NAME.test(value) ? value : undefined;
};

/** Por que a classificação não sai para o endpoint configurado. */
export type ClassifyDestinationRefusal =
  /** O endpoint gravado não é `https` público (foi gravado por fora do painel), ou a guarda de rede o recusou na hora. */
  | "endpoint_refused"
  /** Há endpoint, mas não a chave dele: a do motor não serve, porque foi dada a outro endereço. */
  | "endpoint_key_missing";

/**
 * Para onde a rotina manda a classificação, lido do que está gravado. Sem endpoint, o padrão do
 * motor (e o modelo, se válido), com a chave do motor. Com endpoint, só se ele for válido e tiver
 * a chave dele, que volta em `endpointKey`, ainda cifrada; senão, o motivo de não sair nada.
 * Modelo inválido cai no padrão do motor.
 */
export const classifyDestinationOf = (
  stored: unknown,
): { ok: true; target: ClassifyTarget; endpointKey?: string } | { ok: false; reason: ClassifyDestinationRefusal } => {
  const { baseUrl: storedBaseUrl, model: storedModel, apiKey } = storedClassifyTargetOf(stored);
  const model = classifyModelOf(storedModel);
  const withModel = model !== undefined ? { model } : {};
  if (storedBaseUrl === undefined) return { ok: true, target: withModel };
  const baseUrl = classifyBaseUrlOf(storedBaseUrl);
  if (baseUrl === undefined) return { ok: false, reason: "endpoint_refused" };
  if (apiKey === undefined) return { ok: false, reason: "endpoint_key_missing" };
  return { ok: true, target: { baseUrl, ...withModel }, endpointKey: apiKey };
};
