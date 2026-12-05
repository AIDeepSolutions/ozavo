// A conversa sobre um transporte nas mãos do teste: falhas do motor (Review Focus 1 e 2), teto de
// duração e teto de custo.
import { mkdtemp, open, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { encryptSecret, recordingPath, readRecording, withSystem } from "@ozavo/core";
import type { SimulatedScript } from "@ozavo/voice-engine";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { openTestDbs } from "../../../packages/core/test/helpers";
import { notificationsOf, putSetting, tasksOf } from "../../../packages/tools/test/helpers";
import { crmSimulado } from "../../../packages/tools/test/agenda";
import { createAgendaHorariosLivres } from "../../../packages/tools/src/tools/agenda_horarios_livres";
import { createAgendaCancelar } from "../../../packages/tools/src/tools/agenda_cancelar";
import { createAgendaMarcar } from "../../../packages/tools/src/tools/agenda_marcar";
import { createAgendaRemarcar } from "../../../packages/tools/src/tools/agenda_remarcar";
import { EngineTimeoutError, type VoiceEngine } from "@ozavo/voice-engine";
import openaiRealtime from "../../../packages/voice-engine/src/engines/openai-realtime";
import { startFakeProvider } from "../../../packages/voice-engine/src/testing/fake-provider";
import { silence, speech } from "../../../packages/voice-engine/src/testing/audio";
import { startFakeSse, textChunk, usageChunk } from "../../../packages/voice-engine/src/testing/fake-pipeline";
import { LLM_PROFILES } from "../../../packages/voice-engine/src/pipeline/llm-profile";
import { streamChat } from "../../../packages/voice-engine/src/pipeline/openrouter-llm";
import { DEFAULT_RECORDING_NOTICE, startCallSession, type CallSession } from "./call-session";
import {
  approvalsOf,
  callOf,
  createAgent,
  createCall,
  createOrganization,
  decideApproval,
  eventsOf,
  kindsOf,
  ledgerOf,
  manualEngine,
  manualTransport,
  pricedSimulatedEngine,
  secretKey,
  sessionHarness,
  type AgentOptions,
  type ManualEngine,
  type SessionHarness,
} from "./testing/db";
import { waitFor } from "./testing/helpers";
import { AFTER_CLOSE_MS, AFTER_WORDS_MS, ASK_TO_REPEAT, WITHOUT_WORDS_MS } from "./silence-guard";
import { failureTone } from "./transport";

const { app, owner } = openTestDbs();
let harness: SessionHarness | undefined;

afterEach(async () => {
  await harness?.approvals.close();
  harness = undefined;
});
afterAll(async () => {
  await app.close();
  await owner.close();
});

async function scene(label: string, agent: AgentOptions, manual?: ManualEngine, direction: "inbound" | "outbound" = "inbound") {
  const organizationId = await createOrganization(app, label);
  const agentId = await createAgent(app, organizationId, agent);
  // Um teste pode montar mais de uma cena: a escuta de aprovações da anterior não fica aberta.
  await harness?.approvals.close();
  harness = await sessionHarness(app, manual ? [manual.engine] : [pricedSimulatedEngine(60)]);
  const callId = await createCall(app, organizationId, agentId, harness.clock.now(), direction);
  const transport = manualTransport();
  const start = (): CallSession => startCallSession((harness as SessionHarness).deps, { organizationId, callId, agentId, transport });
  return { organizationId, agentId, callId, transport, start, harness };
}

const summaries = async (organizationId: string) => (await tasksOf(app, organizationId)).filter((task) => task.kind === "summarize_call");

describe("tenant billing suspension", () => {
  it("refuses audio before connecting an engine, records why and sends a failure signal", async () => {
    const manual = manualEngine();
    const s = await scene("suspended tenant", { engine: manual.engine.id }, manual);
    await withSystem(app, (q) => q.exec("insert into tenant_profiles (organization_id, status, created_at, updated_at) values ($1, 'suspended', $2, $2)", [s.organizationId, s.harness.clock.now()]));
    expect(await s.start().done).toMatchObject({ status: "refused", endReason: "tenant_suspended", costCents: 0 });
    expect(await eventsOf(app, s.callId)).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "call_refused", payload: { reason: "tenant_suspended" } })]));
  });
});

describe("motor que cai no meio da chamada (Review Focus 1)", { timeout: 120_000 }, () => {
  const script: SimulatedScript = [{ say: "Só um momento." }, { fail: "OpenAI Realtime: a conexão caiu (código 1006)" }];

  it("com número de transferência: evento engine_failed, aviso no painel, sinal para quem está na linha e transferência", async () => {
    const { organizationId, callId, transport, start } = await scene("engine-fail-transfer", { script, greeting: "Bom dia.", transferTo: "+5531988887777" });
    expect(await start().done).toEqual({ status: "transferred", endReason: "engine_failed", costCents: expect.any(Number) });

    const events = await eventsOf(app, callId);
    expect(events.map((event) => event.kind)).toEqual([
      "call_started", "call_answered", "recording_notice", "transcript_agent", "transcript_agent", "engine_failed", "transfer_started", "call_ended", "task_queued",
    ]);
    expect(events[5]?.payload).toEqual({ engine: "simulated", error: "OpenAI Realtime: a conexão caiu (código 1006)" });
    expect(events[6]?.payload).toEqual({ to: "+5531988887777", reason: "engine_failed" });
    expect(await callOf(app, callId)).toMatchObject({ status: "transferred", end_reason: "engine_failed" });

    // Quem está na linha não fica em silêncio: ouve o sinal de falha e é transferido.
    expect(transport.transferredTo).toBe("+5531988887777");
    expect(transport.hangups).toBe(0);
    const spoken = transport.sentBytes - failureTone().length;
    expect(spoken).toBeGreaterThan(0);
    expect(spoken % 320).toBe(0);

    const notices = await notificationsOf(app, organizationId);
    expect(notices).toMatchObject([{ channel: "panel", call_id: callId }]);
    expect(notices[0]?.body).toMatch(/motor de voz .* caiu no meio de uma ligação.*transferida para \+5531988887777/);
    expect(await summaries(organizationId)).toHaveLength(1);
  });

  it("sem número de transferência: mesmo rastro, sinal e desligamento; a chamada termina como falha", async () => {
    const { organizationId, callId, transport, start } = await scene("engine-fail-hangup", { script });
    expect(await start().done).toMatchObject({ status: "failed", endReason: "engine_failed" });

    expect(await kindsOf(app, callId)).toEqual(["call_started", "call_answered", "recording_notice", "transcript_agent", "transcript_agent", "engine_failed", "call_ended", "task_queued"]);
    expect(await callOf(app, callId)).toMatchObject({ status: "failed", end_reason: "engine_failed", ended_at: expect.any(Date) });
    expect(transport.transferredTo).toBeNull();
    expect(transport.hangups).toBe(1);
    expect(transport.sentBytes).toBeGreaterThanOrEqual(failureTone().length);
    expect((await notificationsOf(app, organizationId))[0]?.body).toMatch(/A ligação foi encerrada, porque o agente não tem número de transferência/);
  });

  it("erro do motor que não fecha a sessão não derruba a chamada", async () => {
    const manual = manualEngine({ keyless: true });
    const { callId, transport, start } = await scene("engine-error-only", { engine: "manual" }, manual);
    const session = start();
    await waitFor(async () => (await kindsOf(app, callId)).includes("call_answered"), "the call to be answered");
    manual.emit("error", new Error("resposta recusada pelo provedor"));
    manual.emit("transcript", { speaker: "agent", text: "Continuo aqui." });
    await waitFor(async () => (await kindsOf(app, callId)).includes("transcript_agent"), "the transcript");
    expect(await kindsOf(app, callId)).not.toContain("engine_failed");
    expect((await callOf(app, callId)).status).toBe("in_progress");

    transport.callerHangup();
    expect(await session.done).toMatchObject({ status: "completed", endReason: "caller_hangup" });
    expect(transport.closes).toBe(1);
    expect(transport.hangups).toBe(0);
  });
});

