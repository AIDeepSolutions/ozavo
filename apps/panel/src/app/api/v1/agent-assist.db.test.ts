import { encodeMonoWav } from "../../(app)/agents/audio-wav";
import { encryptSecret, withOrg } from "@ozavo/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pt from "../../../i18n/pt-BR/agents";
import { SECRET_KEY, call, createOrganization, createUser, insert, startPanel } from "../../../../test/kit";
import { POST as assist } from "./agents/assist/route";
import { POST as transcribe } from "./agents/assist/transcribe/route";

const panel = startPanel();

let orgWithKey: string;
let ownerWithKey: string;
let operatorWithKey: string;
let agentOfOrgWithKey: string;

let orgWithoutKey: string;
let ownerWithoutKey: string;

const NORTH_HEALTH = { sector: "health", purpose: "schedule", direction: "inbound", tone: "warm" } as const;
const NORTH_REAL_ESTATE = { sector: "real_estate", purpose: "sales", direction: "outbound", tone: "energetic" } as const;

const FULL_ANSWERS = {
  company: "Clínica Aurora, clínica odontológica no Centro de Campinas.",
  callers: "1) Pacientes novos.\n2) Remarcações.\n3) Urgências com dor.",
  autonomy: "Agendar, remarcar e cancelar consultas oferecendo 2 horários livres.",
  facts: "Avaliação gratuita. Limpeza a partir de R$ 180. Cancelamento até 24h antes.",
  handoff: "Transferir em reclamação, pedido de desconto ou dor forte.",
  never: "Nunca dar diagnóstico nem prometer desconto.",
};

beforeAll(async () => {
  orgWithKey = await createOrganization(panel.app, "agent assist com chave");
  ownerWithKey = (await createUser(panel.app, orgWithKey, "owner")).cookie;
  operatorWithKey = (await createUser(panel.app, orgWithKey, "operator")).cookie;
  agentOfOrgWithKey = await insert(
    panel.app,
    orgWithKey,
    "insert into agents (organization_id, name, engine) values ($1, $2, 'simulated') returning id",
    [orgWithKey, "Recepção Aurora"],
  );
  await insert(
    panel.app,
    orgWithKey,
    "insert into settings (organization_id, key, value) values ($1, 'engine.deepgram-openrouter-cartesia.api_key', to_jsonb($2::text)) returning key as id",
    [orgWithKey, encryptSecret(JSON.stringify({ deepgram: "dg-fake", cartesia: "ct-fake", openrouter: "or-empresa-b" }), SECRET_KEY)],
  );

  orgWithoutKey = await createOrganization(panel.app, "agent assist sem chave");
  ownerWithoutKey = (await createUser(panel.app, orgWithoutKey, "owner")).cookie;
});

beforeEach(() => {
  panel.deps.fetch = async () => {
    throw new Error("fetch should be stubbed by the test");
  };
});

afterAll(() => panel.close());

