import { decryptSecret, type OrgQuery } from "@ozavo/core";
import { LLM_PROFILES } from "@ozavo/voice-engine/llm-profile";
import { parsePipelineKey } from "@ozavo/voice-engine/pipeline-credentials";
import { MICROCENTS_PER_CENT, estimateCostMicrocents } from "@ozavo/voice-engine/pricing";
import type { EnginePricing } from "@ozavo/voice-engine/types";
import { z } from "zod";
import enAgents from "../i18n/en/agents";
import esAgents from "../i18n/es/agents";
import type { Locale } from "../i18n/locales";
import ptBRAgents, { type AgentsDictionary } from "../i18n/pt-BR/agents";
import {
  QUESTION_KEYS,
  questionKeyAt,
  type WizardAnswers,
  type WizardNorth,
  type WizardRefinement,
} from "../app/(app)/agents/instruction-builder";
import { engineKeySetting } from "./pieces";

export type AssistProviderKind = "openrouter" | "openai" | "gemini";

export interface ResolvedAssistProvider {
  kind: AssistProviderKind;
  apiKey: string;
  model: string;
}

export interface AssistUsage {
  inputTokens: number;
  outputTokens: number;
  costMicrocents: number;
}

export type AssistCallResult =
  | { ok: true; text: string; provider: AssistProviderKind; model: string; usage: AssistUsage }
  | { ok: false; failure: "http_error" | "timeout" | "network" | "unexpected_response"; status: number | null; provider: AssistProviderKind; model: string; usage: AssistUsage };

const ASSIST_TIMEOUT_MS = 15_000;
const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
const OPENAI_URL = "https://api.openai.com/v1/chat/completions";
const GEMINI_API_URL = "https://generativelanguage.googleapis.com/v1beta";

const OPENROUTER_MODEL = LLM_PROFILES.a.model;
const OPENAI_MODEL = "gpt-5-nano";
const GEMINI_MODEL = "gemini-3.5-flash-lite";

/** Mesma referência de fallback de `openrouter-llm.ts` quando o OpenRouter omite `usage.cost`. */
const OPENROUTER_FALLBACK_PRICING: EnginePricing = {
  centsPerMillionInputTokens: 500,
  centsPerMillionOutputTokens: 2000,
  checkedOn: "2026-11-16",
  source: "packages/voice-engine/src/pipeline/openrouter-llm.ts FALLBACK_PRICING",
};

/** Mesmo preço de tabela de `openai-realtime.ts` para `gpt-5-nano`. */
const OPENAI_PRICING: EnginePricing = {
  centsPerMillionInputTokens: 5,
  centsPerMillionCachedInputTokens: 0.5,
  centsPerMillionOutputTokens: 40,
  checkedOn: "2026-11-13",
  source: "https://developers.openai.com/api/docs/pricing",
};

/** Mesmo preço de tabela de `gemini-live.ts` para `gemini-3.5-flash-lite`. */
const GEMINI_PRICING: EnginePricing = {
  centsPerMillionInputTokens: 30,
  centsPerMillionOutputTokens: 250,
  checkedOn: "2026-11-13",
  source: "https://ai.google.dev/gemini-api/docs/pricing",
};

const ENGINE_TO_PROVIDER: ReadonlyArray<{ engineId: string; kind: AssistProviderKind }> = [
  { engineId: "deepgram-openrouter-cartesia", kind: "openrouter" },
  { engineId: "openai-realtime", kind: "openai" },
  { engineId: "gemini-live", kind: "gemini" },
];

export function agentsDictFor(locale: Locale): AgentsDictionary["wizard"] {
  if (locale === "en") return enAgents.wizard;
  if (locale === "es") return esAgents.wizard;
  return ptBRAgents.wizard;
}

/**
 * Escolhe o provedor de LLM já configurado para a organização dentro de `withOrg`.
 * Prioriza o motor padrão da empresa (se for um motor com chave de texto); senão tenta OpenRouter,
 * OpenAI e Gemini nessa ordem. Nunca usa chave de outra organização nem exige variável nova.
 */