describe("motor sem chave ao atender (Review Focus 2)", { timeout: 120_000 }, () => {
  async function refused(label: string, manual: ManualEngine, setup: (organizationId: string) => Promise<void> = async () => undefined) {
    const made = await scene(label, { engine: "manual", greeting: "Bom dia.", transferTo: "+5531988887777" }, manual);
    await setup(made.organizationId);
    expect(await made.start().done).toEqual({ status: "refused", endReason: "engine_not_configured", costCents: 0 });
    return made;
  }

  it("chave ausente: a chamada não fica muda; call_refused com o motivo, aviso dizendo o que configurar, sinal e desligamento", async () => {
    const manual = manualEngine();
    const { organizationId, callId, transport } = await refused("engine-no-key", manual);

    const events = await eventsOf(app, callId);
    expect(events.map((event) => event.kind)).toEqual(["call_started", "call_refused", "call_ended", "task_queued"]);
    expect(events[1]?.payload).toEqual({ reason: "engine_not_configured", engine: "manual", detail: "no API key is saved for this voice engine" });
    expect(await callOf(app, callId)).toMatchObject({ status: "refused", end_reason: "engine_not_configured", answered_at: null, ended_at: expect.any(Date) });
    // O motor nem foi chamado, e quem ligou ouviu o sinal antes de a ligação cair.
    expect(manual.configs).toEqual([]);
    expect(transport.sentBytes).toBe(failureTone().length);
    expect(transport.hangups).toBe(1);
    expect(transport.transferredTo).toBeNull();

    const notices = await notificationsOf(app, organizationId);
    expect(notices).toMatchObject([{ channel: "panel", call_id: callId }]);
    expect(notices[0]?.body).toMatch(/recusada.*Motor de teste.*no API key is saved.*Cadastre ou corrija a chave em Configurações/);
    expect(await ledgerOf(app, callId)).toEqual([]);
    expect(await summaries(organizationId)).toHaveLength(1);
  });

  it("chave que não decifra (cifrada com outra chave mestra): recusa do mesmo jeito, sem vazar o valor", async () => {
    const manual = manualEngine();
    const { callId } = await refused("engine-bad-cipher", manual, (organizationId) =>
      putSetting(app, organizationId, "engine.manual.api_key", encryptSecret("sk-segredo-123", Buffer.alloc(32, 7))),
    );
    const refusal = (await eventsOf(app, callId))[1];
    expect(refusal?.payload).toMatchObject({ reason: "engine_not_configured", detail: expect.stringContaining("cannot be read") });
    expect(JSON.stringify(await eventsOf(app, callId))).not.toContain("sk-segredo-123");
    expect(manual.configs).toEqual([]);
  });

  it("chave inválida (o provedor recusa a sessão): recusa com o que o provedor disse", async () => {
    const manual = manualEngine({ connectError: "OpenAI Realtime: não foi possível conectar (código 401)" });
    const { callId, transport } = await refused("engine-invalid-key", manual, (organizationId) =>
      putSetting(app, organizationId, "engine.manual.api_key", encryptSecret("sk-errada", secretKey)),
    );
    expect(manual.keys).toEqual(["sk-errada"]);
    expect((await eventsOf(app, callId))[1]?.payload).toMatchObject({ reason: "engine_not_configured", detail: expect.stringContaining("código 401") });
    expect(transport.hangups).toBe(1);
  });

  it("motor que não existe nesta instalação: recusa", async () => {
    const { callId } = await refused("engine-unknown", manualEngine({ id: "outro" }));
    expect((await eventsOf(app, callId))[1]?.payload).toMatchObject({ detail: 'the voice engine "manual" is not installed' });
  });

  it("com a chave cadastrada, o motor recebe a chave decifrada, as instruções, a voz, o idioma e as ferramentas do agente", async () => {
    const manual = manualEngine();
    const made = await scene("engine-with-key", { engine: "manual", instructions: "Você atende a clínica.", greeting: "Bom dia.", tools: ["end_call", "notify_human", "nao_existe"] }, manual);
    await putSetting(app, made.organizationId, "engine.manual.api_key", encryptSecret("sk-certa", secretKey));
    const session = made.start();
    await waitFor(async () => (await kindsOf(app, made.callId)).includes("call_answered"), "the call to be answered");
    expect(manual.keys).toEqual(["sk-certa"]);
    expect(manual.configs).toMatchObject([{ instructions: expect.stringMatching(/^Você atende a clínica\.\n\nAgora, nesta ligação, é sexta-feira, 10 de maio de 2030 às 09:00 \(fuso America\/Sao_Paulo\)/), greeting: `${DEFAULT_RECORDING_NOTICE} Bom dia.`, language: "pt-BR" }]);
    expect(manual.configs[0]?.tools.map((tool) => tool.name)).toEqual(["end_call", "notify_human"]);
    expect(made.harness.logs.some((entry) => entry.message.includes("not installed") && entry.fields?.tool === "nao_existe")).toBe(true);

    // O áudio corre nos dois sentidos, e a interrupção descarta a fala pendente.
    made.transport.callerAudio(60);
    manual.emit("audio", Buffer.alloc(640));
    manual.emit("interrupted");
    expect([manual.audioBytes, made.transport.sentBytes, made.transport.cleared]).toEqual([960, 640, 1]);

    // Ferramenta que o agente não tem habilitada: o modelo é avisado e fica o rastro.
    manual.emit("toolCall", { id: "t1", name: "transfer_to_human", args: {} });
    await waitFor(() => manual.toolResults.length === 1, "the tool result");
    expect(manual.toolResults[0]).toMatchObject({ id: "t1", result: { ok: false } });
    expect((await eventsOf(app, made.callId)).slice(-2)).toMatchObject([
      { kind: "tool_called", payload: { name: "transfer_to_human" } },
      { kind: "tool_result", payload: { name: "transfer_to_human", ok: false } },
    ]);
    made.transport.callerHangup();
    await session.done;
    expect(manual.closed).toBe(1);
  });

  it("ferramentas de agenda sem cliente não chegam ao motor, mesmo marcadas; com o cliente, chegam e respondem", async () => {
    const agenda = ["agenda_horarios_livres", "agenda_marcar", "agenda_remarcar"];
    const unwired = manualEngine({ keyless: true });
    const without = await scene("agenda-unwired", { engine: "manual", tools: [...agenda, "notify_human"] }, unwired);
    const first = without.start();
    await waitFor(() => unwired.configs.length === 1, "the engine to connect");
    expect(unwired.configs[0]?.tools.map((tool) => tool.name)).toEqual(["notify_human"]);
    without.transport.callerHangup();
    await first.done;

    const crm = crmSimulado();
    const wired = manualEngine({ keyless: true });
    const made = await scene("agenda-wired", { engine: "manual", tools: [...agenda, "notify_human"] }, wired);
    for (const tool of [createAgendaHorariosLivres({ agenda: crm }), createAgendaMarcar({ agenda: crm }), createAgendaRemarcar({ agenda: crm })]) made.harness.deps.tools.set(tool.name, tool);
    const session = made.start();
    await waitFor(() => wired.configs.length === 1, "the engine to connect");
    expect(wired.configs[0]?.tools.map((tool) => tool.name)).toEqual([...agenda, "notify_human"]);
    wired.emit("toolCall", { id: "t1", name: "agenda_horarios_livres", args: { service_type: "Consulta" } });
    await waitFor(() => wired.toolResults.length === 1, "the tool result");
    expect(wired.toolResults[0]?.result).toMatchObject({ ok: true, data: { timezone: "America/Sao_Paulo" } });
    expect(crm.pedidos.horarios).toHaveLength(1);
    made.transport.callerHangup();
    await session.done;
  });

  it("a conversa chega ao log da trava ANTES da ferramenta: agenda_marcar só grava com a leitura do agente e o sim da pessoa já entregues pelo motor (achado 5 da revisão)", async () => {
    // O fuso vem do conector, então a trava confere a hora sem consulta prévia de horários.
    const crm = Object.assign(crmSimulado(), { timezone: "America/Sao_Paulo" });
    const manual = manualEngine({ keyless: true });
    const made = await scene("agenda-conversation-order", { engine: "manual", tools: ["agenda_marcar"] }, manual);
    made.harness.deps.tools.set("agenda_marcar", createAgendaMarcar({ agenda: crm }));
    const session = made.start();
    await waitFor(() => manual.configs.length === 1, "the engine to connect");
    const marcar = { service_type: "Consulta", starts_at: "2099-03-10T09:00:00-03:00", confirmed: true };

    // 1) A leitura do agente foi entregue, mas o sim da pessoa ainda não (a transcrição de entrada dos motores diretos é assíncrona):
    //    a trava recusa, nada é gravado, e o resultado volta ao modelo para ele perguntar de novo.
    manual.emit("transcript", { speaker: "agent", text: "Tenho terça às 9h. Posso marcar?" });
    manual.emit("toolCall", { id: "t1", name: "agenda_marcar", args: marcar });
    await waitFor(() => manual.toolResults.length === 1, "the first tool result");
    expect(manual.toolResults[0]?.result).toMatchObject({ ok: false, noEffect: true });
    expect(crm.pedidos.marcacoes).toEqual([]);

    // 2) O sim chega ao log (o evento `transcript` do motor) e a ferramenta é chamada de novo: agora grava.
    manual.emit("transcript", { speaker: "user", text: "Sim, pode marcar." });
    manual.emit("toolCall", { id: "t2", name: "agenda_marcar", args: marcar });
    await waitFor(() => manual.toolResults.length === 2, "the second tool result");
    expect(manual.toolResults[1]?.result).toMatchObject({ ok: true });
    expect(crm.pedidos.marcacoes).toHaveLength(1);

    // 3) A linha do tempo mostra a ordem: leitura do agente, ferramenta recusada, sim da pessoa, ferramenta que gravou.
    const kinds = (await eventsOf(app, made.callId)).map((event) => event.kind).filter((kind) => ["transcript_agent", "transcript_user", "tool_called", "tool_result"].includes(kind));
    expect(kinds).toEqual(["transcript_agent", "tool_called", "tool_result", "transcript_user", "tool_called", "tool_result"]);
    made.transport.callerHangup();
    await session.done;
  });

  it("o vocabulário do agente chega ao motor; sem termos, chega a lista vazia", async () => {
    const manual = manualEngine({ keyless: true });
    const made = await scene("engine-vocabulary", { engine: "manual", vocabulary: ["Melgaço", "Ozavo"] }, manual);
    const session = made.start();
    await waitFor(() => manual.configs.length === 1, "the engine to connect");
    expect(manual.configs[0]?.vocabulary).toEqual(["Melgaço", "Ozavo"]);
    made.transport.callerHangup();
    await session.done;

    const plain = manualEngine({ keyless: true });
    const without = await scene("engine-no-vocabulary", { engine: "manual" }, plain);
    const second = without.start();
    await waitFor(() => plain.configs.length === 1, "the engine to connect");
    expect(plain.configs[0]?.vocabulary).toEqual([]);
    without.transport.callerHangup();
    await second.done;
  });

  it("o ambiente do agente chega ao motor; sem escolha, chega normal", async () => {
    const manual = manualEngine({ keyless: true });
    const made = await scene("engine-noisy", { engine: "manual", listeningEnvironment: "noisy" }, manual);
    const session = made.start();
    await waitFor(() => manual.configs.length === 1, "the engine to connect");
    expect(manual.configs[0]?.listeningEnvironment).toBe("noisy");
    made.transport.callerHangup();
    await session.done;

    const plain = manualEngine({ keyless: true });
    const without = await scene("engine-normal", { engine: "manual" }, plain);
    const second = without.start();
    await waitFor(() => plain.configs.length === 1, "the engine to connect");
    expect(plain.configs[0]?.listeningEnvironment).toBe("normal");
    without.transport.callerHangup();
    await second.done;
  });

  it("os ajustes de latência do agente chegam ao motor: ligados por padrão, desligados quando o operador desliga (ADR 0023)", async () => {
    const manual = manualEngine({ keyless: true });
    const made = await scene("engine-latency-off", { engine: "manual", latencyBridge: false, latencySpeculation: false }, manual);
    const session = made.start();
    await waitFor(() => manual.configs.length === 1, "the engine to connect");
    expect(manual.configs[0]?.latency).toEqual({ bridge: false, speculation: false });
    made.transport.callerHangup();
    await session.done;

    const plain = manualEngine({ keyless: true });
    const without = await scene("engine-latency-default", { engine: "manual" }, plain);
    const second = without.start();
    await waitFor(() => plain.configs.length === 1, "the engine to connect");
    expect(plain.configs[0]?.latency).toEqual({ bridge: true, speculation: true });
    without.transport.callerHangup();
    await second.done;
  });

  it("o perfil do modelo do agente chega ao motor; sem escolha, chega o padrão A (decisão do dono, 18/11)", async () => {
    const manual = manualEngine({ keyless: true });
    const made = await scene("engine-llm-profile", { engine: "manual", llmProfile: "b" }, manual);
    const session = made.start();
    await waitFor(() => manual.configs.length === 1, "the engine to connect");
    expect(manual.configs[0]?.llmProfile).toBe("b");
    made.transport.callerHangup();
    await session.done;

    const plain = manualEngine({ keyless: true });
    const without = await scene("engine-llm-profile-default", { engine: "manual" }, plain);
    const second = without.start();
    await waitFor(() => plain.configs.length === 1, "the engine to connect");
    expect(plain.configs[0]?.llmProfile).toBe("a");
    without.transport.callerHangup();
    await second.done;
  });

  it("a lista agrupada por dia só liga no perfil B: o perfil do agente decide o que a ferramenta devolve", async () => {
    const pedido = { service_type: "Consulta", from: "2099-03-10T00:00:00-03:00", to: "2099-03-11T00:00:00-03:00" };
    const horarios = async (label: string, llmProfile: "a" | "b" | "c"): Promise<string> => {
      const manual = manualEngine({ keyless: true });
      const made = await scene(label, { engine: "manual", tools: ["agenda_horarios_livres"], llmProfile }, manual);
      made.harness.deps.tools.set("agenda_horarios_livres", createAgendaHorariosLivres({ agenda: crmSimulado() }));
      const session = made.start();
      await waitFor(() => manual.configs.length === 1, "the engine to connect");
      manual.emit("toolCall", { id: "t1", name: "agenda_horarios_livres", args: pedido });
      await waitFor(() => manual.toolResults.length === 1, "the tool result");
      made.transport.callerHangup();
      await session.done;
      return (manual.toolResults[0]?.result as { message: string }).message;
    };
    expect(await horarios("slots-profile-a", "a")).not.toContain("por dia");
    expect(await horarios("slots-profile-c", "c")).not.toContain("por dia");
    expect(await horarios("slots-profile-b", "b")).toContain("Todos os horários livres, por dia:");
  });

  it("cancelar só vale para o id marcado na ligação ou informado em request_context.appointmentIds; nega por padrão", async () => {
    const crm = Object.assign(crmSimulado(), { timezone: "America/Sao_Paulo" });
    for (const id of ["apt-informado", "apt-de-outra-pessoa"]) crm.compromissos.set(id, { id, startsAt: "2099-03-10T10:00:00-03:00" });
    const manual = manualEngine({ keyless: true });
    const made = await scene("appointment-ids", { engine: "manual", tools: ["agenda_cancelar"] }, manual, "outbound");
    made.harness.deps.tools.set("agenda_cancelar", createAgendaCancelar({ agenda: crm }));
    await withSystem(app, (q) => q.exec("update calls set request_context = $1::jsonb where id = $2", [JSON.stringify({ appointmentIds: ["apt-informado"] }), made.callId]));
    const session = made.start();
    await waitFor(() => manual.configs.length === 1, "the engine to connect");
    manual.emit("transcript", { speaker: "agent", text: "Confirmo: cancelar a consulta de terça às 10h. Pode confirmar?" });
    manual.emit("transcript", { speaker: "user", text: "Sim" });
    const cancelar = (id: string) => ({ appointment_id: id, appointment_starts_at: "2099-03-10T10:00:00-03:00", confirmed: true });

    manual.emit("toolCall", { id: "t1", name: "agenda_cancelar", args: cancelar("apt-de-outra-pessoa") });
    await waitFor(() => manual.toolResults.length === 1, "the first result");
    expect(manual.toolResults[0]?.result).toMatchObject({ ok: false, noEffect: true });
    expect(crm.pedidos.cancelamentos).toEqual([]);

    manual.emit("toolCall", { id: "t2", name: "agenda_cancelar", args: cancelar("apt-informado") });
    await waitFor(() => manual.toolResults.length === 2, "the second result");
    expect(manual.toolResults[1]?.result).toMatchObject({ ok: true });
    expect(crm.pedidos.cancelamentos).toHaveLength(1);
    made.transport.callerHangup();
    await session.done;
  });

  it("a fonte de compromissos por telefone (ponto de extensão da opção a) vale quando existe, e a falha dela não derruba a ligação", async () => {
    const crm = Object.assign(crmSimulado(), { timezone: "America/Sao_Paulo" });
    crm.compromissos.set("apt-da-pessoa", { id: "apt-da-pessoa", startsAt: "2099-03-10T10:00:00-03:00" });
    const run = async (label: string, source: { appointmentsOf(phone: string): Promise<readonly string[]> }) => {
      const manual = manualEngine({ keyless: true });
      const made = await scene(label, { engine: "manual", tools: ["agenda_cancelar"] }, manual);
      made.harness.deps.tools.set("agenda_cancelar", createAgendaCancelar({ agenda: crm }));
      made.harness.deps.callerAppointments = source;
      await withSystem(app, (q) => q.exec("update calls set from_e164 = '+5531999990000' where id = $1", [made.callId]));
      const session = made.start();
      await waitFor(() => manual.configs.length === 1, "the engine to connect");
      manual.emit("transcript", { speaker: "agent", text: "Confirmo: cancelar a consulta de terça às 10h. Pode confirmar?" });
      manual.emit("transcript", { speaker: "user", text: "Sim" });
      manual.emit("toolCall", { id: "t1", name: "agenda_cancelar", args: { appointment_id: "apt-da-pessoa", appointment_starts_at: "2099-03-10T10:00:00-03:00", confirmed: true } });
      await waitFor(() => manual.toolResults.length === 1, "the result");
      made.transport.callerHangup();
      await session.done;
      return manual.toolResults[0]?.result;
    };
    expect(await run("lookup-ok", { appointmentsOf: async (phone) => (phone === "+5531999990000" ? ["apt-da-pessoa"] : []) })).toMatchObject({ ok: true });
    expect(await run("lookup-fails", { appointmentsOf: async () => { throw new Error("conector fora do ar"); } })).toMatchObject({ ok: false, noEffect: true });
  });

  it("cada chamada ao modelo emite llm_call na linha do tempo, com os números e sem texto", async () => {
    const manual = manualEngine({ keyless: true });
    const { callId, start } = await scene("llm-call-event", { engine: "manual" }, manual);
    const session = start();
    await waitFor(async () => (await kindsOf(app, callId)).includes("call_answered"), "the call to be answered");
    manual.emit("llmCall", { model: "anthropic/claude-haiku-5.5", provider: "Claude Platform on AWS", finishReason: "length", reasoningTokens: 980, promptTokens: 900, cachedTokens: 700, cacheWriteTokens: 100, completionTokens: 1024 });
    await waitFor(async () => (await kindsOf(app, callId)).includes("llm_call"), "the llm call to be recorded");
    expect((await eventsOf(app, callId)).find((event) => event.kind === "llm_call")?.payload).toEqual({
      model: "anthropic/claude-haiku-5.5", provider: "Claude Platform on AWS", finishReason: "length", reasoningTokens: 980, promptTokens: 900, cachedTokens: 700, cacheWriteTokens: 100, completionTokens: 1024,
    });
    session.stop("caller_hangup");
    await session.done;
  });

  it("na ligação feita pelo agente a saudação não é falada: quem atende fala primeiro", async () => {
    const manual = manualEngine({ keyless: true });
    const made = await scene("engine-outbound", { engine: "manual", greeting: "Bom dia." }, manual, "outbound");
    const session = made.start();
    await waitFor(() => manual.configs.length === 1, "the engine to connect");
    expect(manual.configs[0]?.greeting).toBeUndefined();
    // Sem saudação, o aviso sai assim que a pessoa atende.
    await waitFor(async () => (await kindsOf(app, made.callId)).includes("recording_notice"), "the notice event");
    expect(manual.said).toEqual([DEFAULT_RECORDING_NOTICE]);
    made.transport.callerHangup();
    await session.done;
    expect((await eventsOf(app, made.callId))[0]?.payload).toMatchObject({ direction: "outbound" });
  });
});

