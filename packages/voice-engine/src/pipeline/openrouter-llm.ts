/**
 * Modelo de texto do pipeline pelo OpenRouter: Chat Completions em streaming (SSE), com chamada de
 * função no formato da OpenAI.
 *
 * Documentação oficial consultada em 2026-11-16:
 *   - https://openrouter.ai/docs/use-cases/usage-accounting  (o uso sempre volta; campos `prompt_tokens`,
 *     `completion_tokens`, `cost` em créditos, `prompt_tokens_details.cached_tokens`; `usage.include` e
 *     `stream_options.include_usage` estão obsoletos e não têm efeito)
 *   - https://openrouter.ai/docs/api-reference/chat-completion  (`POST /api/v1/chat/completions`, `Authorization:
 *     Bearer`, `stream: true`, `tools`, `tool_choice`, deltas `choices[].delta.content` e `delta.tool_calls[]`
 *     com `index`, `id`, `function.name`, `function.arguments` em pedaços)
 *
 * O custo vem do próprio OpenRouter (`usage.cost`, crédito = dólar), então vale para qualquer modelo
 * escolhido. Se a resposta vier sem `cost`, o custo sai dos tokens pelo `FALLBACK_PRICING`, de
 * propósito acima do que os modelos rápidos cobram: superestimar fura menos o teto que subestimar.
 *
 * Medido em 2026-11-16 nesta VPS: primeiro token em 617 ms, uma resposta curta em pt-BR,
 * google/gemini-2.5-flash. Function calling foi verificado com servidor falso, não com conta
 * real. O uso final pode faltar em aborto/erro: nesse caso o custo é estimado (`estimateAbortedUsage`) pelos
 * tokens do texto enviado e pelo que o modelo chegou a gerar, ao preço de reserva, sem contar novamente o extrato recebido.
 */
import { z } from "zod";
import type { ToolSpec } from "../types";
import { acceptsCacheControl, llmProfileOf, LLM_PROFILES, type LlmProfile } from "./llm-profile";
import { repairToolOrder } from "./tool-order";

export const OPENROUTER_API_URL = "https://openrouter.ai/api/v1";
/** O modelo do perfil padrão (A). Cada agente escolhe o seu perfil (`llm-profile.ts`). */
export const OPENROUTER_MODEL = LLM_PROFILES.a.model;
/** Centavos por milhão de tokens, usados só quando o OpenRouter não declara o custo. */
export const FALLBACK_PRICING = { inputCentsPerMillion: 500, outputCentsPerMillion: 2000 } as const;

/**
 * Bytes de JSON por token, para estimar a entrada de um pedido sem extrato. Medido no t773 (dez/2026): pedidos abortados somavam
 * ~19 a 21 mil bytes de mensagens e ferramentas, e os pedidos completos da mesma conversa declaravam ~6 mil tokens, cerca de 3,2
 * bytes por token. Três arredonda para cima (mais tokens), então a estimativa segue acima do extrato real.
 */
export const BYTES_PER_TOKEN_ESTIMATE = 3;
/** Tokens de saída somados ao que chegou num pedido abortado: o que o provedor gerou e ainda não tinha entregado quando o corte chegou. */
export const ABORT_OUTPUT_MARGIN_TOKENS = 64;

export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ChatToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export interface ChatToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface LlmUsage {
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  /**
   * Observabilidade por chamada (sem conteúdo nem dado pessoal): o modelo pedido, o provedor que respondeu, por que a resposta
   * terminou (`length` é corte pelo teto de saída), os tokens de raciocínio e os que foram gravados no cache. Ausentes quando o
   * provedor não declara (ou quando a chamada foi abortada sem extrato).
   */
  model?: string;
  provider?: string;
  finishReason?: string;
  reasoningTokens?: number;
  cacheWriteTokens?: number;
  /** Centavos de dólar, já com o `cost` do provedor ou a estimativa de reserva. */
  costCents: number;
}

