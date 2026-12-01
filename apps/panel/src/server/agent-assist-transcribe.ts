import { decryptSecret, type OrgQuery } from "@ozavo/core";
import { parsePipelineKey } from "@ozavo/voice-engine/pipeline-credentials";
import { MICROCENTS_PER_CENT, estimateCostMicrocents } from "@ozavo/voice-engine/pricing";
import type { EnginePricing, RecordingTranscriber } from "@ozavo/voice-engine/types";
import { z } from "zod";
import { engineKeySetting, listEngines } from "./pieces";

export type TranscribeProviderKind = "openai" | "gemini" | "deepgram";

export type ResolvedAssistTranscriber =
  | { kind: "openai" | "gemini"; engineId: string; apiKey: string; transcriber: RecordingTranscriber }
  | { kind: "deepgram"; engineId: string; apiKey: string; model: string };

export interface TranscribeUsage {
  seconds: number;
  inputTokens: number;
  outputTokens: number;
  costMicrocents: number;
}

export type AssistTranscribeResult =
  | { ok: true; text: string; provider: TranscribeProviderKind; model: string; usage: TranscribeUsage }
  | { ok: false; failure: string; status: number | null; provider: TranscribeProviderKind; model: string; usage: TranscribeUsage };

const DEEPGRAM_LISTEN_URL = "https://api.deepgram.com/v1/listen";
const DEEPGRAM_MODEL = "nova-3";
const DEEPGRAM_TIMEOUT_MS = 25_000;

/** Mesmo preço de tabela de `deepgram-openrouter-cartesia.ts` (US$ 0,0077/min = 0,77 centavos/min). */
const DEEPGRAM_PRICING: EnginePricing = {
  centsPerMinute: 0.77,
  checkedOn: "2026-11-16",
  source: "https://deepgram.com/pricing",
};

const deepgramResponseSchema = z.object({
  metadata: z.object({ duration: z.number().nonnegative().optional() }).optional(),
  results: z
    .object({
      channels: z.array(
        z.object({
          alternatives: z.array(z.object({ transcript: z.string().optional() })),
        }),
      ),
    })
    .optional(),
});

const CANDIDATE_ENGINES = ["openai-realtime", "gemini-live", "deepgram-openrouter-cartesia"] as const;

/**
 * Escolhe o transcritor disponível para a organização (dentro de `withOrg`):
 * reaproveita `engine.transcription` (OpenAI e Gemini) que o Ozavo já usa para gravações e também
 * a chave Deepgram do motor em pipeline. Prioriza `engine.default` quando compatível.
 */
export async function resolveAssistTranscriber(q: OrgQuery, secretKey: Buffer): Promise<ResolvedAssistTranscriber | null> {
  const keys = ["engine.default", ...CANDIDATE_ENGINES.map((id) => engineKeySetting(id))];
  const rows = await q.many<{ key: string; value: unknown }>("select key, value from settings where key = any($1)", [keys]);
  const byKey = new Map(rows.map((row) => [row.key, row.value]));
  const preferred = typeof byKey.get("engine.default") === "string" ? String(byKey.get("engine.default")) : "";
  const engines = await listEngines();

  const ordered = [
    ...CANDIDATE_ENGINES.filter((id) => id === preferred),
    ...CANDIDATE_ENGINES.filter((id) => id !== preferred),
  ];

  for (const engineId of ordered) {
    const encrypted = byKey.get(engineKeySetting(engineId));
    if (typeof encrypted !== "string" || encrypted.trim() === "") continue;
    try {
      const plain = decryptSecret(encrypted, secretKey);
      if (engineId === "deepgram-openrouter-cartesia") {
        const parsed = parsePipelineKey(plain);
        if (parsed.deepgram.trim() !== "") {
          return { kind: "deepgram", engineId, apiKey: parsed.deepgram, model: DEEPGRAM_MODEL };
        }
        continue;
      }
      const engine = engines.find((candidate) => candidate.id === engineId);
      if (engine?.transcription && plain.trim() !== "") {
        return {
          kind: engineId === "gemini-live" ? "gemini" : "openai",
          engineId,
          apiKey: plain.trim(),
          transcriber: engine.transcription,
        };
      }
    } catch {
      // Chave fora do formato esperado: tenta o próximo motor da organização.
      continue;
    }
  }
  return null;
}