describe("provedor de IA que não responde", { timeout: 120_000 }, () => {
  it("connect que nunca volta: no prazo a chamada é recusada com evento, aviso de painel e sinal para quem está na linha", async () => {
    const manual = manualEngine({ keyless: true, connectHangs: true });
    const { organizationId, callId, transport, start, harness } = await scene("engine-hangs", { engine: "manual", greeting: "Bom dia.", transferTo: "+5531988887777" }, manual);
    const session = start();
    await waitFor(() => harness.timers.held().includes(15_000), "the connect deadline");
    expect(await kindsOf(app, callId)).toEqual(["call_started"]);

    expect(harness.timers.fire(15_000)).toBe(1);
    expect(await session.done).toEqual({ status: "refused", endReason: "engine_not_responding", costCents: 0 });
    const events = await eventsOf(app, callId);
    expect(events.map((event) => event.kind)).toEqual(["call_started", "call_refused", "call_ended", "task_queued"]);
    expect(events[1]?.payload).toEqual({ reason: "engine_not_responding", engine: "manual", detail: expect.stringContaining("did not answer in 15 s") });
    expect(await callOf(app, callId)).toMatchObject({ status: "refused", end_reason: "engine_not_responding" });
    expect(transport.sentBytes).toBe(failureTone().length);
    expect(transport.hangups).toBe(1);
    expect((await notificationsOf(app, organizationId))[0]?.body).toMatch(/provedor do motor de voz Motor de teste não respondeu/);
    expect(harness.timers.held()).toEqual([]);
  });

  it("prazo do próprio motor (EngineTimeoutError): mesma recusa, com o que o motor disse", async () => {
    const manual = manualEngine({ keyless: true, connectError: new EngineTimeoutError("Gemini Live: o provedor não confirmou a sessão em 10 s") });
    const { callId, transport, start, harness } = await scene("engine-timeout", { engine: "manual" }, manual);
    expect(await start().done).toMatchObject({ status: "refused", endReason: "engine_not_responding" });
    expect((await eventsOf(app, callId))[1]?.payload).toMatchObject({ reason: "engine_not_responding", detail: expect.stringContaining("não confirmou a sessão em 10 s") });
    expect(transport.sentBytes).toBe(failureTone().length);
    // O prazo da conversa foi cancelado: nada fica armado.
    expect(harness.timers.held()).toEqual([]);
  });
});