export type LlmEvent =
  | { type: "text"; delta: string }
  | { type: "tool_call"; call: ChatToolCall }
  | { type: "usage"; usage: LlmUsage }
  /** O provedor recusou `reasoning` ou `cache_control` (HTTP 4xx): o pedido foi repetido sem eles. Vem antes de qualquer texto. */
  | { type: "fallback"; status: number }
  /** O primeiro conteúdo (texto ou pedaço de chamada de função) chegou. Só existe com `markFirst`, para o tempo limite; não sai do `streamChatResilient`. */
  | { type: "first" }
  /** O provedor demorou para o primeiro conteúdo e o pedido foi refeito no próximo da lista (`provider` é o que foi deixado). */
  | { type: "retry"; provider: string };

export class LlmHttpError extends Error {
  constructor(readonly status: number) {
    super(`OpenRouter: o pedido falhou (HTTP ${status})`);
  }
}

const chunkSchema = z.object({
  choices: z
    .array(
      z.object({
        delta: z
          .object({
            content: z.string().nullish(),
            reasoning: z.string().nullish(),
            reasoning_content: z.string().nullish(),
            tool_calls: z
              .array(
                z.object({
                  index: z.number(),
                  id: z.string().nullish(),
                  function: z.object({ name: z.string().nullish(), arguments: z.string().nullish() }).nullish(),
                }),
              )
              .nullish(),
          })
          .nullish(),
        finish_reason: z.string().nullish(),
      }),
    )
    .optional(),
  usage: z
    .object({
      prompt_tokens: z.number(),
      completion_tokens: z.number(),
      cost: z.number().nullish(),
      prompt_tokens_details: z.object({ cached_tokens: z.number().nullish(), cache_write_tokens: z.number().nullish() }).nullish(),
      completion_tokens_details: z.object({ reasoning_tokens: z.number().nullish() }).nullish(),
    })
    .nullish(),
  provider: z.string().nullish(),
  error: z.object({ message: z.string().optional() }).optional(),
});

export interface ChatRequest {
  apiKey: string;
  messages: readonly ChatMessage[];
  tools: readonly ToolSpec[];
  model?: string;
  /** Perfil do agente (`llm-profile.ts`). Omitido: o padrão (A). */
  profile?: LlmProfile;
  /** Teto de saída desta chamada, no lugar do do perfil (o aquecimento pede poucos tokens). */
  maxTokens?: number;
  /** Ordem de provedores desta chamada, no lugar da do perfil (a nova tentativa tira o que demorou). */
  providerOrder?: readonly string[];
  /** Disjuntor de provedores (`createProviderCircuit`), compartilhado pelo processo: tira da ordem quem falhou duas vezes seguidas. */
  circuit?: ProviderCircuit;
  /** Interno do `streamChatResilient`: emite `first` quando o primeiro conteúdo chega. */
  markFirst?: boolean;
  /** Pedido sem `reasoning` nem `cache_control`: a sessão que já caiu no fallback segue assim, sem tentar de novo a cada turno. */
  plain?: boolean;
  baseUrl?: string;
  signal?: AbortSignal;
  fetch?: typeof fetch;
}

/** Marca o prompt de sistema (primeira mensagem) para cache: `cache_control` em bloco de conteúdo, como o OpenRouter documenta para o Claude. */
function withCachedSystemPrompt(messages: readonly ChatMessage[]): readonly unknown[] {
  return messages.map((message, index) =>
    index === 0 && message.role === "system" ? { ...message, content: [{ type: "text", text: message.content, cache_control: { type: "ephemeral" } }] } : message,
  );
}

/** A ordem de provedores vale quando o modelo é o do perfil (um modelo trocado à mão, nos testes, não herda o roteamento dele). */
function providerOrderOf(request: Pick<ChatRequest, "model" | "profile" | "providerOrder">): readonly string[] | undefined {
  const profile = request.profile ?? llmProfileOf(undefined);
  return request.providerOrder ?? (request.model === undefined || request.model === profile.model ? profile.providerOrder : undefined);
}