export async function transcribeAudioWithProvider(
  resolved: ResolvedAssistTranscriber,
  input: { audio: Uint8Array; mimeType: string; seconds: number; language: string },
  options: { fetch: typeof fetch; timeoutMs?: number },
): Promise<AssistTranscribeResult> {
  if (resolved.kind !== "deepgram") {
    const result = await resolved.transcriber.transcribe(
      resolved.apiKey,
      { audio: input.audio, seconds: input.seconds, language: input.language },
      { fetch: options.fetch, ...(options.timeoutMs !== undefined && { timeoutMs: options.timeoutMs }) },
    );
    const inputTokens = (result.usage.inputTokens ?? 0) + (result.usage.textInputTokens ?? 0) + (result.usage.cachedInputTokens ?? 0);
    const outputTokens = (result.usage.outputTokens ?? 0) + (result.usage.textOutputTokens ?? 0);
    const costMicrocents = estimateCostMicrocents(resolved.transcriber.pricing, result.usage);
    const usage: TranscribeUsage = {
      seconds: input.seconds,
      inputTokens,
      outputTokens,
      costMicrocents: costMicrocents > 0 ? costMicrocents : Math.round(result.costCents * MICROCENTS_PER_CENT),
    };
    if (!result.ok) {
      return {
        ok: false,
        failure: result.failure,
        status: result.status,
        provider: resolved.kind,
        model: result.model,
        usage,
      };
    }
    return { ok: true, text: result.text.trim(), provider: resolved.kind, model: result.model, usage };
  }

  const emptyUsage: TranscribeUsage = { seconds: input.seconds, inputTokens: 0, outputTokens: 0, costMicrocents: 0 };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEEPGRAM_TIMEOUT_MS);
  try {
    const lang = encodeURIComponent(input.language);
    const copy = new Uint8Array(input.audio.byteLength);
    copy.set(input.audio);
    const response = await options.fetch(
      `${DEEPGRAM_LISTEN_URL}?model=${encodeURIComponent(resolved.model)}&language=${lang}&smart_format=true`,
      {
        method: "POST",
        headers: {
          Authorization: `Token ${resolved.apiKey}`,
          "Content-Type": input.mimeType || "audio/wav",
        },
        body: new Blob([copy], { type: input.mimeType || "audio/wav" }),
        signal: controller.signal,
      },
    );
    const raw = await response.text();
    if (!response.ok) {
      return { ok: false, failure: "http_error", status: response.status, provider: "deepgram", model: resolved.model, usage: emptyUsage };
    }
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return { ok: false, failure: "unexpected_response", status: response.status, provider: "deepgram", model: resolved.model, usage: emptyUsage };
    }
    const parsed = deepgramResponseSchema.safeParse(json);
    if (!parsed.success) {
      return { ok: false, failure: "unexpected_response", status: response.status, provider: "deepgram", model: resolved.model, usage: emptyUsage };
    }
    const billedSeconds = parsed.data.metadata?.duration ?? input.seconds;
    const costMicrocents = estimateCostMicrocents(DEEPGRAM_PRICING, { seconds: billedSeconds });
    const usage: TranscribeUsage = { seconds: billedSeconds, inputTokens: 0, outputTokens: 0, costMicrocents };
    const text = (parsed.data.results?.channels[0]?.alternatives[0]?.transcript ?? "").trim();
    return { ok: true, text, provider: "deepgram", model: resolved.model, usage };
  } catch (error) {
    const isAbort = error instanceof Error && error.name === "AbortError";
    return {
      ok: false,
      failure: isAbort ? "timeout" : "network",
      status: null,
      provider: "deepgram",
      model: resolved.model,
      usage: emptyUsage,
    };
  } finally {
    clearTimeout(timer);
  }
}