describe("aviso de gravação", { timeout: 120_000 }, () => {
  const OPERATOR_TEXT = "Esta ligação pode ser gravada para a sua segurança.";
  async function answered(label: string, setting?: unknown) {
    const manual = manualEngine({ keyless: true });
    const made = await scene(label, { engine: "manual", greeting: "Clínica Bem Viver, bom dia." }, manual);
    if (setting !== undefined) await putSetting(app, made.organizationId, "recording_notice.text", setting, false);
    const session = made.start();
    await waitFor(async () => (await kindsOf(app, made.callId)).includes("recording_notice"), "the notice event");
    manual.emit("transcript", { speaker: "agent", text: manual.configs[0]?.greeting ?? "" });
    await waitFor(async () => (await kindsOf(app, made.callId)).includes("transcript_agent"), "the opening transcript");
    made.transport.callerHangup();
    await session.done;
    return { manual, events: await eventsOf(app, made.callId) };
  }

  it("instalação sem ajuste: fala o texto padrão, antes da saudação, e o evento vem entre o atendimento e a primeira fala", async () => {
    const { manual, events } = await answered("notice-default");
    expect(manual.configs[0]?.greeting).toBe(`${DEFAULT_RECORDING_NOTICE} Clínica Bem Viver, bom dia.`);
    expect(manual.said).toEqual([]);
    expect(events.slice(0, 4).map((event) => event.kind)).toEqual(["call_started", "call_answered", "recording_notice", "transcript_agent"]);
    expect(events[2]?.payload).toEqual({ text: DEFAULT_RECORDING_NOTICE });
    expect(DEFAULT_RECORDING_NOTICE).toBe("Esta ligação é atendida por uma assistente virtual e a conversa fica registrada.");
  });

  it("o texto do operador substitui o padrão", async () => {
    const { manual, events } = await answered("notice-operator", `  ${OPERATOR_TEXT}  `);
    expect(manual.configs[0]?.greeting).toBe(`${OPERATOR_TEXT} Clínica Bem Viver, bom dia.`);
    expect(events[2]).toEqual({ kind: "recording_notice", payload: { text: OPERATOR_TEXT } });
  });

  it("texto em branco, ou que não é texto, volta ao padrão: o aviso nunca falta", async () => {
    for (const [index, blank] of ["", "   ", null, 42].entries()) {
      const { manual, events } = await answered(`notice-blank-${index}`, blank);
      expect(manual.configs[0]?.greeting, JSON.stringify(blank)).toBe(`${DEFAULT_RECORDING_NOTICE} Clínica Bem Viver, bom dia.`);
      expect(events[2]).toEqual({ kind: "recording_notice", payload: { text: DEFAULT_RECORDING_NOTICE } });
    }
  });

  it("agente sem saudação: a abertura é só o aviso", async () => {
    const manual = manualEngine({ keyless: true });
    const made = await scene("notice-no-greeting", { engine: "manual" }, manual);
    const session = made.start();
    await waitFor(() => manual.configs.length === 1, "the engine to connect");
    expect(manual.configs[0]?.greeting).toBe(DEFAULT_RECORDING_NOTICE);
    made.transport.callerHangup();
    await session.done;
  });

  it("chamada de saída também avisa: sem saudação, o aviso sai por say assim que a pessoa atende", async () => {
    const manual = manualEngine({ keyless: true });
    const made = await scene("notice-outbound", { engine: "manual", greeting: "Bom dia." }, manual, "outbound");
    await putSetting(app, made.organizationId, "recording_notice.text", OPERATOR_TEXT, false);
    const session = made.start();
    await waitFor(async () => (await kindsOf(app, made.callId)).includes("recording_notice"), "the notice event");
    expect(manual.configs[0]?.greeting).toBeUndefined();
    expect(manual.said).toEqual([OPERATOR_TEXT]);
    made.transport.callerHangup();
    await session.done;
    expect((await eventsOf(app, made.callId)).slice(0, 3).map((event) => event.kind)).toEqual(["call_started", "call_answered", "recording_notice"]);
  });
});

describe("gravação do áudio, por organização (registro 0016)", { timeout: 120_000 }, () => {
  /** Uma chamada curta com fala dos dois lados, e onde a gravação dela ficaria. */
  async function talk(label: string, recording?: unknown, minFreeBytes?: number) {
    const dir = await mkdtemp(path.join(tmpdir(), "ozavo-recordings-"));
    const manual = manualEngine({ keyless: true });
    const made = await scene(label, { engine: "manual", greeting: "Bom dia." }, manual);
    if (recording !== undefined) await putSetting(app, made.organizationId, "calls.recording_enabled", recording, false);
    const session = startCallSession({ ...made.harness.deps, recordingsDir: dir, recordingMinFreeBytes: minFreeBytes }, { organizationId: made.organizationId, callId: made.callId, agentId: made.agentId, transport: made.transport });
    await waitFor(async () => (await kindsOf(app, made.callId)).includes("recording_notice"), "the notice event");
    made.transport.callerAudio(200);
    manual.emit("audio", Buffer.alloc(320, 1));
    made.transport.callerHangup();
    await session.done;
    return { dir, callId: made.callId, file: recordingPath(dir, made.organizationId, made.callId), cleanup: () => rm(dir, { recursive: true, force: true }) };
  }

  it("desligada de fábrica: sem a chave, ou com outro valor que não true, nada é gravado", async () => {
    for (const [index, value] of [undefined, false, "true", 1].entries()) {
      const { dir, cleanup } = await talk(`recording-off-${index}`, value);
      expect(await readdir(dir), JSON.stringify(value)).toEqual([]);
      await cleanup();
    }
  });

  it("ligada na organização: a chamada vira um WAV estéreo na pasta dela", async () => {
    const { file, callId, cleanup } = await talk("recording-on", true);
    const wav = await readRecording(file, secretKey);
    expect(wav.subarray(0, 4).toString()).toBe("RIFF");
    expect(wav.readUInt16LE(22)).toBe(2);
    expect(wav.readUInt32LE(40)).toBe(wav.length - 44);
    expect(await readdir(path.dirname(file))).toEqual([path.basename(file)]); // sem .part
    expect(await kindsOf(app, callId)).not.toContain("recording_skipped");
    expect(await kindsOf(app, callId)).not.toContain("recording_failed");
    await cleanup();
  });

  it("quem ligou desliga com fala na fila: o que não tocou não entra na gravação (issue #109)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "ozavo-recordings-"));
    const manual = manualEngine({ keyless: true });
    const made = await scene("recording-cut-at-end", { engine: "manual", greeting: "Bom dia." }, manual);
    await putSetting(app, made.organizationId, "calls.recording_enabled", true, false);
    const session = startCallSession({ ...made.harness.deps, recordingsDir: dir }, { organizationId: made.organizationId, callId: made.callId, agentId: made.agentId, transport: made.transport });
    await waitFor(async () => (await kindsOf(app, made.callId)).includes("recording_notice"), "the notice event");
    // O motor manda 20 s de fala de uma vez, mais rápido que o tempo real; a ligação cai aos 5 s.
    manual.emit("audio", Buffer.alloc(20 * 8000 * 2, 1));
    made.harness.clock.advance(5000);
    made.transport.callerHangup();
    await session.done;
    const wav = await readRecording(recordingPath(dir, made.organizationId, made.callId), secretKey);
    const seconds = wav.readUInt32LE(40) / (8000 * 2 * 2); // PCM16 estéreo a 8 kHz
    expect(seconds).toBeGreaterThan(4.5);
    expect(seconds).toBeLessThan(5.5);
    await rm(dir, { recursive: true, force: true });
  });

  it("o agente encerra com fala na fila: a gravação guarda a fala inteira, que o transporte toca antes de desligar", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "ozavo-recordings-"));
    const manual = manualEngine({ keyless: true });
    const made = await scene("recording-agent-ends", { engine: "manual", greeting: "Bom dia.", tools: ["end_call"] }, manual);
    await putSetting(app, made.organizationId, "calls.recording_enabled", true, false);
    const session = startCallSession({ ...made.harness.deps, recordingsDir: dir }, { organizationId: made.organizationId, callId: made.callId, agentId: made.agentId, transport: made.transport });
    await waitFor(async () => (await kindsOf(app, made.callId)).includes("recording_notice"), "the notice event");
    // 20 s de despedida de uma vez; o relógio anda 5 s e a ligação é encerrada pelo agente.
    manual.emit("audio", Buffer.alloc(20 * 8000 * 2, 1));
    manual.emit("toolCall", { id: "t1", name: "end_call", args: { reason: "Fim.", farewell: "Até logo." } });
    await waitFor(() => manual.toolResults.length === 1, "the tool result");
    made.harness.clock.advance(5000);
    made.harness.timers.fire(6000);
    await session.done;
    const wav = await readRecording(recordingPath(dir, made.organizationId, made.callId), secretKey);
    expect(wav.readUInt32LE(40) / (8000 * 2 * 2)).toBeGreaterThan(19.5);
    await rm(dir, { recursive: true, force: true });
  });

  it("o disco enche no meio da chamada: recording_failed na hora, a chamada segue e não sobra arquivo (issue #103)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "ozavo-recordings-"));
    const manual = manualEngine({ keyless: true });
    const made = await scene("recording-fails-midway", { engine: "manual", greeting: "Bom dia." }, manual);
    await putSetting(app, made.organizationId, "calls.recording_enabled", true, false);
    const session = startCallSession({ ...made.harness.deps, recordingsDir: dir }, { organizationId: made.organizationId, callId: made.callId, agentId: made.agentId, transport: made.transport });
    await waitFor(async () => (await kindsOf(app, made.callId)).includes("recording_notice"), "the notice event");

    // O `write` de todo arquivo de `fs/promises` passa a falhar como disco cheio.
    const probe = await open(path.join(dir, "probe"), "w");
    const write = vi.spyOn(Object.getPrototypeOf(probe) as { write: () => Promise<unknown> }, "write");
    await probe.close();
    await rm(path.join(dir, "probe"));
    write.mockRejectedValue(Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" }));
    try {
      for (let second = 0; second < 3; second += 1) {
        made.harness.clock.advance(1000);
        made.transport.callerAudio(1000);
      }
      await waitFor(async () => (await kindsOf(app, made.callId)).includes("recording_failed"), "the recording failure event");
      // A chamada segue: a fala de quem ligou ainda chega ao motor, e o agente ainda responde.
      const heard = manual.audioBytes;
      made.transport.callerAudio(200);
      expect(manual.audioBytes).toBeGreaterThan(heard);
      manual.emit("audio", Buffer.alloc(320, 1));
      expect(made.transport.sentBytes).toBeGreaterThan(0);
      expect((await callOf(app, made.callId)).status).toBe("in_progress");
      made.transport.callerHangup();
      await session.done;
    } finally {
      write.mockRestore();
    }

    const events = await eventsOf(app, made.callId);
    const kinds = events.map((event) => event.kind);
    expect(events.find((event) => event.kind === "recording_failed")?.payload).toEqual({ reason: "disk_full", error: "ENOSPC: no space left on device, write" });
    expect(kinds.filter((kind) => kind === "recording_failed")).toHaveLength(1);
    expect(kinds.indexOf("recording_failed")).toBeLessThan(kinds.indexOf("call_ended")); // gravado na hora, não no fim
    expect(await callOf(app, made.callId)).toMatchObject({ status: "completed", end_reason: "caller_hangup" });
    expect(await readdir(path.dirname(recordingPath(dir, made.organizationId, made.callId)))).toEqual([]); // nem .wav, nem .part
    await rm(dir, { recursive: true, force: true });
  });

  it("sem espaço livre acima do piso: a chamada segue sem gravar, e a linha do tempo diz por quê", async () => {
    const { dir, callId, cleanup } = await talk("recording-low-disk", true, Number.MAX_SAFE_INTEGER);
    expect(await readdir(dir)).toEqual([]);
    const events = await eventsOf(app, callId);
    const skipped = events.find((event) => event.kind === "recording_skipped");
    expect(skipped?.payload).toEqual({ reason: "low_disk", freeBytes: expect.any(Number), minFreeBytes: Number.MAX_SAFE_INTEGER });
    // A conversa aconteceu e terminou como qualquer outra.
    expect(events.map((event) => event.kind)).toEqual(expect.arrayContaining(["call_answered", "recording_notice", "call_ended"]));
    expect(await callOf(app, callId)).toMatchObject({ status: "completed", end_reason: "caller_hangup" });
    await cleanup();
  });
});