export function chatBody(request: Pick<ChatRequest, "messages" | "tools" | "model" | "profile" | "plain" | "maxTokens" | "providerOrder">): Record<string, unknown> {
  const profile = request.profile ?? llmProfileOf(undefined);
  const model = request.model ?? profile.model;
  return {
    model,
    messages: !request.plain && profile.cacheSystemPrompt && acceptsCacheControl(model) ? withCachedSystemPrompt(repairToolOrder(request.messages)) : repairToolOrder(request.messages),
    stream: true,
    // Fala ao telefone: resposta curta. O teto também limita o gasto de uma resposta descontrolada. Com o raciocínio ligado ele
    // é dividido com o texto, por isso o perfil que o mantém ligado usa 1024.
    max_tokens: request.maxTokens ?? profile.maxTokens,
    ...(!request.plain && profile.reasoning === "off" && { reasoning: { enabled: false } }),
    ...(!request.plain && profile.reasoning === "low" && { reasoning: { effort: "low" } }),
    ...(providerOrderOf(request) && { provider: { order: providerOrderOf(request), allow_fallbacks: true } }),
    ...(request.tools.length > 0 && {
      tools: request.tools.map((tool) => ({ type: "function", function: tool })),
      tool_choice: "auto",
    }),
  };
}

/** O perfil manda algo que o fallback tira (`reasoning` ou `cache_control`)? Se não, repetir não muda nada. */
function chatBodyDiffersWhenPlain(request: Pick<ChatRequest, "messages" | "tools" | "model" | "profile" | "maxTokens" | "providerOrder">): boolean {
  return JSON.stringify(chatBody(request)) !== JSON.stringify(chatBody({ ...request, plain: true }));
}

function usageOf(raw: NonNullable<z.infer<typeof chunkSchema>["usage"]>, observed: Pick<LlmUsage, "model" | "provider" | "finishReason"> = {}): LlmUsage {
  const costCents =
    typeof raw.cost === "number"
      ? raw.cost * 100
      : (raw.prompt_tokens / 1e6) * FALLBACK_PRICING.inputCentsPerMillion + (raw.completion_tokens / 1e6) * FALLBACK_PRICING.outputCentsPerMillion;
  return {
    promptTokens: raw.prompt_tokens,
    completionTokens: raw.completion_tokens,
    cachedTokens: raw.prompt_tokens_details?.cached_tokens ?? 0,
    costCents,
    ...observed,
    ...(raw.completion_tokens_details?.reasoning_tokens != null && { reasoningTokens: raw.completion_tokens_details.reasoning_tokens }),
    ...(raw.prompt_tokens_details?.cache_write_tokens != null && { cacheWriteTokens: raw.prompt_tokens_details.cache_write_tokens }),
  };
}

/**
 * O uso de um pedido que terminou sem extrato (barge-in, pedido adiantado descartado, erro no meio). Um aborto também custa, e o
 * teto da chamada precisa vê-lo; mas a conta era bytes como tokens e todo o teto de saída, cerca de três vezes a entrada real mais
 * uma resposta inteira que ninguém gerou, e isso encerrava ligação curta por teto de custo (t776).
 *
 * - Entrada: os bytes de mensagens e ferramentas divididos por `BYTES_PER_TOKEN_ESTIMATE`, arredondados para cima.
 * - Saída: o que chegou até o corte (texto, raciocínio, chamada de função), na mesma razão, mais `ABORT_OUTPUT_MARGIN_TOKENS`,
 *   nunca acima do teto de saída do pedido.
 * - Preço: o de reserva (`FALLBACK_PRICING`), acima do dos modelos em uso, e sem desconto de cache.
 */
export function estimateAbortedUsage(request: Pick<ChatRequest, "messages" | "tools" | "maxTokens" | "profile">, generatedBytes: number): { prompt_tokens: number; completion_tokens: number } {
  const sentBytes = Buffer.byteLength(JSON.stringify(request.messages)) + Buffer.byteLength(JSON.stringify(request.tools));
  const maxTokens = request.maxTokens ?? (request.profile ?? llmProfileOf(undefined)).maxTokens;
  return {
    prompt_tokens: Math.ceil(sentBytes / BYTES_PER_TOKEN_ESTIMATE),
    completion_tokens: Math.min(maxTokens, Math.ceil(generatedBytes / BYTES_PER_TOKEN_ESTIMATE) + ABORT_OUTPUT_MARGIN_TOKENS),
  };
}

