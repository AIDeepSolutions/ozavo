import { describe, expect, it } from "vitest";
import en from "../i18n/en/agents";
import es from "../i18n/es/agents";
import pt from "../i18n/pt-BR/agents";
import { buildComposeMessages, buildSuggestMessages, callAssistProvider, type ResolvedAssistProvider } from "./agent-assist";
import { transcribeAudioWithProvider } from "./agent-assist-transcribe";
import { encodeMonoWav } from "../app/(app)/agents/audio-wav";
import type { WizardAnswers, WizardNorth } from "../app/(app)/agents/instruction-builder";

const northHealth: WizardNorth = {
  sector: "health",
  purpose: "schedule",
  direction: "inbound",
  tone: "warm",
};

const northRealEstate: WizardNorth = {
  sector: "real_estate",
  purpose: "sales",
  direction: "outbound",
  tone: "energetic",
};

const answers: WizardAnswers = {
  company: "Clínica Aurora, odontologia no Centro de Campinas.",
  callers: "Pacientes novos e retornos.",
  autonomy: "Agendar, remarcar e cancelar consultas.",
  facts: "Avaliação gratuita. Limpeza a partir de R$ 180.",
  handoff: "Reclamação, desconto ou dor forte.",
  never: "Nunca dar diagnóstico nem prometer desconto.",
};