describe("encerrar com despedida", { timeout: 120_000 }, () => {
  it("end_call com farewell: o modelo recebe a despedida para falar uma vez, e só depois a ligação cai", async () => {
    const manual = manualEngine({ keyless: true });
    const { callId, transport, start, harness } = await scene("end-farewell", { engine: "manual", tools: ["end_call"] }, manual);
    const session = start();
    await waitFor(async () => (await kindsOf(app, callId)).includes("call_answered"), "the call to be answered");

    manual.emit("toolCall", { id: "t1", name: "end_call", args: { reason: "A cliente se despediu.", farewell: "Foi um prazer, Jéssica! Tenha um ótimo dia." } });
    // A despedida vai no resultado da ferramenta, e o modelo a fala uma vez só: o sistema não a pede de novo.
    await waitFor(() => manual.toolResults.length === 1, "the tool result");
    expect(manual.toolResults[0]?.result).toMatchObject({ ok: true, message: expect.stringContaining('"Foi um prazer, Jéssica! Tenha um ótimo dia."') });
    expect(manual.said).toEqual([]);
    // Ainda falando a despedida: a ligação não caiu.
    expect(transport.hangups).toBe(0);
    expect((await callOf(app, callId)).status).toBe("in_progress");

    expect(harness.timers.fire(6000)).toBe(1);
    expect(await session.done).toMatchObject({ status: "completed", endReason: "end_call" });
    expect(transport.hangups).toBe(1);
  });
});

describe("guarda contra o silêncio (antipadrão 15)", { timeout: 120_000 }, () => {
  it("quem ligou fala e o agente fica calado: fecha o turno, pede para repetir e grava caller_unanswered com o payload do contrato", async () => {
    const manual = manualEngine({ keyless: true });
    const { callId, transport, start, harness } = await scene("silence-guard", { engine: "manual" }, manual);
    const session = start();
    await waitFor(async () => (await kindsOf(app, callId)).includes("call_answered"), "the call to be answered");

    manual.emit("callerActivity", { words: true });
    expect(harness.timers.held()).toContain(AFTER_WORDS_MS);
    harness.clock.advance(AFTER_WORDS_MS);
    expect(harness.timers.fire(AFTER_WORDS_MS)).toBe(1);
    expect(manual.callerTurnsClosed).toBe(1);
    expect(manual.said).toEqual([]);

    harness.clock.advance(AFTER_CLOSE_MS);
    expect(harness.timers.fire(AFTER_CLOSE_MS)).toBe(1);
    expect(manual.said).toEqual([ASK_TO_REPEAT]);
    await waitFor(async () => (await kindsOf(app, callId)).filter((kind) => kind === "caller_unanswered").length === 2, "the guard events");
    const guardEvents = (await eventsOf(app, callId)).filter((event) => event.kind === "caller_unanswered");
    expect(guardEvents.map((event) => event.payload)).toEqual([
      { action: "turn_closed", waitedMs: AFTER_WORDS_MS, words: true },
      { action: "asked_to_repeat", waitedMs: AFTER_WORDS_MS + AFTER_CLOSE_MS, words: true },
    ]);

    // O agente responde: a guarda desarma e nada mais acontece.
    manual.emit("callerActivity", { words: false });
    expect(harness.timers.held()).toContain(WITHOUT_WORDS_MS);
    manual.emit("audio", Buffer.alloc(320));
    expect(harness.timers.held()).not.toContain(WITHOUT_WORDS_MS);

    // Este `callerActivity` cai dentro da janela do áudio de 20 ms logo acima, então a guarda não
    // arma: estas linhas conferem só que desligar encerra a sessão sem prazo pendurado e sem fechar
    // outro turno. Não cobrem a S16 (`finish` sem `guard.stop()`): quem cobre é o teste "quem
    // ligou desliga com a guarda armada", mais abaixo.
    manual.emit("callerActivity", { words: true });
    transport.callerHangup();
    expect(await session.done).toMatchObject({ status: "completed", endReason: "caller_hangup" });
    expect(harness.timers.held()).toEqual([]);
    expect(manual.callerTurnsClosed).toBe(1);
  });
});

describe("guarda contra o silêncio: ferramenta e despedida", { timeout: 120_000 }, () => {
  it("aprovação em espera: a guarda não age durante a espera, e volta a agir depois que a ferramenta acaba", async () => {
    const manual = manualEngine({ keyless: true });
    const { callId, transport, start, harness } = await scene("silence-guard-approval", { engine: "manual", tools: ["request_approval"] }, manual);
    const session = start();
    await waitFor(async () => (await kindsOf(app, callId)).includes("call_answered"), "the call to be answered");

    manual.emit("toolCall", { id: "t1", name: "request_approval", args: { question: "Posso dar 10% de desconto?", context: "Cliente antiga." } });
    const approval = await waitFor(async () => (await approvalsOf(app, callId)).find((candidate) => candidate.status === "pending"), "the approval to wait for the panel");
    // Quem ligou fala enquanto o responsável decide: a guarda não arma.
    manual.emit("callerActivity", { words: true });
    expect(harness.timers.held()).not.toContain(AFTER_WORDS_MS);

    await decideApproval(app, approval.id, "approved", harness.clock.now());
    await waitFor(async () => manual.toolResults.length === 1, "the tool result");
    // Acabada a ferramenta, a guarda volta: sem isto, ela morreria pelo resto da chamada.
    await waitFor(async () => {
      manual.emit("callerActivity", { words: true });
      return harness.timers.held().includes(AFTER_WORDS_MS);
    }, "the guard to arm again");
    harness.clock.advance(AFTER_WORDS_MS);
    harness.timers.fire(AFTER_WORDS_MS);
    expect(manual.callerTurnsClosed).toBe(1);

    transport.callerHangup();
    await session.done;
  });

  it("depois do end_call, a guarda não fecha turno nem pede para repetir durante a despedida", async () => {
    const manual = manualEngine({ keyless: true });
    const { callId, start, harness } = await scene("silence-guard-farewell", { engine: "manual", tools: ["end_call"] }, manual);
    const session = start();
    await waitFor(async () => (await kindsOf(app, callId)).includes("call_answered"), "the call to be answered");

    manual.emit("toolCall", { id: "t1", name: "end_call", args: { reason: "Fim.", farewell: "Até logo." } });
    await waitFor(() => manual.toolResults.length === 1, "the tool result");
    await new Promise((resolve) => setImmediate(resolve)); // a ferramenta termina de vez (toolFinished)
    // Quem ligou ainda fala durante a despedida: a guarda está parada, nada arma.
    manual.emit("callerActivity", { words: true });
    manual.emit("callerActivity", { words: false });
    expect(harness.timers.held()).not.toContain(AFTER_WORDS_MS);
    expect(harness.timers.held()).not.toContain(WITHOUT_WORDS_MS);
    expect(manual.callerTurnsClosed).toBe(0);
    expect(manual.said).toEqual([]);

    expect(harness.timers.fire(6000)).toBe(1);
    expect(await session.done).toMatchObject({ status: "completed", endReason: "end_call" });
  });
});

describe("guarda contra o silêncio: a janela do áudio e o desligar", { timeout: 120_000 }, () => {
  it("pedaços pequenos de áudio somam o tempo de tocar, e a interrupção solta a janela na hora", async () => {
    const manual = manualEngine({ keyless: true });
    const { callId, transport, start, harness } = await scene("silence-guard-window", { engine: "manual" }, manual);
    const session = start();
    await waitFor(async () => (await kindsOf(app, callId)).includes("call_answered"), "the call to be answered");

    // Cem pedaços de 20 ms (320 bytes de PCM16 8 kHz) chegam juntos, como em produção: 2 s de fala
    // na fila da ponte. A janela é a soma deles, e não o tamanho do último.
    for (let piece = 0; piece < 100; piece++) manual.emit("audio", Buffer.alloc(320));
    harness.clock.advance(1990);
    // A transcrição atrasada da fala já respondida chega com o agente ainda tocando: não arma.
    manual.emit("callerActivity", { words: true });
    expect(harness.timers.held()).not.toContain(AFTER_WORDS_MS);
    // Tocados os 2 s, texto de quem ligou é fala nova: arma.
    harness.clock.advance(20);
    manual.emit("callerActivity", { words: true });
    expect(harness.timers.held()).toContain(AFTER_WORDS_MS);

    // O agente responde com mais 2 s, e quem ligou fala por cima: o resto é descartado, e o sinal de
    // fala logo depois da interrupção arma a guarda, sem esperar a fala descartada "tocar".
    for (let piece = 0; piece < 100; piece++) manual.emit("audio", Buffer.alloc(320));
    expect(harness.timers.held()).not.toContain(AFTER_WORDS_MS);
    manual.emit("interrupted");
    manual.emit("callerActivity", { words: false });
    expect(transport.cleared).toBe(1);
    expect(harness.timers.held()).toContain(WITHOUT_WORDS_MS);

    transport.callerHangup();
    await session.done;
  });

  it("quem ligou desliga com a guarda armada: nenhum prazo dela fica pendurado", async () => {
    const manual = manualEngine({ keyless: true });
    const { callId, transport, start, harness } = await scene("silence-guard-hangup", { engine: "manual" }, manual);
    const session = start();
    await waitFor(async () => (await kindsOf(app, callId)).includes("call_answered"), "the call to be answered");

    manual.emit("callerActivity", { words: true });
    expect(harness.timers.held()).toContain(AFTER_WORDS_MS);
    transport.callerHangup();
    expect(await session.done).toMatchObject({ status: "completed", endReason: "caller_hangup" });
    expect(harness.timers.held()).toEqual([]);
    expect(manual.callerTurnsClosed).toBe(0);
    expect(manual.said).toEqual([]);
  });
});