/**
 * Faz o pedido e entrega o texto em pedaços, as chamadas de função já completas (no fim) e o uso.
 * Pedido abortado (barge-in) termina sem erro. HTTP fora de 2xx lança `LlmHttpError`.
 */
export async function* streamChat(request: ChatRequest): AsyncGenerator<LlmEvent> {
  const post = (plain: boolean): Promise<Response> =>
    (request.fetch ?? fetch)(`${request.baseUrl ?? OPENROUTER_API_URL}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${request.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(chatBody({ ...request, plain })),
      signal: request.signal ? AbortSignal.any([request.signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
    });
  let response = await post(request.plain === true);
  // 400/422: o provedor não aceitou o corpo, e o que o perfil acrescenta (reasoning, cache_control) é o suspeito. Repete uma vez sem
  // eles, em vez de deixar o agente pedir desculpa em todo turno. 401/402/403/429 e 5xx são outra coisa e seguem como erro.
  if ((response.status === 400 || response.status === 422) && request.plain !== true && chatBodyDiffersWhenPlain(request)) {
    await response.body?.cancel();
    yield { type: "fallback", status: response.status };
    response = await post(true);
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new LlmHttpError(response.status);
  }

  const calls = new Map<number, { id: string; name: string; arguments: string }>();
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  let buffered = "";
  let finished = false;
  let usageReceived = false;
  let firstSeen = false;
  let finishReason: string | undefined;
  let provider: string | undefined;
  // O que o modelo já entregou (texto, raciocínio, chamada de função): base da saída estimada se o pedido for cortado.
  let generatedBytes = 0;
  const model = request.model ?? (request.profile ?? llmProfileOf(undefined)).model;
  try {
    while (!finished) {
      let read: Awaited<ReturnType<typeof reader.read>>;
      try {
        read = await reader.read();
      } catch (error) {
        if (request.signal?.aborted) return;
        throw error;
      }
      if (read.done) break;
      buffered += decoder.decode(read.value, { stream: true });
      let newline = buffered.indexOf("\n");
      while (newline !== -1) {
        const line = buffered.slice(0, newline).trim();
        buffered = buffered.slice(newline + 1);
        newline = buffered.indexOf("\n");
        if (!line.startsWith("data:")) continue;
        if (request.signal?.aborted) return;
        const data = line.slice(5).trim();
        if (data === "[DONE]") {
          finished = true;
          break;
        }
        let json: unknown;
        try {
          json = JSON.parse(data);
        } catch {
          continue; // pedaço que não é JSON não é do protocolo: ignorado
        }
        const parsed = chunkSchema.safeParse(json);
        if (!parsed.success) continue;
        const chunk = parsed.data;
        if (chunk.error) throw new Error("OpenRouter: erro no meio da resposta");
        if (chunk.provider) provider = chunk.provider;
        for (const choice of chunk.choices ?? []) {
          if (choice.finish_reason) finishReason = choice.finish_reason;
          const content = choice.delta?.content;
          generatedBytes += Buffer.byteLength(content ?? "") + Buffer.byteLength(choice.delta?.reasoning ?? "") + Buffer.byteLength(choice.delta?.reasoning_content ?? "");
          if (request.markFirst && !firstSeen && (content || choice.delta?.reasoning || choice.delta?.reasoning_content || (choice.delta?.tool_calls?.length ?? 0) > 0)) {
            firstSeen = true;
            yield { type: "first" };
          }
          if (content) yield { type: "text", delta: content };
          for (const part of choice.delta?.tool_calls ?? []) {
            const call = calls.get(part.index) ?? { id: "", name: "", arguments: "" };
            if (part.id) call.id = part.id;
            if (part.function?.name) call.name += part.function.name;
            if (part.function?.arguments) call.arguments += part.function.arguments;
            generatedBytes += Buffer.byteLength(part.function?.name ?? "") + Buffer.byteLength(part.function?.arguments ?? "");
            calls.set(part.index, call);
          }
        }
        if (chunk.usage && !usageReceived) {
          usageReceived = true;
          yield { type: "usage", usage: usageOf(chunk.usage, { model, ...(provider && { provider }), ...(finishReason && { finishReason }) }) };
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
    if (!usageReceived) {
      // Um aborto também custa. Sem extrato final, entra a estimativa: o teto da chamada continua valendo mesmo quando
      // a pessoa interrompe cada resposta, sem cobrar a resposta inteira que não foi gerada.
      yield { type: "usage", usage: usageOf(estimateAbortedUsage(request, generatedBytes), { model }) };
    }
  }
  if (request.signal?.aborted) return;
  for (const [index, call] of [...calls.entries()].sort(([a], [b]) => a - b)) {
    if (!call.name) continue;
    yield { type: "tool_call", call: { id: call.id || `call_${index}`, type: "function", function: { name: call.name, arguments: call.arguments || "{}" } } };
  }
}

/**
 * Disjuntor por provedor (ADR 0023, ajuste de 25/11): quem demora no primeiro conteúdo duas vezes seguidas fica de fora da
 * ordem por um tempo e volta a ser tentado depois (a primeira tentativa depois do prazo é a prova). O estado vale para o processo
 * inteiro (todas as ligações dividem a saúde do provedor) e cada pedido continua decidindo sozinho: nada fica "colado" numa ligação.
 */
export interface ProviderCircuit {
  /** O provedor está de fora da ordem agora? */
  isOpen(provider: string): boolean;
  /** Registra o resultado de uma tentativa: `false` é demora ou falha antes do primeiro conteúdo; `true` é conteúdo no prazo. */
  report(provider: string, ok: boolean): void;
}

export const CIRCUIT_FAILURES_TO_OPEN = 2;
export const CIRCUIT_OPEN_MS = 45_000;

export function createProviderCircuit(options: { now: () => number; failuresToOpen?: number; openMs?: number }): ProviderCircuit {
  const failuresToOpen = options.failuresToOpen ?? CIRCUIT_FAILURES_TO_OPEN;
  const openMs = options.openMs ?? CIRCUIT_OPEN_MS;
  const state = new Map<string, { failures: number; openUntil: number }>();
  return {
    isOpen: (provider) => (state.get(provider)?.openUntil ?? 0) > options.now(),
    report(provider, ok) {
      if (ok) {
        state.delete(provider);
        return;
      }
      const failures = (state.get(provider)?.failures ?? 0) + 1;
      // Depois de aberto e vencido, uma única falha reabre: a tentativa seguinte ao prazo é a prova de que ele voltou.
      state.set(provider, { failures, openUntil: failures >= failuresToOpen ? options.now() + openMs : 0 });
    },
  };
}

/** Quanto tempo um pedido que perdeu a corrida segue vivo, só para o provedor terminar de ler o prompt (esquenta o cache dele). */
const LOSER_DRAIN_MS = 4000;

interface Attempt {
  index: number;
  provider: string;
  controller: AbortController;
  /** O que chegou antes de alguém ganhar a corrida (um `fallback`, por exemplo). */
  buffered: LlmEvent[];
  ended: boolean;
  failed: boolean;
  /** Já saiu da corrida (ganhou outra tentativa): os eventos dela são descartados. */
  loser: boolean;
  cancelHedge?: () => void;
  cancelDrain?: () => void;
}

type RaceMessage =
  | { kind: "event"; attempt: Attempt; event: LlmEvent }
  | { kind: "end"; attempt: Attempt }
  | { kind: "error"; attempt: Attempt; error: unknown }
  | { kind: "hedge"; attempt: Attempt }
  | { kind: "aborted" };

/**
 * `streamChat` com tempo limite no PRIMEIRO conteúdo (ADR 0023): se o provedor da vez não entrega nada em
 * `profile.firstTokenTimeoutMs`, o pedido sai TAMBÉM para o próximo da ordem do perfil (até o último, que não tem limite), e ganha o
 * primeiro que entregar conteúdo. O roteamento do OpenRouter só troca de provedor quando ele falha; um provedor lento mas vivo
 * segurava a cauda (p90) inteira.
 *
 * O pedido que fica para trás NÃO é cortado na hora (era assim, e foi o defeito da ligação de 25/11): cortar antes de o provedor
 * terminar de ler o prompt de ~13 mil tokens impede que ele o guarde no cache, o pedido seguinte chega a frio, estoura o prazo de
 * novo, e a ligação inteira rodava no reserva, ~0,8 s mais lenta por turno. Agora ele segue até o primeiro conteúdo (no máximo
 * `LOSER_DRAIN_MS`) e só então é cortado. O disjuntor (`request.circuit`) tira da ordem o provedor que falhou duas vezes seguidas
 * por 45 s, para não pagar o prazo em todo turno enquanto ele estiver fora.
 *
 * Um erro HTTP de um provedor, antes do primeiro conteúdo, passa o pedido ao próximo na hora (exceto 401/402/403, que a troca de
 * provedor não resolve). A estimativa de custo do pedido que ficou para trás fica com quem consome (`retry`): o provedor não manda
 * extrato de um pedido cortado.
 */
export async function* streamChatResilient(request: ChatRequest): AsyncGenerator<LlmEvent> {
  const profile = request.profile ?? llmProfileOf(undefined);
  const timeoutMs = profile.firstTokenTimeoutMs;
  const fullOrder = providerOrderOf(request);
  if (!timeoutMs || !fullOrder || fullOrder.length < 2) {
    yield* streamChat(request);
    return;
  }
  const model = request.model ?? profile.model;
  const keyOf = (provider: string): string => `${model}|${provider}`;
  const circuit = request.circuit;
  // Quem está de fora pelo disjuntor sai da ordem deste pedido (se todos estiverem, vale a ordem inteira).
  const open = circuit ? fullOrder.filter((provider) => circuit.isOpen(keyOf(provider))) : [];
  const order = open.length > 0 && open.length < fullOrder.length ? fullOrder.filter((provider) => !open.includes(provider)) : fullOrder;
  if (order.length < 2) {
    yield* streamChat({ ...request, providerOrder: order });
    return;
  }

  const queue: RaceMessage[] = [];
  let wake: (() => void) | undefined;
  const push = (message: RaceMessage): void => {
    queue.push(message);
    wake?.();
    wake = undefined;
  };
  const nextMessage = async (): Promise<RaceMessage> => {
    while (queue.length === 0) await new Promise<void>((resolve) => (wake = resolve));
    return queue.shift() as RaceMessage;
  };
  const onAbort = (): void => push({ kind: "aborted" });
  if (request.signal?.aborted) return;
  request.signal?.addEventListener("abort", onAbort, { once: true });

  const attempts: Attempt[] = [];
  const launch = (): Attempt => {
    const index = attempts.length;
    const attempt: Attempt = { index, provider: order[index] ?? "", controller: new AbortController(), buffered: [], ended: false, failed: false, loser: false };
    attempts.push(attempt);
    if (index < order.length - 1) {
      const timer = setTimeout(() => push({ kind: "hedge", attempt }), timeoutMs);
      attempt.cancelHedge = () => clearTimeout(timer);
    }
    void (async () => {
      try {
        for await (const event of streamChat({ ...request, signal: attempt.controller.signal, providerOrder: order.slice(index), markFirst: true })) {
          // O perdedor se corta aqui mesmo (e não pelo laço principal, que pode já ter terminado): o prompt dele já foi lido e guardado.
          if (attempt.loser && event.type === "first") {
            attempt.cancelDrain?.();
            attempt.controller.abort();
          }
          push({ kind: "event", attempt, event });
        }
        push({ kind: "end", attempt });
      } catch (error) {
        push({ kind: "error", attempt, error });
      }
    })();
    return attempt;
  };

  let winner: Attempt | undefined;
  const settle = (won: Attempt): void => {
    winner = won;
    for (const attempt of attempts) {
      attempt.cancelHedge?.();
      if (attempt === won) continue;
      attempt.loser = true;
      // Quem foi deixado para trás pela corrida falhou em ser rápido; quem ganhou é a prova de que o provedor responde.
      if (circuit && attempt.index < won.index && !attempt.failed) circuit.report(keyOf(attempt.provider), false);
      if (!attempt.ended && !attempt.failed) {
        const drain = setTimeout(() => attempt.controller.abort(), LOSER_DRAIN_MS);
        attempt.cancelDrain = () => clearTimeout(drain);
      }
    }
    circuit?.report(keyOf(won.provider), true);
  };
  let natural = false;
  const stopAll = (): void => {
    request.signal?.removeEventListener("abort", onAbort);
    for (const attempt of attempts) {
      attempt.cancelHedge?.();
      // Fim normal: quem perdeu a corrida segue até o primeiro conteúdo (esquentando o cache do provedor) e se corta sozinho.
      if (natural && attempt !== winner) continue;
      attempt.cancelDrain?.();
      attempt.controller.abort();
    }
  };

  launch();
  let lastError: unknown;
  try {
    for (;;) {
      const message = await nextMessage();
      if (message.kind === "aborted") {
        // Barge-in: corta tudo, mas o extrato estimado de quem respondia (ou da última tentativa) ainda chega ao medidor de custo, como antes.
        for (const other of attempts) other.controller.abort();
        const target = winner ?? attempts.at(-1);
        while (target && !target.ended && !target.failed) {
          const next = await nextMessage();
          if (next.kind === "event" && next.attempt === target && next.event.type === "usage") yield next.event;
          else if (next.kind === "end" && next.attempt === target) target.ended = true;
          else if (next.kind === "error" && next.attempt === target) target.failed = true;
        }
        return;
      }
      const { attempt } = message;
      if (message.kind === "hedge") {
        if (winner || attempt.failed || attempt.ended || attempts.length >= order.length) continue;
        yield { type: "retry", provider: attempt.provider };
        launch();
        continue;
      }
      if (message.kind === "event") {
        const { event } = message;
        if (attempt.loser) {
          // O perdedor só segue até o primeiro conteúdo (o prompt já foi lido e guardado no cache dele): daí em diante é gasto à toa.
          if (event.type === "first") {
            attempt.cancelDrain?.();
            attempt.controller.abort();
          }
          continue;
        }
        if (event.type === "first") {
          if (!winner) {
            settle(attempt);
            for (const buffered of attempt.buffered.splice(0)) yield buffered;
          }
          continue;
        }
        if (winner === attempt) yield event;
        else if (!winner) attempt.buffered.push(event);
        continue;
      }
      if (message.kind === "end") {
        attempt.ended = true;
        if (attempt.loser) continue;
        if (winner === attempt) {
          natural = true;
          return;
        }
        // Terminou sem nenhum conteúdo (resposta vazia): se não há mais ninguém em andamento, é a resposta.
        if (!winner && attempts.every((other) => other.ended || other.failed)) {
          for (const buffered of attempt.buffered.splice(0)) yield buffered;
          natural = true;
          return;
        }
        continue;
      }
      // erro
      attempt.failed = true;
      if (attempt.loser) continue;
      if (request.signal?.aborted) return;
      if (winner === attempt) throw message.error;
      lastError = message.error;
      if (message.error instanceof LlmHttpError && [401, 402, 403].includes(message.error.status)) throw message.error;
      // Só demora e falha do provedor abrem o disjuntor: um 400/404/422 é do pedido, não dele.
      const requestFault = message.error instanceof LlmHttpError && message.error.status >= 400 && message.error.status < 500 && ![408, 429].includes(message.error.status);
      if (!requestFault) circuit?.report(keyOf(attempt.provider), false);
      attempt.cancelHedge?.();
      // Só lança o próximo se não há outra tentativa viva (ela tem o seu próprio prazo).
      if (attempts.length < order.length && attempts.every((other) => other === attempt || other.failed || other.ended)) {
        yield { type: "retry", provider: attempt.provider };
        launch();
      } else if (attempts.every((other) => other.failed || other.ended)) throw lastError;
    }
  } finally {
    stopAll();
  }
}