export async function resolveAssistProvider(q: OrgQuery, secretKey: Buffer): Promise<ResolvedAssistProvider | null> {
  const keys = ["engine.default", ...ENGINE_TO_PROVIDER.map((entry) => engineKeySetting(entry.engineId))];
  const rows = await q.many<{ key: string; value: unknown }>("select key, value from settings where key = any($1)", [keys]);
  const byKey = new Map(rows.map((row) => [row.key, row.value]));
  const preferredEngine = typeof byKey.get("engine.default") === "string" ? String(byKey.get("engine.default")) : "";

  const ordered = [
    ...ENGINE_TO_PROVIDER.filter((entry) => entry.engineId === preferredEngine),
    ...ENGINE_TO_PROVIDER.filter((entry) => entry.engineId !== preferredEngine),
  ];

  for (const entry of ordered) {
    const encrypted = byKey.get(engineKeySetting(entry.engineId));
    if (typeof encrypted !== "string" || encrypted.trim() === "") continue;
    try {
      const plain = decryptSecret(encrypted, secretKey);
      if (entry.kind === "openrouter") {
        const parsed = parsePipelineKey(plain);
        if (parsed.openrouter.trim() !== "") {
          return { kind: "openrouter", apiKey: parsed.openrouter, model: OPENROUTER_MODEL };
        }
      } else if (entry.kind === "openai" && plain.trim() !== "") {
        return { kind: "openai", apiKey: plain.trim(), model: OPENAI_MODEL };
      } else if (entry.kind === "gemini" && plain.trim() !== "") {
        return { kind: "gemini", apiKey: plain.trim(), model: GEMINI_MODEL };
      }
    } catch {
      // Chave corrompida ou fora do formato esperado: tenta o próximo provedor da mesma empresa.
      continue;
    }
  }
  return null;
}

const LANGUAGE_NAME: Record<Locale, string> = {
  "pt-BR": "português do Brasil",
  en: "English",
  es: "español",
};

export interface SuggestPromptInput {
  locale: Locale;
  north: WizardNorth;
  questionIndex: number;
  answers: Partial<WizardAnswers>;
  avoid: readonly string[];
}

export interface ComposePromptInput {
  locale: Locale;
  north: WizardNorth;
  answers: WizardAnswers;
  refinement: WizardRefinement;
  currentPrompt?: string;
}

export function buildSuggestMessages(input: SuggestPromptInput): { system: string; user: string } {
  const t = agentsDictFor(input.locale);
  const key = questionKeyAt(input.questionIndex);
  const question = t.questions[key];
  const priorAnswers = QUESTION_KEYS.slice(0, input.questionIndex)
    .map((priorKey) => {
      const text = input.answers[priorKey]?.trim();
      return text ? `- ${t.questions[priorKey].title}\n  ${text}` : null;
    })
    .filter((line): line is string => line !== null);

  const system = [
    `Você ajuda empresas a criar instruções claras para um agente telefônico de IA no Ozavo.`,
    `Responda sempre em ${LANGUAGE_NAME[input.locale]}.`,
    `Gere UMA sugestão prática, específica e pronta para colar como resposta à pergunta atual.`,
    `Regras obrigatórias:`,
    `- Escreva entre 2 e 5 linhas, com detalhes concretos (exemplos realistas de nomes, horários, critérios ou frases) coerentes com o norte escolhido.`,
    `- Se a pessoa já respondeu perguntas anteriores, reutilize o nome da empresa, o ramo e o contexto real que ela informou, sem inventar outra empresa.`,
    `- Entregue SOMENTE o texto sugerido, sem saudações, sem explicações antes ou depois e sem aspas em volta de tudo.`,
    `- Tom profissional e calmo, sem pontos de exclamação.`,
  ].join("\n");

  const userParts = [
    `Norte escolhido:`,
    `- Ramo: ${t.sectors[input.north.sector]}`,
    `- Para que serve: ${t.purposes[input.north.purpose]}`,
    `- Ligação: ${t.directions[input.north.direction]}`,
    `- Jeito de falar: ${t.tones[input.north.tone]}`,
    ``,
    `Pergunta atual (${input.questionIndex + 1} de 6): ${question.title}`,
    `Orientação da pergunta: ${question.hint}`,
    `Tópicos úteis: ${question.chips.join(", ")}`,
  ];

  if (priorAnswers.length > 0) {
    userParts.push(``, `Respostas já preenchidas nas perguntas anteriores:`, ...priorAnswers);
  }
  if (input.avoid.length > 0) {
    userParts.push(
      ``,
      `A pessoa pediu outra sugestão. Gere uma alternativa claramente diferente das anteriores (outro cenário, exemplos ou formulação):`,
      ...input.avoid.map((item, idx) => `Anterior ${idx + 1}: ${item}`),
    );
  }

  return { system, user: userParts.join("\n") };
}