describe("guarda contra o silêncio com o motor OpenAI (servidor falso)", { timeout: 120_000 }, () => {
  let fake: Awaited<ReturnType<typeof startFakeProvider>>;
  afterEach(() => fake.stop());

  /** O motor OpenAI de verdade, falando com o servidor falso. A chave não importa: o servidor é nosso. */
  async function openaiCall(label: string) {
    fake = await startFakeProvider();
    const engine: VoiceEngine = {
      ...openaiRealtime,
      keyless: true,
      connect: (config) => openaiRealtime.connect(config, "sk-teste", { baseUrl: fake.url, model: "modelo-x" }),
    };
    const organizationId = await createOrganization(app, label);
    const agentId = await createAgent(app, organizationId, { engine: engine.id });
    await harness?.approvals.close();
    harness = await sessionHarness(app, [engine]);
    const callId = await createCall(app, organizationId, agentId, harness.clock.now(), "inbound");
    const transport = manualTransport();
    const session = startCallSession(harness.deps, { organizationId, callId, agentId, transport });
    await fake.waitFor((message) => message.type === "session.update");
    fake.send({ type: "session.updated", session: {} });
    await waitFor(async () => (await kindsOf(app, callId)).includes("call_answered"), "the call to be answered");
    // A saudação: o servidor responde e termina, e a fila de falas do motor fica livre.
    await fake.waitFor((message) => message.type === "response.create");
    fake.send({ type: "response.created", response: {} });
    fake.send({ type: "response.done", response: {} });
    return { callId, transport, session, harness };
  }

  it("interrupção com o agente tocando: o sinal de fala que vem junto arma a guarda", async () => {
    const { transport, session, harness } = await openaiCall("silence-guard-openai-interrupt");

    // 2 s de fala do agente (μ-law 8 kHz, um byte por amostra) chegam à ponte de uma vez.
    fake.send({ type: "response.output_audio.delta", delta: Buffer.alloc(16_000, 0xff).toString("base64") });
    await waitFor(() => transport.sentBytes === 32_000, "the agent audio");
    // Quem ligou fala por cima. O motor avisa a interrupção antes do sinal de fala; na ordem
    // inversa, a janela ainda aberta engoliria o sinal.
    fake.send({ type: "input_audio_buffer.speech_started" });
    await waitFor(() => transport.cleared === 1, "the interruption");
    expect(harness.timers.held()).toContain(WITHOUT_WORDS_MS);

    transport.callerHangup();
    await session.done;
  });

  it("o servidor fecha o item e nunca começa a resposta: closeCallerTurn não age, e a guarda pede para repetir depois de 4 s", async () => {
    const { callId, transport, session, harness } = await openaiCall("silence-guard-openai-stuck");

    fake.send({ type: "input_audio_buffer.speech_started" });
    fake.send({ type: "input_audio_buffer.committed", previous_item_id: null, item_id: "i1" });
    fake.send({ type: "conversation.item.input_audio_transcription.delta", item_id: "i1", delta: "Quero marcar uma consulta" });
    await waitFor(() => harness.timers.held().includes(AFTER_WORDS_MS), "the guard to arm on the caller words");

    // O `response.created` nunca vem. A guarda fecha o turno, e o motor não manda nada, porque o
    // servidor já fechou o item.
    harness.clock.advance(AFTER_WORDS_MS);
    expect(harness.timers.fire(AFTER_WORDS_MS)).toBe(1);
    harness.clock.advance(AFTER_CLOSE_MS);
    expect(harness.timers.fire(AFTER_CLOSE_MS)).toBe(1);
    // O agente não fica calado: a primeira mensagem de commit ou de resposta é o pedido para repetir.
    const first = await fake.waitFor((message) => message.type === "input_audio_buffer.commit" || message.type === "response.create");
    expect(first).toMatchObject({ type: "response.create", response: { instructions: expect.stringContaining(ASK_TO_REPEAT) } });
    await waitFor(async () => (await kindsOf(app, callId)).filter((kind) => kind === "caller_unanswered").length === 2, "the guard events");
    const guardEvents = (await eventsOf(app, callId)).filter((event) => event.kind === "caller_unanswered");
    expect(guardEvents.map((event) => event.payload)).toEqual([
      { action: "turn_closed", waitedMs: AFTER_WORDS_MS, words: true },
      { action: "asked_to_repeat", waitedMs: AFTER_WORDS_MS + AFTER_CLOSE_MS, words: true },
    ]);

    transport.callerHangup();
    await session.done;
  });
});

describe("teclas do menu", { timeout: 120_000 }, () => {
  it("send_dtmf pedido pelo motor chega ao transporte da chamada e deixa o rastro", async () => {
    const manual = manualEngine({ keyless: true });
    const { callId, transport, start } = await scene("send-dtmf", { engine: "manual", tools: ["send_dtmf"] }, manual);
    const session = start();
    await waitFor(async () => (await kindsOf(app, callId)).includes("call_answered"), "the call to be answered");

    manual.emit("toolCall", { id: "t1", name: "send_dtmf", args: { digits: "2#" } });
    await waitFor(() => manual.toolResults.length === 1, "the tool result");
    expect(manual.toolResults[0]?.result).toMatchObject({ ok: true, data: { digits: "2#" } });
    expect(transport.sentDtmf).toEqual(["2#"]);
    expect((await eventsOf(app, callId)).filter((event) => event.kind === "dtmf_sent")).toMatchObject([{ payload: { digits: "2#" } }]);

    transport.callerHangup();
    await session.done;
  });
});

describe("tetos da chamada", { timeout: 120_000 }, () => {
  it("duração máxima: o agente se despede e a chamada termina, com o motivo", async () => {
    const manual = manualEngine({ keyless: true });
    const { callId, transport, start, harness } = await scene("ceiling-duration", { engine: "manual", maxCallSeconds: 45, transferTo: "+5531988887777" }, manual);
    const session = start();
    await waitFor(async () => (await kindsOf(app, callId)).includes("call_answered"), "the call to be answered");
    expect(harness.timers.held()).toContain(45_000);
    expect(manual.said).toEqual([]);

    expect(harness.timers.fire(45_000)).toBe(1);
    expect(manual.said).toEqual([expect.stringContaining("tempo máximo")]);
    // Durante a despedida o que quem ligou diz não vai mais ao motor, e ferramenta não roda.
    transport.callerAudio(100);
    expect(manual.audioBytes).toBe(0);
    manual.emit("toolCall", { id: "t9", name: "end_call", args: { reason: "x" } });
    await waitFor(() => manual.toolResults.length === 1, "the refused tool call");
    expect(manual.toolResults[0]?.result).toMatchObject({ ok: false });
    expect((await callOf(app, callId)).status).toBe("in_progress");

    expect(harness.timers.fire(6000)).toBe(1);
    expect(await session.done).toMatchObject({ status: "completed", endReason: "max_duration" });
    expect(await kindsOf(app, callId)).toEqual(["call_started", "call_answered", "recording_notice", "call_ended", "task_queued"]);
    expect((await eventsOf(app, callId))[3]?.payload).toMatchObject({ status: "completed", reason: "max_duration" });
    expect(transport.hangups).toBe(1);
    expect(transport.transferredTo).toBeNull();
    expect(harness.timers.held()).toEqual([]);
  });

  it("teto de custo sem número de transferência: soma os incrementos de uso, grava o evento, despede e encerra", async () => {
    const manual = manualEngine({ keyless: true, centsPerMinute: 100 });
    const { callId, transport, start, harness } = await scene("ceiling-cost", { engine: "manual", costCeilingCents: 150 }, manual);
    const session = start();
    await waitFor(async () => (await kindsOf(app, callId)).includes("call_answered"), "the call to be answered");

    // `usage` é incremento: 60 s + 30 s = 90 s a 100 centavos por minuto = 150 centavos.
    manual.emit("usage", { seconds: 60, inputTokens: 1000 });
    await waitFor(async () => (await callOf(app, callId)).cost_cents === 100, "the first cost");
    expect(manual.said).toEqual([]);
    manual.emit("usage", { seconds: 30, outputTokens: 500 });
    await waitFor(async () => (await kindsOf(app, callId)).includes("cost_ceiling_reached"), "the ceiling event");
    expect(manual.said).toEqual([expect.stringContaining("encerrar esta ligação")]);
    expect((await callOf(app, callId)).status).toBe("in_progress");
    // Uso que chega durante a despedida ainda é medido, e o teto não dispara de novo.
    manual.emit("usage", { seconds: 6 });

    expect(harness.timers.fire(6000)).toBe(1);
    expect(await session.done).toEqual({ status: "completed", endReason: "cost_ceiling", costCents: 160 });
    const events = await eventsOf(app, callId);
    expect(events.map((event) => event.kind)).toEqual(["call_started", "call_answered", "recording_notice", "cost_ceiling_reached", "call_ended", "task_queued"]);
    expect(events[3]?.payload).toEqual({ costCents: 150, ceilingCents: 150 });
    expect(events[4]?.payload).toEqual({ status: "completed", reason: "cost_ceiling", costCents: 160, seconds: 96, agentSpeechSeconds: 0 });
    // O extrato tem uma linha por medição, e a soma dele é o custo da chamada.
    expect(await ledgerOf(app, callId)).toEqual([
      { engine: "manual", seconds: 6, input_tokens: 0, output_tokens: 0, cost_cents: 10 },
      { engine: "manual", seconds: 30, input_tokens: 0, output_tokens: 500, cost_cents: 50 },
      { engine: "manual", seconds: 60, input_tokens: 1000, output_tokens: 0, cost_cents: 100 },
    ]);
    expect((await callOf(app, callId)).cost_cents).toBe(160);
    expect(transport.hangups).toBe(1);
  });

  it("teto de custo com número de transferência: avisa que vai transferir e transfere", async () => {
    const manual = manualEngine({ keyless: true, centsPerMinute: 100 });
    const { callId, transport, start, harness } = await scene("ceiling-cost-transfer", { engine: "manual", costCeilingCents: 100, transferTo: "+5531988887777" }, manual);
    const session = start();
    await waitFor(async () => (await kindsOf(app, callId)).includes("call_answered"), "the call to be answered");
    manual.emit("usage", { seconds: 61 });
    await waitFor(async () => (await kindsOf(app, callId)).includes("transfer_started"), "the transfer to be announced");
    expect(manual.said).toEqual([expect.stringContaining("pessoa da equipe")]);
    harness.timers.fire(6000);
    expect(await session.done).toEqual({ status: "transferred", endReason: "cost_ceiling", costCents: 102 });
    const events = await eventsOf(app, callId);
    expect(events.map((event) => event.kind)).toEqual(["call_started", "call_answered", "recording_notice", "cost_ceiling_reached", "transfer_started", "call_ended", "task_queued"]);
    expect(events[4]?.payload).toEqual({ to: "+5531988887777", reason: "cost_ceiling" });
    expect(transport.transferredTo).toBe("+5531988887777");
  });

  it("teto zero é sem teto", async () => {
    const manual = manualEngine({ keyless: true, centsPerMinute: 100 });
    const { callId, transport, start } = await scene("ceiling-zero", { engine: "manual", costCeilingCents: 0 }, manual);
    const session = start();
    await waitFor(async () => (await kindsOf(app, callId)).includes("call_answered"), "the call to be answered");
    manual.emit("usage", { seconds: 600 });
    await waitFor(async () => (await callOf(app, callId)).cost_cents === 1000, "the cost");
    expect(manual.said).toEqual([]);
    transport.callerHangup();
    await session.done;
    expect(await kindsOf(app, callId)).not.toContain("cost_ceiling_reached");
  });
});