describe("agent-assist prompts e provedores", () => {
  it("monta prompt de sugestão refletindo o norte, respostas anteriores e sugestões a evitar", () => {
    const first = buildSuggestMessages({ locale: "pt-BR", north: northHealth, questionIndex: 2, answers: { company: answers.company }, avoid: [] });
    const changedNorth = buildSuggestMessages({ locale: "pt-BR", north: northRealEstate, questionIndex: 2, answers: {}, avoid: [] });
    const another = buildSuggestMessages({ locale: "pt-BR", north: northHealth, questionIndex: 2, answers: { company: answers.company }, avoid: ["Sugestão anterior 1"] });

    expect(first.user).toContain(pt.wizard.sectors.health);
    expect(first.user).toContain(answers.company);
    expect(changedNorth.user).toContain(pt.wizard.sectors.real_estate);
    expect(changedNorth.user).toContain(pt.wizard.purposes.sales);
    expect(another.user).toContain("Sugestão anterior 1");
  });

  it("inclui todas as 8 seções no idioma certo ao montar o prompt final", () => {
    for (const [locale, dict] of [["pt-BR", pt], ["en", en], ["es", es]] as const) {
      const msg = buildComposeMessages({ locale, north: northHealth, answers, refinement: "default" });
      for (const heading of Object.values(dict.wizard.sections)) {
        expect(msg.system).toContain(heading);
      }
      expect(msg.user).toContain(answers.company);
      expect(msg.user).toContain(answers.never);
    }

    const shorter = buildComposeMessages({ locale: "pt-BR", north: northHealth, answers, refinement: "shorter", currentPrompt: "# Quem você é\nTexto atual" });
    expect(shorter.system).toContain("mais curto");
    expect(shorter.user).toContain("Texto atual");
  });

  it("lê resposta e custo real do OpenRouter e remove cercas markdown", async () => {
    const provider: ResolvedAssistProvider = { kind: "openrouter", apiKey: "or-key", model: "anthropic/claude-haiku-5.5" };
    let seenAuth = "";
    const fakeFetch: typeof fetch = async (_url, init) => {
      seenAuth = new Headers(init?.headers).get("authorization") ?? "";
      return Response.json({
        choices: [{ message: { content: "```markdown\n# Quem você é\nClínica Aurora\n```" } }],
        usage: { prompt_tokens: 400, completion_tokens: 200, cost: 0.0025 },
      });
    };

    const result = await callAssistProvider(provider, { system: "sys", user: "usr", maxTokens: 400, temperature: 0.5, fetch: fakeFetch });
    expect(seenAuth).toBe("Bearer or-key");
    expect(result).toEqual({
      ok: true,
      text: "# Quem você é\nClínica Aurora",
      provider: "openrouter",
      model: "anthropic/claude-haiku-5.5",
      usage: { inputTokens: 400, outputTokens: 200, costMicrocents: 250_000 },
    });
  });

  it.each([450, 1600])("OpenAI gpt-5-nano respeita contrato estrito (orçamento %i)", async (maxTokens) => {
    let sent: Record<string, unknown> = {};
    const result = await callAssistProvider({ kind: "openai", apiKey: "fake", model: "gpt-5-nano" }, {
      system: "sys", user: "usr", maxTokens, temperature: 0.7,
      fetch: async (_url, init) => {
        sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
        if (sent.temperature !== undefined || sent.max_tokens !== undefined ||
            sent.max_completion_tokens !== maxTokens + 1024 || sent.reasoning_effort !== "minimal") {
          return new Response("unsupported model parameters", { status: 400 });
        }
        return Response.json({ choices: [{ finish_reason: "stop", message: { content: "Resposta válida." } }] });
      },
    });
    expect(result.ok, JSON.stringify(sent)).toBe(true);
  });

  it("calcula custo pela tabela em OpenAI e Gemini", async () => {
    const openai: ResolvedAssistProvider = { kind: "openai", apiKey: "oa-key", model: "gpt-5-nano" };
    const openaiRes = await callAssistProvider(openai, {
      system: "sys",
      user: "usr",
      maxTokens: 400,
      temperature: 0.5,
      fetch: async () =>
        Response.json({
          choices: [{ message: { content: "Sugestão OpenAI" } }],
          usage: { prompt_tokens: 1000, completion_tokens: 500, prompt_tokens_details: { cached_tokens: 200 } },
        }),
    });
    expect(openaiRes.ok).toBe(true);
    if (openaiRes.ok) {
      expect(openaiRes.text).toBe("Sugestão OpenAI");
      expect(openaiRes.usage.costMicrocents).toBeGreaterThan(0);
    }

    const gemini: ResolvedAssistProvider = { kind: "gemini", apiKey: "gm-key", model: "gemini-3.5-flash-lite" };
    let geminiKeyHeader = "";
    const geminiRes = await callAssistProvider(gemini, {
      system: "sys",
      user: "usr",
      maxTokens: 400,
      temperature: 0.5,
      fetch: async (_url, init) => {
        geminiKeyHeader = new Headers(init?.headers).get("x-goog-api-key") ?? "";
        return Response.json({
          candidates: [{ content: { parts: [{ text: "Sugestão Gemini" }] } }],
          usageMetadata: { promptTokenCount: 500, candidatesTokenCount: 250 },
        });
      },
    });
    expect(geminiKeyHeader).toBe("gm-key");
    expect(geminiRes.ok).toBe(true);
    if (geminiRes.ok) {
      expect(geminiRes.text).toBe("Sugestão Gemini");
      expect(geminiRes.usage.costMicrocents).toBeGreaterThan(0);
    }
  });

  it("devolve falha estruturada sem lançar quando o provedor erra, responde mal ou cai a rede", async () => {
    const provider: ResolvedAssistProvider = { kind: "openrouter", apiKey: "or-key", model: "anthropic/claude-haiku-5.5" };

    const httpFail = await callAssistProvider(provider, {
      system: "s",
      user: "u",
      maxTokens: 100,
      temperature: 0.5,
      fetch: async () => new Response("bad gateway", { status: 502 }),
    });
    expect(httpFail).toMatchObject({ ok: false, failure: "http_error", status: 502 });

    const invalidJson = await callAssistProvider(provider, {
      system: "s",
      user: "u",
      maxTokens: 100,
      temperature: 0.5,
      fetch: async () => new Response("<html>erro</html>", { status: 200 }),
    });
    expect(invalidJson).toMatchObject({ ok: false, failure: "unexpected_response" });

    const networkFail = await callAssistProvider(provider, {
      system: "s",
      user: "u",
      maxTokens: 100,
      temperature: 0.5,
      fetch: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    expect(networkFail).toMatchObject({ ok: false, failure: "network", status: null });

    const timeoutFail = await callAssistProvider(provider, {
      system: "s",
      user: "u",
      maxTokens: 100,
      temperature: 0.5,
      timeoutMs: 15,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const abortError = new Error("aborted");
            abortError.name = "AbortError";
            reject(abortError);
          });
        }),
    });
    expect(timeoutFail).toMatchObject({ ok: false, failure: "timeout", status: null });
  });

  it("gera WAV PCM16 mono válido e transcreve via Deepgram com cálculo de custo e tratamento de falha", async () => {
    const wav = encodeMonoWav(new Float32Array([0, 0.5, -0.5, 0.25]), 16000);
    expect(Buffer.from(wav.subarray(0, 4)).toString("ascii")).toBe("RIFF");
    expect(Buffer.from(wav.subarray(8, 12)).toString("ascii")).toBe("WAVE");
    expect(wav.byteLength).toBe(44 + 8);

    let seenAuth = "";
    const ok = await transcribeAudioWithProvider(
      { kind: "deepgram", engineId: "deepgram-openrouter-cartesia", apiKey: "dg-secret", model: "nova-3" },
      { audio: wav, mimeType: "audio/wav", seconds: 6, language: "pt-BR" },
      {
        fetch: async (_url, init) => {
          seenAuth = new Headers(init?.headers).get("authorization") ?? "";
          return Response.json({
            metadata: { duration: 12 },
            results: { channels: [{ alternatives: [{ transcript: "Clínica Aurora no Centro de Campinas." }] }] },
          });
        },
      },
    );
    expect(seenAuth).toBe("Token dg-secret");
    expect(ok).toMatchObject({
      ok: true,
      text: "Clínica Aurora no Centro de Campinas.",
      provider: "deepgram",
      model: "nova-3",
    });
    if (ok.ok) expect(ok.usage.costMicrocents).toBeGreaterThan(0);

    const fail = await transcribeAudioWithProvider(
      { kind: "deepgram", engineId: "deepgram-openrouter-cartesia", apiKey: "dg-secret", model: "nova-3" },
      { audio: wav, mimeType: "audio/wav", seconds: 6, language: "pt-BR" },
      { fetch: async () => new Response("err", { status: 503 }) },
    );
    expect(fail).toMatchObject({ ok: false, failure: "http_error", status: 503, provider: "deepgram" });
  });
});