export function buildComposeMessages(input: ComposePromptInput): { system: string; user: string } {
  const t = agentsDictFor(input.locale);
  const headings = [
    t.sections.who,
    t.sections.goal,
    t.sections.callers,
    t.sections.flow,
    t.sections.facts,
    t.sections.handoff,
    t.sections.limits,
    t.sections.style,
  ];

  const refinementNote: Record<WizardRefinement, string> = {
    default: "Organize de forma clara, completa e direta para uso em ligação telefônica.",
    shorter: "Deixe o roteiro bem mais curto e enxuto (cerca de 35% menor), mantendo todas as 8 seções e todos os fatos e limites essenciais.",
    formal: "Reescreva em tom mais formal, polido e institucional em todas as seções, incluindo a seção de jeito de falar.",
    redo: "Refaça a redação com nova formulação mais clara e fluida, mantendo todas as 8 seções e os mesmos fatos informados.",
  };

  const system = [
    `Você escreve o roteiro final de instruções (system prompt) para um agente telefônico de voz do Ozavo.`,
    `Responda sempre em ${LANGUAGE_NAME[input.locale]}.`,
    `Use EXATAMENTE estas 8 seções em Markdown, nesta ordem:`,
    ...headings.map((heading) => `- ${heading}`),
    `Regras obrigatórias:`,
    `- Preserve fielmente todos os fatos concretos das 6 respostas (nomes, endereços, horários, preços, convênios, frases de transferência e limites). Não invente dados que a empresa não informou.`,
    `- Na seção "${t.sections.facts}", inclua a regra de que, se a pergunta não estiver ali nem na Base de conhecimento, o agente deve dizer que vai verificar com a equipe e nunca inventar.`,
    `- Entregue SOMENTE o roteiro com as 8 seções, sem blocos de código (\`\`\`) e sem comentários antes ou depois.`,
    `- ${refinementNote[input.refinement]}`,
  ].join("\n");

  const userParts = [
    `Norte:`,
    `- Ramo: ${t.sectors[input.north.sector]}`,
    `- Objetivo: ${t.purposes[input.north.purpose]}`,
    `- Ligação: ${t.directions[input.north.direction]}`,
    `- Jeito de falar: ${t.tones[input.north.tone]}`,
    ``,
    `Respostas das 6 perguntas:`,
    ...QUESTION_KEYS.map((key, idx) => `${idx + 1}. ${t.questions[key].title}\n${input.answers[key].trim()}`),
  ];

  if (input.currentPrompt && input.currentPrompt.trim() !== "" && input.refinement !== "default") {
    userParts.push(``, `Versão atual do roteiro a ajustar:`, input.currentPrompt.trim());
  }

  return { system, user: userParts.join("\n") };
}

const openAiLikeSchema = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullish(),
        message: z.object({
          content: z.string().nullish(),
        }),
      }),
    )
    .min(1),
  usage: z
    .object({
      prompt_tokens: z.number().optional(),
      completion_tokens: z.number().optional(),
      cost: z.number().nullish(),
      prompt_tokens_details: z.object({ cached_tokens: z.number().nullish() }).nullish(),
    })
    .nullish(),
});

const geminiSchema = z.object({
  candidates: z
    .array(
      z.object({
        finishReason: z.string().nullish(),
        content: z.object({
          parts: z.array(z.object({ text: z.string().optional() })),
        }),
      }),
    )
    .min(1),
  usageMetadata: z
    .object({
      promptTokenCount: z.number().optional(),
      candidatesTokenCount: z.number().optional(),
      thoughtsTokenCount: z.number().optional(),
    })
    .nullish(),
});