describe("gravação a pedido de quem ligou", { timeout: 120_000 }, () => {
  const PEDIDO = "Por favor, não quero que essa conversa fique gravada.";
  const USER = "0c000000-0000-4000-8000-000000000003";

  /** Chamada com a gravação ligada ou não, pronta para o pedido chegar. */
  async function chamada(label: string, recording: boolean) {
    const dir = await mkdtemp(path.join(tmpdir(), "ozavo-recordings-"));
    const manual = manualEngine({ keyless: true });
    const made = await scene(label, { engine: "manual", greeting: "Bom dia.", tools: ["stop_recording"] }, manual);
    if (recording) await putSetting(app, made.organizationId, "calls.recording_enabled", true, false);
    const session = startCallSession(
      { ...made.harness.deps, recordingsDir: dir },
      { organizationId: made.organizationId, callId: made.callId, agentId: made.agentId, transport: made.transport },
    );
    await waitFor(async () => (await kindsOf(app, made.callId)).includes("recording_notice"), "the notice event");
    return { dir, manual, made, session, file: recordingPath(dir, made.organizationId, made.callId) };
  }

  /** `callOf` traz colunas fixas; as da parada ficam de fora, então vão por consulta direta. */
  async function paradaDaChamada(callId: string) {
    return withSystem(app, (q) =>
      q.one<{ recording_paused_by: string | null; recording_pause_reason: string | null; recording_paused_at: Date | null }>(
        "select recording_paused_by, recording_pause_reason, recording_paused_at from calls where id = $1",
        [callId],
      ),
    );
  }

  it("o agente para quando a pessoa pede, e a frase do pedido fica no arquivo e não nos argumentos da ferramenta", async () => {
    const { dir, manual, made, session, file } = await chamada("recording-agent-stop", true);

    made.transport.callerAudio(200); // a fala em que a pessoa pediu
    await new Promise((resolve) => setTimeout(resolve, 120)); // deixa o quadro chegar ao gravador
    manual.emit("toolCall", { id: "t1", name: "stop_recording", args: { reason: PEDIDO } });

    await waitFor(async () => manual.toolResults.length > 0, "o resultado da ferramenta");
    expect(manual.toolResults.at(-1)?.result).toMatchObject({ ok: true, data: { recording: "stopped" } });
    expect(await paradaDaChamada(made.callId)).toMatchObject({ recording_paused_by: "agent", recording_pause_reason: PEDIDO, recording_paused_at: expect.any(Date) });
    const events = await eventsOf(app, made.callId);
    expect(events.find((event) => event.kind === "recording_paused")?.payload).toEqual({ by: "agent", reason: PEDIDO });
    expect(events.find((event) => event.kind === "tool_called")?.payload).toEqual({ name: "stop_recording", args: { omitted: "personal_text" } });

    // Um segundo pedido não registra de novo: a gravação já parou.
    manual.emit("toolCall", { id: "t2", name: "stop_recording", args: { reason: PEDIDO } });
    await waitFor(async () => manual.toolResults.length > 1, "o segundo resultado");
    expect(manual.toolResults.at(-1)?.result).toMatchObject({ ok: true, data: { recording: "already_stopped" } });

    made.transport.callerAudio(100); // dito DEPOIS do pedido: não pode entrar no arquivo
    made.transport.callerHangup();
    await session.done;
    expect((await kindsOf(app, made.callId)).filter((kind) => kind === "recording_paused")).toHaveLength(1);

    // 8 kHz, 16 bits, dois canais: 32 bytes por milissegundo de áudio.
    const wav = await readRecording(file, secretKey);
    const audio = wav.length - 44;
    expect(audio).toBeGreaterThan(200 * 32 * 0.8); // o pedido (200 ms) ficou gravado
    expect(audio).toBeLessThan(300 * 32 * 0.9); // os 100 ms ditos depois da parada, não
    await rm(dir, { recursive: true, force: true });
  });

  it("sem gravação, o agente ouve que a chamada não está sendo gravada, e nada é registrado como parada", async () => {
    const { dir, manual, made, session } = await chamada("recording-agent-off", false);

    manual.emit("toolCall", { id: "t1", name: "stop_recording", args: { reason: PEDIDO } });
    await waitFor(async () => manual.toolResults.length > 0, "o resultado da ferramenta");

    const result = manual.toolResults.at(-1)?.result as { ok: boolean; message: string; data: unknown };
    expect(result).toMatchObject({ ok: true, data: { recording: "not_recording" } });
    expect(result.message).toContain("não está sendo gravada");
    expect(result.message).not.toContain("ficou registrado");
    made.transport.callerHangup();
    await session.done;
    expect(await kindsOf(app, made.callId)).not.toContain("recording_paused");
    expect(await paradaDaChamada(made.callId)).toEqual({ recording_paused_by: null, recording_pause_reason: null, recording_paused_at: null });
    await rm(dir, { recursive: true, force: true });
  });

  it("o pedido do painel que chega enquanto o arquivo ainda abre espera a abertura e para a gravação", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "ozavo-recordings-"));
    const manual = manualEngine({ keyless: true });
    const made = await scene("recording-stop-while-opening", { engine: "manual", greeting: "Bom dia.", tools: ["stop_recording"] }, manual);
    await putSetting(app, made.organizationId, "calls.recording_enabled", true, false);
    const session = startCallSession(
      { ...made.harness.deps, recordingsDir: dir },
      { organizationId: made.organizationId, callId: made.callId, agentId: made.agentId, transport: made.transport },
    );
    // A sessão já existe para o painel, mas o arquivo ainda não abriu: sem esperar, a resposta seria
    // "não está gravando" e a gravação começaria logo depois.
    expect(await session.stopRecording(USER, "não quero ser gravado")).toBe("stopped");
    expect(await paradaDaChamada(made.callId)).toMatchObject({ recording_paused_by: "human", recording_pause_reason: "não quero ser gravado" });
    made.transport.callerHangup();
    await session.done;
    await rm(dir, { recursive: true, force: true });
  });

  it("o pedido do painel para a gravação e registra quem pediu; sem gravação, diz que não havia o que parar", async () => {
    const recorded = await chamada("recording-human-stop", true);
    recorded.made.transport.callerAudio(200);
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(await recorded.session.stopRecording(USER, null)).toBe("stopped");
    expect(await paradaDaChamada(recorded.made.callId)).toMatchObject({ recording_paused_by: "human", recording_pause_reason: null });
    expect((await eventsOf(app, recorded.made.callId)).find((event) => event.kind === "recording_paused")?.payload).toEqual({ by: "human", userId: USER });
    expect(await recorded.session.stopRecording(USER, "de novo")).toBe("already_stopped");
    recorded.made.transport.callerHangup();
    await recorded.session.done;
    expect((await readRecording(recorded.file, secretKey)).length).toBeGreaterThan(44);
    // Chamada encerrada: não há mais o que pedir a ela.
    expect(await recorded.session.stopRecording(USER, null)).toBe("call_ended");
    await rm(recorded.dir, { recursive: true, force: true });

    const silent = await chamada("recording-human-off", false);
    expect(await silent.session.stopRecording(USER, "sem gravação")).toBe("not_recording");
    silent.made.transport.callerHangup();
    await silent.session.done;
    expect(await kindsOf(app, silent.made.callId)).not.toContain("recording_paused");
    expect(await paradaDaChamada(silent.made.callId)).toEqual({ recording_paused_by: null, recording_pause_reason: null, recording_paused_at: null });
    await rm(silent.dir, { recursive: true, force: true });
  });
});


describe("latência por turno", () => {
  it("a medida que o motor emite vira turn_latency na linha do tempo", async () => {
    const manual = manualEngine({ keyless: true });
    const { callId, start } = await scene("turn-latency", { engine: "manual" }, manual);
    const session = start();
    await waitFor(async () => (await kindsOf(app, callId)).includes("call_answered"), "the call to be answered");
    manual.emit("turnMetrics", { turn: 1, endpointDelayMs: 200, llmFirstTokenMs: 380, ttfbMs: 270, rttMs: 650 });
    await waitFor(async () => (await kindsOf(app, callId)).includes("turn_latency"), "the latency to be recorded");
    expect((await eventsOf(app, callId)).find((event) => event.kind === "turn_latency")?.payload).toEqual({ turn: 1, rttMs: 650, ttfbMs: 270, llmFirstTokenMs: 380, endpointDelayMs: 200 });
    session.stop("caller_hangup");
    await session.done;
  });
});

