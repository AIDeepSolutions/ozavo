import type { AddressInfo } from "node:net";
import { once } from "node:events";
import { WebSocketServer } from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { pcm16ToUlaw } from "../resample";
import { manualClock, startFakeWs, until } from "../testing/fake-pipeline";
import { openCartesiaFailoverTts } from "./cartesia-failover";
import { CARTESIA_RETRY_PRIMARY_MS, createCartesiaKeyRing, isCartesiaQuotaError, type CartesiaKeyRotation } from "./cartesia-keys";
import type { TtsHandlers } from "./cartesia-tts";

// Chaves inventadas: nenhuma chave real entra em teste.
const PRIMARY = "sk_car_principal_FALSA_123";
const BKP1 = "sk_car_backup1_FALSA_456";
const BKP2 = "sk_car_backup2_FALSA_789";

const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

// O erro de crédito como a documentação o descreve (envelope estruturado, `error_code: "quota_exceeded"`).
const quota = (contextId: string) => ({
  type: "error",
  done: true,
  status_code: 402,
  error_code: "quota_exceeded",
  title: "Quota exceeded",
  message: "The account has exceeded quota.",
  request_id: "req-1",
  context_id: contextId,
});

function recorder() {
  const log = { audio: [] as Buffer[], done: [] as string[], errors: [] as string[], failed: [] as string[] };
  const handlers: TtsHandlers = {
    audio: (_id, pcm) => log.audio.push(pcm),
    done: (id) => log.done.push(id),
    firstAudio: () => undefined,
    error: (error) => log.errors.push(error.message),
    failed: (error) => log.failed.push(error.message),
  };
  return { log, handlers };
}

const chunk = (contextId: string) => {
  const pcm = Buffer.alloc(320);
  for (let i = 0; i < 160; i++) pcm.writeInt16LE(Math.round(8000 * Math.sin(i / 5)), i * 2);
  return { type: "chunk", data: pcm16ToUlaw(pcm).toString("base64"), context_id: contextId };
};

async function setup(reserves: string[]) {
  const server = await startFakeWs();
  stops.push(() => server.stop());
  const time = manualClock();
  const processLog: CartesiaKeyRotation[] = [];
  const callLog: CartesiaKeyRotation[] = [];
  const ring = createCartesiaKeyRing({ clock: time.clock, reserves, onRotation: (r) => processLog.push(r) });
  const { log, handlers } = recorder();
  const tts = await openCartesiaFailoverTts(
    { primaryKey: PRIMARY, ring, onRotation: (r) => callLog.push(r), voiceId: "voz-do-tenant-1", language: "pt-BR", clock: time.clock, url: server.url },
    handlers,
  );
  stops.unshift(() => tts.close());
  const keyInUse = (): unknown => server.request.headers["x-api-key"];
  return { server, time, ring, tts, log, processLog, callLog, keyInUse };
}

const moves = (rotations: CartesiaKeyRotation[]) => rotations.map((r) => `${r.fromLabel} → ${r.toLabel ?? "nenhuma"} (${r.reason})`);