function cleanModelOutput(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:markdown|md|text)?\n([\s\S]*?)\n```$/i.exec(trimmed);
  return (fenced?.[1] ?? trimmed).trim();
}

/** Exige as oito seções, em ordem, cada uma com conteúdo. */
export function validComposedPrompt(text: string, locale: Locale): boolean {
  const headings = Object.values(agentsDictFor(locale).sections);
  const lines = text.trim().split("\n");
  const actual = lines.filter((line) => /^#/.test(line.trim()));
  if (actual.length !== headings.length || actual.some((line, i) => line.trim() !== headings[i])) return false;
  let remaining = text.trim();
  for (let i = 0; i < headings.length; i++) {
    const heading = headings[i]!;
    if (!remaining.startsWith(`${heading}\n`)) return false;
    remaining = remaining.slice(heading.length).trim();
    const next = headings[i + 1];
    const end = next ? remaining.indexOf(`\n${next}\n`) : remaining.length;
    if (end < 0 || !remaining.slice(0, end).trim()) return false;
    remaining = remaining.slice(end).trim();
  }
  return true;
}

export async function callAssistProvider(
  provider: ResolvedAssistProvider,
  options: {
    system: string;
    user: string;
    maxTokens: number;
    temperature: number;
    fetch: typeof fetch;
    timeoutMs?: number;
    composeLocale?: Locale;
  },
): Promise<AssistCallResult> {
  const emptyUsage: AssistUsage = { inputTokens: 0, outputTokens: 0, costMicrocents: 0 };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? ASSIST_TIMEOUT_MS);

  try {
    let response: Response;
    if (provider.kind === "gemini") {
      response = await options.fetch(`${GEMINI_API_URL}/models/${encodeURIComponent(provider.model)}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": provider.apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: options.system }] },
          contents: [{ role: "user", parts: [{ text: options.user }] }],
          generationConfig: { maxOutputTokens: options.maxTokens, temperature: options.temperature },
        }),
        signal: controller.signal,
      });
    } else {
      const url = provider.kind === "openrouter" ? OPENROUTER_URL : OPENAI_URL;
      response = await options.fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${provider.apiKey}` },
        body: JSON.stringify({
          model: provider.model,
          messages: [
            { role: "system", content: options.system },
            { role: "user", content: options.user },
          ],
          ...(provider.kind === "openai" && provider.model === "gpt-5-nano"
            // O limite inclui raciocínio: reserva curta, além do orçamento de texto.
            ? { max_completion_tokens: options.maxTokens + 1024, reasoning_effort: "minimal" }
            : { max_tokens: options.maxTokens, temperature: options.temperature }),
        }),
        signal: controller.signal,
      });
    }

    const rawText = await response.text();
    if (!response.ok) {
      return { ok: false, failure: "http_error", status: response.status, provider: provider.kind, model: provider.model, usage: emptyUsage };
    }

    let json: unknown;
    try {
      json = JSON.parse(rawText);
    } catch {
      return { ok: false, failure: "unexpected_response", status: response.status, provider: provider.kind, model: provider.model, usage: emptyUsage };
    }

    if (provider.kind === "gemini") {
      const parsed = geminiSchema.safeParse(json);
      if (!parsed.success) {
        return { ok: false, failure: "unexpected_response", status: response.status, provider: provider.kind, model: provider.model, usage: emptyUsage };
      }
      const inputTokens = parsed.data.usageMetadata?.promptTokenCount ?? 0;
      const outputTokens = (parsed.data.usageMetadata?.candidatesTokenCount ?? 0) + (parsed.data.usageMetadata?.thoughtsTokenCount ?? 0);
      const costMicrocents = estimateCostMicrocents(GEMINI_PRICING, { inputTokens, outputTokens });
      const usage: AssistUsage = { inputTokens, outputTokens, costMicrocents };
      const text = cleanModelOutput(
        parsed.data.candidates[0]?.content.parts.map((part) => part.text ?? "").join("") ?? "",
      );
      if (!text || (options.composeLocale !== undefined &&
          (parsed.data.candidates[0]?.finishReason !== "STOP" || !validComposedPrompt(text, options.composeLocale)))) return { ok: false, failure: "unexpected_response", status: response.status, provider: provider.kind, model: provider.model, usage };
      return { ok: true, text, provider: provider.kind, model: provider.model, usage };
    }

    const parsed = openAiLikeSchema.safeParse(json);
    if (!parsed.success) {
      return { ok: false, failure: "unexpected_response", status: response.status, provider: provider.kind, model: provider.model, usage: emptyUsage };
    }
    const inputTokens = parsed.data.usage?.prompt_tokens ?? 0;
    const outputTokens = parsed.data.usage?.completion_tokens ?? 0;
    const cachedTokens = parsed.data.usage?.prompt_tokens_details?.cached_tokens ?? 0;
    let costMicrocents = 0;
    if (provider.kind === "openrouter") {
      if (typeof parsed.data.usage?.cost === "number") {
        costMicrocents = Math.max(0, Math.round(parsed.data.usage.cost * 100 * MICROCENTS_PER_CENT));
      } else {
        costMicrocents = estimateCostMicrocents(OPENROUTER_FALLBACK_PRICING, { inputTokens, outputTokens });
      }
    } else {
      costMicrocents = estimateCostMicrocents(OPENAI_PRICING, { inputTokens: Math.max(0, inputTokens - cachedTokens), cachedInputTokens: cachedTokens, outputTokens });
    }
    const usage: AssistUsage = { inputTokens, outputTokens, costMicrocents };
    const text = cleanModelOutput(parsed.data.choices[0]?.message.content ?? "");
    if (!text || (options.composeLocale !== undefined &&
        (parsed.data.choices[0]?.finish_reason !== "stop" || !validComposedPrompt(text, options.composeLocale)))) return { ok: false, failure: "unexpected_response", status: response.status, provider: provider.kind, model: provider.model, usage };
    return { ok: true, text, provider: provider.kind, model: provider.model, usage };
  } catch (error) {
    const isAbort = error instanceof Error && error.name === "AbortError";
    return {
      ok: false,
      failure: isAbort ? "timeout" : "network",
      status: null,
      provider: provider.kind,
      model: provider.model,
      usage: emptyUsage,
    };
  } finally {
    clearTimeout(timer);
  }
}