describe("POST /api/v1/agents/assist", () => {
  it("gera sugestão pela IA, muda com o norte e traz texto diferente em Sugerir outra", async () => {
    const sentBodies: Array<{ messages: Array<{ role: string; content: string }> }> = [];
    panel.deps.fetch = async (_url, init) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as { messages: Array<{ role: string; content: string }> };
      sentBodies.push(parsed);
      const userText = parsed.messages[1]?.content ?? "";
      let reply = "Clínica Aurora: atendimento odontológico no Centro de Campinas, das 8h às 19h.";
      if (userText.includes("Imobiliária")) {
        reply = "Imobiliária Horizonte: venda e locação de apartamentos no bairro Cambuí.";
      } else if (userText.includes("Clínica Aurora: atendimento odontológico")) {
        reply = "Instituto Vida Plena: consultas médicas e exames rápidos com hora marcada.";
      }
      return Response.json({
        choices: [{ finish_reason: "stop", message: { content: reply } }],
        usage: { prompt_tokens: 180, completion_tokens: 45, cost: 0.0008 },
      });
    };

    const first = await call(assist, {
      method: "POST",
      cookie: ownerWithKey,
      body: { mode: "suggest", locale: "pt-BR", north: NORTH_HEALTH, questionIndex: 0, answers: {}, avoid: [] },
    });
    expect(first.status).toBe(200);
    expect(first.data).toMatchObject({
      source: "ai",
      provider: "openrouter",
      text: "Clínica Aurora: atendimento odontológico no Centro de Campinas, das 8h às 19h.",
      usage: { inputTokens: 180, outputTokens: 45, costMicrocents: 80_000 },
    });

    const otherNorth = await call(assist, {
      method: "POST",
      cookie: ownerWithKey,
      body: { mode: "suggest", locale: "pt-BR", north: NORTH_REAL_ESTATE, questionIndex: 0, answers: {}, avoid: [] },
    });
    expect(otherNorth.status).toBe(200);
    expect(otherNorth.data).toMatchObject({
      source: "ai",
      text: "Imobiliária Horizonte: venda e locação de apartamentos no bairro Cambuí.",
    });

    const another = await call(assist, {
      method: "POST",
      cookie: ownerWithKey,
      body: {
        mode: "suggest",
        locale: "pt-BR",
        north: NORTH_HEALTH,
        questionIndex: 0,
        answers: {},
        avoid: ["Clínica Aurora: atendimento odontológico no Centro de Campinas, das 8h às 19h."],
      },
    });
    expect(another.status).toBe(200);
    expect(another.data).toMatchObject({
      source: "ai",
      text: "Instituto Vida Plena: consultas médicas e exames rápidos com hora marcada.",
    });
    expect((another.data as { text: string }).text).not.toBe((first.data as { text: string }).text);
    expect(sentBodies).toHaveLength(3);
  });

  it("monta o prompt final com as 8 seções pela IA e registra custo em organization_events", async () => {
    const aiPrompt = [
      "# Quem você é\nRecepção telefônica da Clínica Aurora.",
      "# Seu objetivo nesta ligação\nAgendar e remarcar consultas.",
      "# Quem liga e por quê\nPacientes novos, remarcações e urgências.",
      "# Como conduzir (o que você resolve sozinho)\nOferecer 2 horários livres e repetir o combinado.",
      "# O que você sabe de cor\nAvaliação gratuita. Se não souber, diga que vai verificar com a equipe.",
      "# Quando chamar uma pessoa\nReclamação, desconto ou dor forte.",
      "# Limites\nNunca dar diagnóstico nem prometer desconto.",
      "# Jeito de falar\nAcolhedor, frases curtas e claras.",
    ].join("\n\n");

    panel.deps.fetch = async () =>
      Response.json({
        choices: [{ finish_reason: "stop", message: { content: aiPrompt } }],
        usage: { prompt_tokens: 520, completion_tokens: 240, cost: 0.0019 },
      });

    const beforeEvents = await withOrg(panel.app, orgWithKey, (q) =>
      q.many<{ id: string }>("select id::text from organization_events where kind = 'agent_prompt_assisted'"),
    );

    const response = await call(assist, {
      method: "POST",
      cookie: ownerWithKey,
      body: { mode: "compose", locale: "pt-BR", north: NORTH_HEALTH, answers: FULL_ANSWERS, refinement: "default" },
    });
    expect(response.status).toBe(200);
    expect(response.data).toMatchObject({
      source: "ai",
      provider: "openrouter",
      text: aiPrompt,
      usage: { inputTokens: 520, outputTokens: 240, costMicrocents: 190_000 },
    });
    for (const heading of Object.values(pt.wizard.sections)) {
      expect((response.data as { text: string }).text).toContain(heading);
    }

    const afterEvents = await withOrg(panel.app, orgWithKey, (q) =>
      q.many<{ payload: { mode?: string; provider?: string; costMicrocents?: number; fallback?: boolean } }>(
        "select payload from organization_events where kind = 'agent_prompt_assisted' order by id desc",
      ),
    );
    expect(afterEvents.length).toBe(beforeEvents.length + 1);
    expect(afterEvents[0]?.payload).toMatchObject({
      mode: "compose",
      provider: "openrouter",
      costMicrocents: 190_000,
      fallback: false,
    });
  });

  it("cai no template sem travar quando o provedor de IA falha", async () => {
    panel.deps.fetch = async () => new Response("upstream down", { status: 502 });

    const suggestFallback = await call(assist, {
      method: "POST",
      cookie: ownerWithKey,
      body: { mode: "suggest", locale: "pt-BR", north: NORTH_HEALTH, questionIndex: 0, answers: {}, avoid: [] },
    });
    expect(suggestFallback.status).toBe(200);
    expect(suggestFallback.data).toMatchObject({
      source: "template",
      fallbackReason: "provider_failed",
    });
    expect((suggestFallback.data as { text: string }).text.length).toBeGreaterThan(20);

    const composeFallback = await call(assist, {
      method: "POST",
      cookie: ownerWithKey,
      body: { mode: "compose", locale: "pt-BR", north: NORTH_HEALTH, answers: FULL_ANSWERS, refinement: "default" },
    });
    expect(composeFallback.status).toBe(200);
    expect(composeFallback.data).toMatchObject({
      source: "template",
      fallbackReason: "provider_failed",
    });
    for (const heading of Object.values(pt.wizard.sections)) {
      expect((composeFallback.data as { text: string }).text).toContain(heading);
    }
    expect((composeFallback.data as { text: string }).text).toContain("Clínica Aurora");
  });

  it.each(["missing", "length", "missing-finish"])("compose inválido (%s) cai no template preservando consumo", async (failure) => {
    const text = failure === "missing" ? "Somente uma frase sem seções." :
      Object.values(pt.wizard.sections).map((heading) => `${heading}\nConteúdo completo.`).join("\n\n");
    panel.deps.fetch = async () => Response.json({
      choices: [{ ...(failure === "missing-finish" ? {} : { finish_reason: failure === "length" ? "length" : "stop" }), message: { content: text } }],
      usage: { prompt_tokens: 100, completion_tokens: 80, cost: 0.001 },
    });
    const res = await call(assist, { method: "POST", cookie: ownerWithKey,
      body: { mode: "compose", locale: "pt-BR", north: NORTH_HEALTH, answers: FULL_ANSWERS, refinement: "default" } });
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({ source: "template", fallbackReason: "provider_failed", usage: { outputTokens: 80, costMicrocents: 100000 } });
    const events = await withOrg(panel.app, orgWithKey, (q) => q.many<{ payload: { fallback: boolean } }>(
      "select payload from organization_events where kind = 'agent_prompt_assisted' order by id desc limit 1"));
    expect(events[0]?.payload.fallback).toBe(true);
  });

  it("respeita permissões e isolamento entre empresas (401, 403, 404 e isolamento de chaves/eventos)", async () => {
    let providerCalls = 0;
    panel.deps.fetch = async () => {
      providerCalls++;
      return Response.json({ choices: [{ finish_reason: "stop", message: { content: "não deveria chamar" } }] });
    };

    const unauth = await call(assist, {
      method: "POST",
      body: { mode: "suggest", locale: "pt-BR", north: NORTH_HEALTH, questionIndex: 0, answers: {}, avoid: [] },
    });
    expect([unauth.status, unauth.code]).toEqual([401, "unauthenticated"]);

    const forbidden = await call(assist, {
      method: "POST",
      cookie: operatorWithKey,
      body: { mode: "suggest", locale: "pt-BR", north: NORTH_HEALTH, questionIndex: 0, answers: {}, avoid: [] },
    });
    expect([forbidden.status, forbidden.code]).toEqual([403, "forbidden"]);

    const crossOrgAgent = await call(assist, {
      method: "POST",
      cookie: ownerWithoutKey,
      body: {
        mode: "suggest",
        locale: "pt-BR",
        north: NORTH_HEALTH,
        questionIndex: 0,
        answers: {},
        avoid: [],
        agentId: agentOfOrgWithKey,
      },
    });
    expect([crossOrgAgent.status, crossOrgAgent.code]).toEqual([404, "not_found"]);

    // Empresa sem chave não enxerga nem usa a chave salva em outra empresa.
    const isolatedKey = await call(assist, {
      method: "POST",
      cookie: ownerWithoutKey,
      body: { mode: "suggest", locale: "pt-BR", north: NORTH_HEALTH, questionIndex: 0, answers: {}, avoid: [] },
    });
    expect(isolatedKey.status).toBe(200);
    expect(isolatedKey.data).toMatchObject({ source: "template", fallbackReason: "no_key" });
    expect(providerCalls).toBe(0);

    // Eventos de uso gravados na outra empresa não vazam para esta.
    const leakedEvents = await withOrg(panel.app, orgWithoutKey, (q) =>
      q.many<{ id: string }>("select id::text from organization_events where kind = 'agent_prompt_assisted'"),
    );
    expect(leakedEvents).toEqual([]);
  });
});