describe("rodízio de chaves da Cartesia", () => {
  it("(a) sem crédito na principal: passa ao backup 1, repete a fala em curso e ela sai, sem erro para a sessão", async () => {
    const t = await setup([BKP1, BKP2]);
    expect(t.keyInUse()).toBe(PRIMARY);
    t.tts.speak("turn-1", "Olá, ", false);
    t.tts.speak("turn-1", "tudo bem?", true);
    await t.server.waitFor((m) => m.context_id === "turn-1" && m.transcript === "Olá, ");
    await t.server.waitFor((m) => m.context_id === "turn-1" && m.transcript === "tudo bem?");
    t.server.send(quota("turn-1"));

    await until(() => t.keyInUse() === BKP1);
    // A fala inteira vai de novo, na mesma ordem, pela chave nova.
    expect(await t.server.waitFor((m) => m.context_id === "turn-1")).toMatchObject({ transcript: "Olá, ", continue: true });
    expect(await t.server.waitFor((m) => m.context_id === "turn-1")).toMatchObject({ transcript: "tudo bem?", continue: false });
    t.server.send(chunk("turn-1"));
    t.server.send({ type: "done", context_id: "turn-1" });
    await until(() => t.log.done.includes("turn-1"));

    expect(t.log.audio).toHaveLength(1);
    expect(t.log.errors).toEqual([]);
    expect(t.log.failed).toEqual([]);
    expect(moves(t.callLog)).toEqual(["principal → backup 1 (quota_exceeded)"]);
    expect(moves(t.processLog)).toEqual(["principal → backup 1 (quota_exceeded)"]);
    expect(t.processLog[0]?.at.toISOString()).toBe(t.time.clock.now().toISOString());
    // A chave ativa fica no processo: a próxima ligação já abre no backup 1.
    expect(t.ring.current(PRIMARY)).toEqual({ key: BKP1, position: 1 });
  });

  it("(b) backup 1 também sem crédito: passa ao backup 2 e a fala sai", async () => {
    const t = await setup([BKP1, BKP2]);
    t.tts.speak("turn-1", "Bom dia.", true);
    await t.server.waitFor((m) => m.context_id === "turn-1");
    t.server.send(quota("turn-1"));
    await until(() => t.keyInUse() === BKP1);
    await t.server.waitFor((m) => m.context_id === "turn-1");
    t.server.send(quota("turn-1"));
    await until(() => t.keyInUse() === BKP2);
    expect(await t.server.waitFor((m) => m.context_id === "turn-1")).toMatchObject({ transcript: "Bom dia.", continue: false });
    t.server.send(chunk("turn-1"));
    t.server.send({ type: "done", context_id: "turn-1" });
    await until(() => t.log.done.includes("turn-1"));

    expect(t.log.errors).toEqual([]);
    expect(moves(t.callLog)).toEqual(["principal → backup 1 (quota_exceeded)", "backup 1 → backup 2 (quota_exceeded)"]);
  });

  it("quota depois do primeiro PCM encerra a fala sem repetir e deixa a próxima usar a reserva", async () => {
    const t = await setup([BKP1]);
    t.tts.speak("turn-1", "Primeira parte.", false);
    await t.server.waitFor((m) => m.context_id === "turn-1");
    t.server.send(chunk("turn-1"));
    await until(() => t.log.audio.length === 1);
    t.server.send(quota("turn-1"));
    await until(() => t.callLog.length === 1);
    expect(t.log.done).toEqual([]);

    t.tts.speak("turn-1", "Trecho final que ainda vinha do modelo.", true);
    t.tts.speak("turn-2", "Próxima fala.", true);
    await t.server.waitFor((m) => m.context_id === "turn-2");
    expect(t.server.unread).toEqual([]);
    t.server.send(chunk("turn-2"));
    t.server.send({ type: "done", context_id: "turn-2" });
    await until(() => t.log.done.includes("turn-2"));

    expect(t.log.done).toEqual(["turn-1", "turn-2"]);
    expect(t.log.audio).toHaveLength(2);
    expect(t.log.errors).toEqual([]);
    expect(t.keyInUse()).toBe(BKP1);
  });

  it("(c) erro que não é de crédito (limite de concorrência, voz inválida) não troca de chave", async () => {
    const t = await setup([BKP1, BKP2]);
    t.tts.speak("turn-1", "Oi.", true);
    await t.server.waitFor((m) => m.context_id === "turn-1");
    t.server.send({ type: "error", status_code: 429, error_code: "concurrency_limited", title: "Too many concurrent requests", message: "You have exceeded your plan's concurrency limit.", context_id: "turn-1" });
    t.server.send({ type: "error", status_code: 400, error_code: "voice_not_found", title: "Bad request", message: "voice quota validation failed", context_id: "turn-1" });
    t.server.send({ type: "error", status_code: 503, title: "Unavailable", message: "quota service unavailable", context_id: "turn-1" });
    await until(() => t.log.errors.length === 3);

    expect(t.log.errors).toEqual(Array(3).fill("Cartesia: o provedor recusou a síntese"));
    expect(t.keyInUse()).toBe(PRIMARY);
    expect(t.callLog).toEqual([]);
    expect(t.processLog).toEqual([]);
    expect(t.ring.current(PRIMARY).position).toBe(0);
  });

  it("(d) todas sem crédito: a falha passa à sessão como antes, e há aviso de que acabaram as chaves", async () => {
    const t = await setup([BKP1, BKP2]);
    t.tts.speak("turn-1", "Oi.", true);
    for (const next of [BKP1, BKP2]) {
      await t.server.waitFor((m) => m.context_id === "turn-1");
      t.server.send(quota("turn-1"));
      await until(() => t.keyInUse() === next);
    }
    await t.server.waitFor((m) => m.context_id === "turn-1");
    t.server.send(quota("turn-1"));
    await until(() => t.log.errors.length === 1);

    expect(t.log.errors).toEqual(["Cartesia: a conta da chave em uso ficou sem crédito"]);
    expect(moves(t.processLog)).toEqual(["principal → backup 1 (quota_exceeded)", "backup 1 → backup 2 (quota_exceeded)", "backup 2 → nenhuma (quota_exceeded)"]);
    expect(t.ring.exhausted(PRIMARY, 2)).toBeUndefined();
  });

  it("(e) nenhuma chave, nem pedaço dela, aparece no aviso, no evento ou no erro", async () => {
    const t = await setup([BKP1, BKP2]);
    t.tts.speak("turn-1", "Oi.", true);
    for (let i = 0; i < 3; i++) {
      await t.server.waitFor((m) => m.context_id === "turn-1");
      t.server.send(quota("turn-1"));
      if (i < 2) await until(() => t.callLog.length === i + 1);
    }
    await until(() => t.log.errors.length === 1);
    const everything = JSON.stringify({ call: t.callLog, process: t.processLog, errors: t.log.errors, failed: t.log.failed });
    for (const key of [PRIMARY, BKP1, BKP2]) {
      expect(everything).not.toContain(key);
      // Nem um pedaço: o trecho distintivo de cada chave falsa.
      expect(everything).not.toContain(key.slice(8, 20));
    }
    expect(everything).toContain("principal");
    expect(everything).toContain("backup 1");
  });

  it("(f) sem reservas: comportamento de antes, uma conexão só e o erro passa à sessão", async () => {
    const t = await setup([]);
    t.tts.speak("turn-1", "Oi.", true);
    await t.server.waitFor((m) => m.context_id === "turn-1");
    t.server.send(quota("turn-1"));
    await until(() => t.log.errors.length === 1);
    expect(t.log.errors).toEqual(["Cartesia: a conta da chave em uso ficou sem crédito"]);
    expect(t.keyInUse()).toBe(PRIMARY);
    expect(t.server.unread).toEqual([]);
    // Fala normal sem reservas: idêntica (sem troca, sem aviso).
    const u = await setup(["", "  "]);
    u.tts.speak("turn-2", "Tudo certo.", true);
    await u.server.waitFor((m) => m.context_id === "turn-2");
    u.server.send(chunk("turn-2"));
    u.server.send({ type: "done", context_id: "turn-2" });
    await until(() => u.log.done.includes("turn-2"));
    expect(u.log.errors).toEqual([]);
    expect(u.callLog).toEqual([]);
    expect(u.ring.current(PRIMARY)).toEqual({ key: PRIMARY, position: 0 });
  });

  it("402 no handshake também é falta de crédito: abre direto na reserva", async () => {
    const server = new WebSocketServer({ port: 0, host: "127.0.0.1", verifyClient: (info, done) => done(info.req.headers["x-api-key"] !== PRIMARY, 402) });
    await once(server, "listening");
    const accepted: unknown[] = [];
    server.on("connection", (_socket, request) => accepted.push(request.headers["x-api-key"]));
    stops.push(() => new Promise((resolve) => server.close(() => resolve())));
    const time = manualClock();
    const rotations: CartesiaKeyRotation[] = [];
    const ring = createCartesiaKeyRing({ clock: time.clock, reserves: [BKP1] });
    const { handlers, log } = recorder();
    const tts = await openCartesiaFailoverTts(
      { primaryKey: PRIMARY, ring, onRotation: (r) => rotations.push(r), voiceId: "v", language: "pt-BR", clock: time.clock, url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}` },
      handlers,
    );
    stops.unshift(() => tts.close());
    expect(accepted).toEqual([BKP1]);
    expect(moves(rotations)).toEqual(["principal → backup 1 (quota_exceeded)"]);
    expect(log.errors).toEqual([]);
  });

  it("sem crédito em nenhuma no handshake: o connect rejeita, como antes", async () => {
    const server = new WebSocketServer({ port: 0, host: "127.0.0.1", verifyClient: (_info, done) => done(false, 402) });
    await once(server, "listening");
    stops.push(() => new Promise((resolve) => server.close(() => resolve())));
    const time = manualClock();
    const ring = createCartesiaKeyRing({ clock: time.clock, reserves: [BKP1] });
    const { handlers } = recorder();
    await expect(
      openCartesiaFailoverTts({ primaryKey: PRIMARY, ring, voiceId: "v", language: "pt-BR", clock: time.clock, url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}` }, handlers),
    ).rejects.toThrow("Cartesia: a conta da chave em uso ficou sem crédito");
  });

  it("handshake recusado da reserva não anuncia que a síntese mudou de chave", async () => {
    const server = new WebSocketServer({ port: 0, host: "127.0.0.1", verifyClient: (info, done) => done(info.req.headers["x-api-key"] === PRIMARY, 401) });
    await once(server, "listening");
    stops.push(() => new Promise((resolve) => server.close(() => resolve())));
    const connected = once(server, "connection");
    const time = manualClock();
    const rotations: CartesiaKeyRotation[] = [];
    const ring = createCartesiaKeyRing({ clock: time.clock, reserves: [BKP1] });
    const { handlers, log } = recorder();
    const tts = await openCartesiaFailoverTts(
      { primaryKey: PRIMARY, ring, onRotation: (r) => rotations.push(r), voiceId: "v", language: "pt-BR", clock: time.clock, url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}` },
      handlers,
    );
    stops.unshift(() => tts.close());
    const [socket] = await connected;
    socket.send(JSON.stringify(quota("turn-1")));
    await until(() => log.errors.length === 1);
    expect(rotations).toEqual([]);
  });
});

describe("anel de chaves", () => {
  it("volta a tentar a principal depois de 1 h na reserva, e avisa", () => {
    const time = manualClock();
    const rotations: CartesiaKeyRotation[] = [];
    const ring = createCartesiaKeyRing({ clock: time.clock, reserves: [BKP1], onRotation: (r) => rotations.push(r) });
    expect(ring.exhausted(PRIMARY, 0)).toEqual({ key: BKP1, position: 1 });
    time.advance(CARTESIA_RETRY_PRIMARY_MS - 1);
    expect(ring.current(PRIMARY).position).toBe(1);
    time.advance(1);
    expect(ring.current(PRIMARY)).toEqual({ key: PRIMARY, position: 0 });
    expect(moves(rotations)).toEqual(["principal → backup 1 (quota_exceeded)", "backup 1 → principal (retry_primary)"]);
  });

  it("duas ligações que veem o mesmo erro trocam uma vez só; cada principal tem o seu estado", () => {
    const time = manualClock();
    const rotations: CartesiaKeyRotation[] = [];
    const ring = createCartesiaKeyRing({ clock: time.clock, reserves: [BKP1, BKP2], onRotation: (r) => rotations.push(r) });
    expect(ring.exhausted(PRIMARY, 0)?.position).toBe(1);
    expect(ring.exhausted(PRIMARY, 0)?.position).toBe(1);
    expect(rotations).toHaveLength(1);
    expect(ring.current("sk_car_outra_empresa_FALSA").position).toBe(0);
  });

  it.each([undefined, "", PRIMARY])("BKP2 preserva a posição quando BKP1 é ausente, vazio ou duplicado (%j)", (first) => {
    const rotations: CartesiaKeyRotation[] = [];
    const ring = createCartesiaKeyRing({ clock: manualClock().clock, reserves: [first, BKP2], onRotation: (r) => rotations.push(r) });
    expect(ring.exhausted(PRIMARY, 0)?.position).toBe(2);
    expect(ring.exhausted(PRIMARY, 2)).toBeUndefined();
    expect(moves(rotations)).toEqual(["principal → backup 2 (quota_exceeded)", "backup 2 → nenhuma (quota_exceeded)"]);
  });

  it("uma ligação antiga segue para BKP2 após o reset sem mudar a posição das novas ligações", () => {
    const time = manualClock();
    const ring = createCartesiaKeyRing({ clock: time.clock, reserves: [BKP1, BKP2] });
    expect(ring.exhausted(PRIMARY, 0)?.position).toBe(1);
    time.advance(CARTESIA_RETRY_PRIMARY_MS);
    expect(ring.current(PRIMARY).position).toBe(0);
    expect(ring.exhausted(PRIMARY, 1)?.position).toBe(2);
    expect(ring.current(PRIMARY).position).toBe(0);
  });

  it("só crédito/cota é falta de crédito", () => {
    expect(isCartesiaQuotaError({ error_code: "quota_exceeded", status_code: 429 })).toBe(true);
    expect(isCartesiaQuotaError({ status_code: 402 })).toBe(true);
    expect(isCartesiaQuotaError({ status_code: 402, error_code: null })).toBe(true);
    expect(isCartesiaQuotaError({ message: "Insufficient credits to complete this request" })).toBe(false);
    expect(isCartesiaQuotaError({ status_code: 503, message: "quota service unavailable" })).toBe(false);
    expect(isCartesiaQuotaError({ status_code: 503, error_code: "quota_exceeded" })).toBe(false);
    expect(isCartesiaQuotaError({ status_code: 400, error_code: "voice_not_found", message: "voice quota validation failed" })).toBe(false);
    expect(isCartesiaQuotaError({ status_code: 402, error_code: "voice_not_found" })).toBe(false);
    expect(isCartesiaQuotaError({ error_code: "concurrency_limited", status_code: 429, message: "quota" })).toBe(false);
    expect(isCartesiaQuotaError({ status_code: 429, message: "concurrency limit of 2" })).toBe(false);
    expect(isCartesiaQuotaError({ status_code: 500, message: "server error" })).toBe(false);
    expect(isCartesiaQuotaError({ title: "limite", message: "concurrency limit" })).toBe(false);
  });
});
