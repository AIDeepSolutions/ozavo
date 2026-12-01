// Custo por chamada (t498): o extrato sai por componente, a soma é o custo de antes, e a telefonia é gravada no fim.
import { saveOperationSettings, withOrg, withSystem } from "@ozavo/core";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { openTestDbs } from "../../../packages/core/test/helpers";
import { startCallSession } from "./call-session";
import { callOf, createAgent, createCall, createOrganization, manualEngine, manualTransport, sessionHarness, type SessionHarness } from "./testing/db";
import { waitFor } from "./testing/helpers";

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

interface Line { component: string | null; cost_cents: number; cost_microcents: string; seconds: number; tts_characters: number }
const ledger = (callId: string) =>
  withSystem(app, (q) => q.many<Line>("select component, cost_cents, cost_microcents::text, seconds, tts_characters from usage_ledger where call_id = $1 order by id", [callId]));
const telephony = (callId: string) =>
  withSystem(app, (q) =>
    q.one<{ cost: string | null; billed: number | null; rate: string | null; rounding: string | null; fx: string | null; cost_cents: number }>(
      "select telephony_cost_cents::text as cost, telephony_billed_seconds as billed, telephony_brl_per_minute::text as rate, telephony_rounding as rounding, usd_brl_rate::text as fx, cost_cents from calls where id = $1",
      [callId],
    ),
  );

async function pipelineCall(label: string, brlPerMinute: number | null) {
  const manual = manualEngine({ keyless: true });
  // Preço de motor em pipeline: tempo (transcrição), tokens (IA) e caracteres (voz).
  manual.engine.pricing = { centsPerMinute: 0.77, centsPerMillionCharacters: 6500, centsPerMillionInputTokens: 20, centsPerMillionOutputTokens: 60, checkedOn: "2030-05-10", source: "teste" };
  const organizationId = await createOrganization(app, label);
  const agentId = await createAgent(app, organizationId, { engine: "manual", maxCallSeconds: 45 });
  await withOrg(app, organizationId, (q) => saveOperationSettings(q, { ttsConcurrencyLimit: null, reducedCallsPerHour: 60, telephonyBrlPerMinute: brlPerMinute, usdBrlRate: 5.5 }, new Date("2030-05-10T12:00:00Z")));
  harness = await sessionHarness(app, [manual.engine]);
  const callId = await createCall(app, organizationId, agentId, harness.clock.now());
  const session = startCallSession(harness.deps, { organizationId, callId, agentId, transport: manualTransport() });
  await waitFor(async () => (await callOf(app, callId)).answered_at !== null, "the call to be answered");
  return { manual, callId, session, clock: harness.clock, timers: harness.timers };
}

describe("custo por chamada: extrato por componente e telefonia", () => {
  it("separa transcrição, IA e voz; a soma do extrato é o custo da chamada; a telefonia fica gravada em reais", async () => {
    const { manual, callId, session, clock, timers } = await pipelineCall("custo-componentes", 0.3);
    manual.emit("usage", { seconds: 45, characters: 600, inputTokens: 4000, outputTokens: 300, providerCostCents: 0.4 });
    await waitFor(async () => (await ledger(callId)).length >= 3, "the first split rows");
    manual.emit("usage", { seconds: 85, characters: 640, inputTokens: 2000, outputTokens: 100 });
    await waitFor(async () => (await ledger(callId)).length >= 6, "the second split rows");
    clock.advance(130_000);
    timers.fire(45_000);
    timers.fire(6000);
    await session.done;

    const rows = await ledger(callId);
    expect(new Set(rows.map((row) => row.component))).toEqual(new Set(["stt", "llm", "tts"]));
    const call = await callOf(app, callId);
    // A soma das linhas é o total de antes: centavos inteiros, e o micro-centavo igual ao centavo vezes um milhão.
    expect(rows.reduce((sum, row) => sum + row.cost_cents, 0)).toBe(call.cost_cents);
    expect(rows.reduce((sum, row) => sum + BigInt(row.cost_microcents), 0n)).toBe(BigInt(call.cost_cents) * 1_000_000n);
    // Cada linha leva a medida do seu componente.
    expect(rows.filter((row) => row.component === "stt").reduce((sum, row) => sum + row.seconds, 0)).toBe(130);
    expect(rows.filter((row) => row.component === "tts").reduce((sum, row) => sum + row.tts_characters, 0)).toBe(1240);
    expect(rows.filter((row) => row.component !== "stt").reduce((sum, row) => sum + row.seconds, 0)).toBe(0);

    // 130 s falados, minuto cheio: 3 minutos cobrados a R$ 0,30 = R$ 0,90 = 90 centavos.
    expect(await telephony(callId)).toEqual({ cost: "90.0000", billed: 180, rate: "0.3000", rounding: "minute", fx: "5.5000", cost_cents: call.cost_cents });
  });

  it("sem tarifa informada, a telefonia fica nula (não informada), nunca zero", async () => {
    const { callId, session, timers } = await pipelineCall("custo-sem-tarifa", null);
    timers.fire(45_000);
    timers.fire(6000);
    await session.done;
    expect(await telephony(callId)).toMatchObject({ cost: null, rate: null, billed: 0 });
  });
});