function audioForm(bytes: Uint8Array, extra: Record<string, string> = {}): FormData {
  const form = new FormData();
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  form.set("audio", new File([copy], "resposta.wav", { type: "audio/wav" }));
  for (const [k, v] of Object.entries(extra)) form.set(k, v);
  return form;
}

async function postTranscribe(cookie: string | undefined, form: FormData) {
  const headers: Record<string, string> = {};
  if (cookie) headers.cookie = cookie;
  const request = new Request("http://panel.test/api/v1/agents/assist/transcribe", {
    method: "POST",
    headers,
    body: form,
  });
  const response = await transcribe(request, { params: Promise.resolve(undefined) });
  const body = (await response.json()) as { ok: boolean; data?: unknown; error?: { code: string; message: string } };
  return { status: response.status, data: body.data, code: body.error?.code };
}

describe("POST /api/v1/agents/assist/transcribe", () => {
  it("recusa WAV de 301s com seconds=0.1 sem chamar o provedor", async () => {
    let calls = 0;
    panel.deps.fetch = async () => { calls++; return Response.json({}); };
    const wav = encodeMonoWav(new Float32Array(16000 * 301), 16000);
    const res = await postTranscribe(ownerWithKey, audioForm(wav, { seconds: "0.1" }));
    expect([res.status, res.code]).toEqual([413, "transcription_audio_too_long"]);
    expect(calls).toBe(0);
  });

  it("transcreve áudio usando a chave da empresa e registra o custo em organization_events", async () => {
    panel.deps.fetch = async (url) => {
      expect(String(url)).toContain("api.deepgram.com/v1/listen");
      return Response.json({
        metadata: { duration: 15 },
        results: { channels: [{ alternatives: [{ transcript: "Clínica Aurora, aberta das 8h às 19h." }] }] },
      });
    };

    const before = await withOrg(panel.app, orgWithKey, (q) =>
      q.many<{ id: string }>("select id::text from organization_events where kind = 'agent_prompt_assisted' and payload->>'mode' = 'transcribe'"),
    );

    const res = await postTranscribe(ownerWithKey, audioForm(encodeMonoWav(new Float32Array(16000), 16000), { locale: "pt-BR", seconds: "15" }));
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({
      text: "Clínica Aurora, aberta das 8h às 19h.",
      provider: "deepgram",
      model: "nova-3",
    });

    const after = await withOrg(panel.app, orgWithKey, (q) =>
      q.many<{ payload: { mode?: string; provider?: string; costMicrocents?: number; fallback?: boolean } }>(
        "select payload from organization_events where kind = 'agent_prompt_assisted' and payload->>'mode' = 'transcribe' order by id desc",
      ),
    );
    expect(after.length).toBe(before.length + 1);
    expect(after[0]?.payload).toMatchObject({ mode: "transcribe", provider: "deepgram", fallback: false });
    expect(after[0]?.payload.costMicrocents ?? 0).toBeGreaterThan(0);
  });

  it("falha da transcrição devolve 502 limpo e respeita permissões/isolamento (401, 403, 404, 409)", async () => {
    panel.deps.fetch = async () => new Response("upstream down", { status: 502 });
    const failed = await postTranscribe(ownerWithKey, audioForm(encodeMonoWav(new Float32Array(16000), 16000), { locale: "pt-BR" }));
    expect([failed.status, failed.code]).toEqual([502, "transcription_failed"]);

    let providerCalls = 0;
    panel.deps.fetch = async () => {
      providerCalls++;
      return Response.json({});
    };

    const unauth = await postTranscribe(undefined, audioForm(encodeMonoWav(new Float32Array(16000), 16000)));
    expect([unauth.status, unauth.code]).toEqual([401, "unauthenticated"]);

    const forbidden = await postTranscribe(operatorWithKey, audioForm(encodeMonoWav(new Float32Array(16000), 16000)));
    expect([forbidden.status, forbidden.code]).toEqual([403, "forbidden"]);

    const crossOrg = await postTranscribe(ownerWithoutKey, audioForm(encodeMonoWav(new Float32Array(16000), 16000), { agentId: agentOfOrgWithKey }));
    expect([crossOrg.status, crossOrg.code]).toEqual([404, "not_found"]);

    const noKey = await postTranscribe(ownerWithoutKey, audioForm(encodeMonoWav(new Float32Array(16000), 16000)));
    expect([noKey.status, noKey.code]).toEqual([409, "transcription_no_key"]);
    expect(providerCalls).toBe(0);
  });
});