describe("AMD nas ligações de saída", () => {
  it.each(["machine", "unknown"] as const)("encerra saída com veredito %s e registra o motivo", async (verdict) => {
    const manual = manualEngine({ keyless: true });
    const { callId, transport, start } = await scene(`amd-${verdict}`, { engine: "manual" }, manual, "outbound");
    const session = start();
    await waitFor(async () => (await kindsOf(app, callId)).includes("call_answered"), "the call to be answered");
    expect(manual.configs[0]?.direction).toBe("outbound");
    manual.emit("answeringMachine", { verdict, reason: verdict === "machine" ? "phrase" : "timeout" });
    const reason = verdict === "machine" ? "answering_machine" : "no_human_response";
    expect(await session.done).toMatchObject({ status: "completed", endReason: reason });
    expect((await callOf(app, callId)).end_reason).toBe(reason);
    expect(transport.hangups).toBe(1);
    expect((await eventsOf(app, callId)).find((event) => event.kind === "call_ended")?.payload).toMatchObject({ reason });
  });

  // Gemini Live e OpenAI Realtime não detectam caixa postal: a conversa roda o detector do pipeline
  // sobre o áudio e a transcrição de quem atendeu.
  it("motor sem AMD próprio: saudação longa sem pausa encerra como caixa postal", async () => {
    const manual = manualEngine();
    const { organizationId, callId, transport, start } = await scene("amd-own-long", { engine: "manual" }, manual, "outbound");
    await putSetting(app, organizationId, "engine.manual.api_key", encryptSecret("sk-certa", secretKey));
    const session = start();
    await waitFor(async () => (await kindsOf(app, callId)).includes("call_answered"), "the call to be answered");
    transport.callerPcm(Buffer.concat([silence(10), speech(140)]));
    expect(await session.done).toMatchObject({ status: "completed", endReason: "answering_machine" });
    expect(transport.hangups).toBe(1);
  });

  it("motor sem AMD próprio: a frase de caixa postal na transcrição encerra", async () => {
    const manual = manualEngine();
    const { organizationId, callId, start } = await scene("amd-own-phrase", { engine: "manual" }, manual, "outbound");
    await putSetting(app, organizationId, "engine.manual.api_key", encryptSecret("sk-certa", secretKey));
    const session = start();
    await waitFor(async () => (await kindsOf(app, callId)).includes("call_answered"), "the call to be answered");
    manual.emit("transcript", { speaker: "user", text: "Deixe sua mensagem após o sinal." });
    expect(await session.done).toMatchObject({ status: "completed", endReason: "answering_machine" });
  });

  it("motor sem AMD próprio: gente que atende com um alô curto segue na conversa", async () => {
    const manual = manualEngine();
    const { organizationId, callId, transport, start } = await scene("amd-own-human", { engine: "manual" }, manual, "outbound");
    await putSetting(app, organizationId, "engine.manual.api_key", encryptSecret("sk-certa", secretKey));
    const session = start();
    await waitFor(async () => (await kindsOf(app, callId)).includes("call_answered"), "the call to be answered");
    // "Alô?" curto e silêncio: o detector decide que é gente e para de medir, então o silêncio
    // depois (mais que o prazo de 5 s) não encerra a ligação.
    transport.callerPcm(Buffer.concat([silence(10), speech(30), silence(400)]));
    // Se o detector tivesse encerrado, o fim seria o dele, e não o de quem desligou.
    session.stop("caller_hangup");
    expect(await session.done).toMatchObject({ endReason: "caller_hangup" });
  });

  it("motor que declara AMD próprio não ganha um segundo detector", async () => {
    const manual = manualEngine();
    manual.engine.detectsAnsweringMachine = true;
    const { organizationId, callId, transport, start } = await scene("amd-own-engine", { engine: "manual" }, manual, "outbound");
    await putSetting(app, organizationId, "engine.manual.api_key", encryptSecret("sk-certa", secretKey));
    const session = start();
    await waitFor(async () => (await kindsOf(app, callId)).includes("call_answered"), "the call to be answered");
    transport.callerPcm(Buffer.concat([silence(10), speech(140), silence(300)]));
    // Se o detector tivesse encerrado, o fim seria o dele, e não o de quem desligou.
    session.stop("caller_hangup");
    expect(await session.done).toMatchObject({ endReason: "caller_hangup" });
  });

  it("não encerra entrada quando um motor emite AMD", async () => {
    const manual = manualEngine({ keyless: true });
    const { callId, start } = await scene("amd-inbound", { engine: "manual" }, manual);
    const session = start();
    await waitFor(async () => (await kindsOf(app, callId)).includes("call_answered"), "the call to be answered");
    manual.emit("answeringMachine", { verdict: "machine", reason: "phrase" });
    expect((await callOf(app, callId)).status).toBe("in_progress");
    session.stop("caller_hangup");
    await session.done;
  });
});

describe("t776: pedido ao modelo abortado e o teto de custo", { timeout: 60_000 }, () => {
  /** O que o motor de texto cobra por um pedido, medido no `streamChat` de verdade contra um provedor falso. */
  async function custoDoPedido(contextBytes: number, corte: "aborta" | "completa"): Promise<number> {
    const controller = new AbortController();
    const server = await startFakeSse((_request, reply) => {
      reply.write(textChunk("Temos horário na quarta, às nove, ou"));
      if (corte === "completa") {
        // Extrato de um pedido completo num modelo rápido: ~6 mil tokens, quase todos do cache, 0,2 centavo.
        reply.write(usageChunk(6000, 40, 0.002, 5600));
        reply.end();
      }
      // "aborta": a resposta fica aberta, e quem termina é o corte (a pessoa falou por cima).
    });
    try {
      let cents = 0;
      for await (const event of streamChat({ apiKey: "k", baseUrl: server.url, messages: [{ role: "system", content: "a".repeat(contextBytes) }], tools: [], profile: LLM_PROFILES.e, signal: controller.signal })) {
        if (event.type === "text" && corte === "aborta") controller.abort();
        if (event.type === "usage") cents += event.usage.costCents;
      }
      return cents;
    } finally {
      await server.stop();
    }
  }

  /** Uma ligação: voz a 5 centavos por minuto, `turnos` pedidos completos e `abortos` pedidos cortados com o contexto dado. */
  async function ligacao(label: string, costCeilingCents: number, shape: { segundos: number; turnos: number; abortos: number; contextBytes: number }) {
    const manual = manualEngine({ keyless: true, centsPerMinute: 5 });
    const s = await scene(label, { engine: "manual", costCeilingCents }, manual);
    const session = s.start();
    await waitFor(async () => (await kindsOf(app, s.callId)).includes("call_answered"), "the call to be answered");
    const aborto = await custoDoPedido(shape.contextBytes, "aborta");
    const turno = await custoDoPedido(shape.contextBytes, "completa");
    const passos = Math.max(shape.turnos, shape.abortos);
    for (let i = 0; i < passos; i += 1) {
      manual.emit("usage", { seconds: shape.segundos / passos, providerCostCents: (i < shape.turnos ? turno : 0) + (i < shape.abortos ? aborto : 0) });
    }
    const exato = (shape.segundos / 60) * 5 + shape.turnos * turno + shape.abortos * aborto;
    return { ...s, manual, session, aborto, turno, exato };
  }

  it("ligação curta com 5 abortos não bate no teto de US$ 2, e os abortos continuam na conta", async () => {
    // 2 minutos, 11 pedidos completos e 5 cortados com 31 mil bytes de contexto (o maior medido no t773).
    const c = await ligacao("t776 curta", 200, { segundos: 120, turnos: 11, abortos: 5, contextBytes: 31_000 });
    await waitFor(async () => (await callOf(app, c.callId)).cost_cents === Math.ceil(c.exato - 1e-9), "the cost of the short call");
    // Cada aborto custa: ~10,3 mil tokens estimados ao preço de reserva, pouco mais de 5 centavos (antes eram 16).
    expect(c.aborto).toBeGreaterThan(5);
    expect(c.aborto).toBeLessThan(6);
    expect(c.aborto).toBeGreaterThan(c.turno);
    expect((await callOf(app, c.callId)).cost_cents).toBeLessThan(50);
    expect(await kindsOf(app, c.callId)).not.toContain("cost_ceiling_reached");
    expect(c.manual.said).toEqual([]);
    c.transport.callerHangup();
    expect(await c.session.done).toMatchObject({ status: "completed", costCents: Math.ceil(c.exato - 1e-9) });
  });

  it("a ligação medida no t773 (2:10, 4 abortos de ~20 mil bytes, teto de US$ 0,50) não é mais cortada pelo teto", async () => {
    const c = await ligacao("t776 medida", 50, { segundos: 130, turnos: 11, abortos: 4, contextBytes: 20_000 });
    await waitFor(async () => (await callOf(app, c.callId)).cost_cents === Math.ceil(c.exato - 1e-9), "the cost of the measured call");
    // Com bytes como tokens e o teto de saída inteiro, só os 4 abortos passavam de 40 centavos e a ligação caía em 2:10.
    const antes = 4 * ((20_000 * 500 + LLM_PROFILES.e.maxTokens * 2000) / 1e6);
    expect(antes).toBeGreaterThan(40);
    expect(4 * c.aborto).toBeLessThan(antes / 2.5);
    expect((await callOf(app, c.callId)).cost_cents).toBeLessThan(50);
    expect(await kindsOf(app, c.callId)).not.toContain("cost_ceiling_reached");
    c.transport.callerHangup();
    await c.session.done;
  });

  it("ligação longa ainda bate no teto de US$ 2: despede e encerra por custo", async () => {
    // 25 minutos, 100 pedidos completos e 30 cortados: voz 125 + modelo ~20 + abortos ~159 centavos.
    const c = await ligacao("t776 longa", 200, { segundos: 1500, turnos: 100, abortos: 30, contextBytes: 31_000 });
    expect(c.exato).toBeGreaterThan(200);
    await waitFor(async () => (await kindsOf(app, c.callId)).includes("cost_ceiling_reached"), "the ceiling event");
    expect(c.manual.said).toEqual([expect.stringContaining("encerrar esta ligação")]);
    const reached = (await eventsOf(app, c.callId)).find((event) => event.kind === "cost_ceiling_reached");
    expect(reached?.payload).toMatchObject({ ceilingCents: 200 });
    expect(c.harness.timers.fire(6000)).toBe(1);
    expect(await c.session.done).toMatchObject({ status: "completed", endReason: "cost_ceiling" });
  });
});
