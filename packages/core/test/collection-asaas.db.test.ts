import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { COLLECTION_ASAAS_SANDBOX_BASE } from "../src/asaas-client";
import { COLLECTION_CSV_COLUMNS, collectionIndicators, collectionOverview, confirmCollectionImport, recordCollectionAction, saveCollectionSettings } from "../src/collection";
import { COLLECTION_REAL_GATE_VERSION, collectionRealSettings, generateCollectionCharge, handleCollectionAsaasWebhook, saveCollectionRealSettings } from "../src/collection-asaas";
import { COLLECTION_DISCLAIMER_VERSION } from "../src/collection-rules";
import type { OrgQuery } from "../src/types";
import { withOrg } from "../src/with-org";
import { createOrganization, openTestDbs } from "./helpers";

const { app, owner } = openTestDbs();
afterAll(async () => { await app.close(); await owner.close(); });

const at = new Date("2026-12-04T15:00:00Z");
const key = Buffer.alloc(32, 7);
const API_KEY = "sandbox-key-inventada-0001";
const header = COLLECTION_CSV_COLUMNS.join(",");
const csv = (...refs: string[]) => [header, ...refs.map((ref) => `${ref},Pessoa fictícia,+5531999990300,2026-11-30,100.00,aberto,https://pay.example.com/${ref},${at.toISOString()}`)].join("\n");

/** Servidor falso do Asaas: guarda tudo que recebeu e nunca sai da memória. */
function fakeAsaas() {
  const calls: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
  let failing = false;
  let invoiceUrl: string | null = null;
  let n = 0;
  const fetcher: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
    if (failing) return new Response("{}", { status: 500 });
    n += 1;
    const path = String(input).slice(COLLECTION_ASAAS_SANDBOX_BASE.length);
    return Response.json(path === "/customers" ? { id: `cus_sandbox_${n}` } : { id: `pay_sandbox_${n}`, invoiceUrl: invoiceUrl ?? `https://sandbox.asaas.com/i/${n}`, status: "PENDING" });
  };
  return { calls, fetcher, fail: (on: boolean) => { failing = on; }, invoice: (url: string) => { invoiceUrl = url; } };
}

interface School { org: string; actor: string; asaas: ReturnType<typeof fakeAsaas>; deps: Parameters<typeof generateCollectionCharge>[0] }
async function school(options: { module?: boolean } = {}): Promise<School> {
  const org = await createOrganization(app, `recupera ${randomUUID()}`);
  const actor = randomUUID();
  await withOrg(app, org, async (q) => {
    await q.exec("insert into users (id,organization_id,name,email,password_hash,role) values ($1,$2,'Fictício',$3,'x','owner')", [actor, org, `${actor}@example.com`]);
    if (options.module !== false) await saveCollectionSettings(q, { enabled: true, accept: true, disclaimerVersion: COLLECTION_DISCLAIMER_VERSION }, actor, at);
  });
  const asaas = fakeAsaas();
  return { org, actor, asaas, deps: { db: app, secretKey: key, fetch: asaas.fetcher, now: () => at } };
}
const run = <T>(org: string, fn: (q: OrgQuery) => Promise<T>): Promise<T> => withOrg(app, org, fn);
const turnOn = (s: { org: string; actor: string }) => run(s.org, (q) => saveCollectionRealSettings(q, { enabled: true, confirmGate: true, gateVersion: COLLECTION_REAL_GATE_VERSION, apiKey: API_KEY }, key, s.actor, at));
/** Escola com módulo, chave e gate ligados, e um débito aberto. */
async function ready(ref = "R-1"): Promise<School & { token: string; debtId: string }> {
  const s = await school();
  const saved = await turnOn(s);
  await run(s.org, (q) => confirmCollectionImport(q, csv(ref), s.actor, at));
  const debtId = (await run(s.org, (q) => q.one<{ id: string }>("select id from collection_debts where reference = $1", [ref])))!.id;
  return { ...s, token: saved.webhookToken!, debtId };
}
const webhook = (s: { org: string }, token: string, body: unknown, org = s.org) => handleCollectionAsaasWebhook({ db: app, secretKey: key, now: () => at }, org, token, JSON.stringify(body));
const event = (id: string, kind: string, payment: string, value = 100) => ({ id, event: kind, dateCreated: "2026-12-04 15:00:00", payment: { id: payment, value } });
const paymentEvents = (org: string) => run(org, (q) => q.one<{ n: number }>("select count(*)::int as n from collection_events where kind = 'payment'"));

describe("Recupera real: desligado por padrão e atrás do gate", () => {
  it("sem a chave da escola nada chama o Asaas, mesmo com o módulo de cobrança ligado", async () => {
    const s = await school();
    await run(s.org, (q) => confirmCollectionImport(q, csv("R-1"), s.actor, at));
    const id = (await run(s.org, (q) => q.one<{ id: string }>("select id from collection_debts")))!.id;
    expect(await run(s.org, collectionRealSettings)).toMatchObject({ enabled: false, environment: "sandbox", hasApiKey: false, gateConfirmedAt: null });
    await expect(generateCollectionCharge(s.deps, s.org, id, s.actor)).rejects.toThrow("real_disabled");
    expect(s.asaas.calls).toHaveLength(0);
    expect(await run(s.org, (q) => q.one("select count(*)::int as n from collection_charges"))).toEqual({ n: 0 });
  });

  it("ligar exige módulo ligado, gate confirmado na versão vigente e chave do Asaas, e registra o ator", async () => {
    const off = await school({ module: false });
    await expect(turnOn(off)).rejects.toThrow("module_disabled");
    const s = await school();
    await expect(run(s.org, (q) => saveCollectionRealSettings(q, { enabled: true, apiKey: API_KEY }, key, s.actor, at))).rejects.toThrow("legal_gate_required");
    await expect(run(s.org, (q) => saveCollectionRealSettings(q, { enabled: true, confirmGate: true, gateVersion: "texto-antigo", apiKey: API_KEY }, key, s.actor, at))).rejects.toThrow("legal_gate_required");
    await expect(run(s.org, (q) => saveCollectionRealSettings(q, { enabled: true, confirmGate: true, gateVersion: COLLECTION_REAL_GATE_VERSION }, key, s.actor, at))).rejects.toThrow("api_key_required");
    expect((await run(s.org, collectionRealSettings)).enabled).toBe(false);
    const saved = await turnOn(s);
    expect(saved).toMatchObject({ enabled: true, gateConfirmedBy: s.actor, gateConfirmedAt: at, hasApiKey: true, hasWebhookToken: true });
    expect(saved.webhookToken).toMatch(/^[0-9a-f]{64}$/);
    // Segredos cifrados em repouso: nem a chave nem o token aparecem em claro no banco.
    const stored = (await run(s.org, (q) => q.one<{ k: string; t: string }>("select api_key_enc as k, webhook_token_enc as t from collection_real_settings")))!;
    expect(stored.k).not.toContain(API_KEY);
    expect(stored.t).not.toContain(saved.webhookToken!);
    // O token só volta em claro quando nasce: salvar de novo não o repete.
    expect((await turnOn(s)).webhookToken).toBeNull();
    const events = await run(s.org, (q) => q.many<{ kind: string; actor_user_id: string | null }>("select kind, actor_user_id from organization_events where kind = 'collection_real_changed'"));
    expect(events.length).toBeGreaterThanOrEqual(2);
    expect(events[0]!.actor_user_id).toBe(s.actor);
  });

  it("gate de versão antiga volta a desligar a chave, e desligar o módulo desliga a chave junto", async () => {
    const s = await ready();
    expect((await run(s.org, collectionRealSettings)).enabled).toBe(true);
    await run(s.org, (q) => q.exec("update collection_real_settings set gate_version = 'texto-antigo'"));
    expect((await run(s.org, collectionRealSettings)).enabled).toBe(false);
    await expect(generateCollectionCharge(s.deps, s.org, s.debtId, s.actor)).rejects.toThrow("real_disabled");
    await run(s.org, (q) => q.exec("update collection_real_settings set gate_version = $1", [COLLECTION_REAL_GATE_VERSION]));
    expect((await run(s.org, collectionRealSettings)).enabled).toBe(true);
    await run(s.org, (q) => saveCollectionSettings(q, { enabled: false }, s.actor, at));
    expect(await run(s.org, (q) => q.one("select enabled from collection_real_settings"))).toEqual({ enabled: false });
    expect((await run(s.org, collectionRealSettings)).enabled).toBe(false);
  });

  it("o banco recusa ligar sem gate ou fora do sandbox", async () => {
    const s = await school();
    await expect(run(s.org, (q) => q.exec("insert into collection_real_settings (organization_id, enabled, updated_at) values ($1, true, $2)", [s.org, at]))).rejects.toThrow(/check/);
    await expect(run(s.org, (q) => q.exec("insert into collection_real_settings (organization_id, environment, updated_at) values ($1, 'production', $2)", [s.org, at]))).rejects.toThrow(/check/);
  });
});

describe("Recupera real: gerar a cobrança no sandbox", () => {
  it("chama só o sandbox, manda só nome e valor, e o clique repetido não gera segunda cobrança", async () => {
    const s = await ready();
    const first = await generateCollectionCharge(s.deps, s.org, s.debtId, s.actor);
    expect(first).toMatchObject({ created: true, asaasChargeId: "pay_sandbox_2", invoiceUrl: "https://sandbox.asaas.com/i/2" });
    expect(s.asaas.calls.map((c) => c.url)).toEqual([`${COLLECTION_ASAAS_SANDBOX_BASE}/customers`, `${COLLECTION_ASAAS_SANDBOX_BASE}/payments`]);
    expect(s.asaas.calls.every((c) => c.url.startsWith("https://api-sandbox.asaas.com/") && c.headers.access_token === API_KEY)).toBe(true);
    expect(s.asaas.calls[0]!.body).toEqual({ name: "Pessoa fictícia" });
    expect(s.asaas.calls[1]!.body).toMatchObject({ value: 100, dueDate: "2026-12-04", externalReference: s.debtId });
    expect(JSON.stringify(s.asaas.calls)).not.toContain("5531999990300");
    const again = await generateCollectionCharge(s.deps, s.org, s.debtId, s.actor);
    expect(again).toMatchObject({ created: false, asaasChargeId: "pay_sandbox_2" });
    expect(s.asaas.calls).toHaveLength(2);
    expect(await run(s.org, (q) => q.one("select count(*)::int as n from collection_charges"))).toEqual({ n: 1 });
    expect((await run(s.org, (q) => collectionOverview(q, at))).debts[0]).toMatchObject({ chargeStatus: "pending", chargeUrl: "https://sandbox.asaas.com/i/2" });
  });

  it("descarta link de cobrança que não seja https no host do sandbox (javascript:, http:, outro host) e o banco também recusa", async () => {
    for (const bad of ["javascript:alert(1)", "http://sandbox.asaas.com/i/1", "https://evil.example/i/1"]) {
      const s = await ready();
      s.asaas.invoice(bad);
      const made = await generateCollectionCharge(s.deps, s.org, s.debtId, s.actor);
      expect(made).toMatchObject({ created: true, invoiceUrl: null });
      expect(await run(s.org, (q) => q.one("select invoice_url from collection_charges"))).toEqual({ invoice_url: null });
      expect((await run(s.org, (q) => collectionOverview(q, at))).debts[0]!.chargeUrl).toBeNull();
    }
    const s = await ready();
    await expect(run(s.org, (q) => q.exec("insert into collection_charges (organization_id, debt_id, asaas_charge_id, amount_cents, due_on, status, invoice_url, created_at, updated_at) values ($1,$2,'p',100,'2026-12-10','pending','javascript:alert(1)',$3,$3)", [s.org, s.debtId, at]))).rejects.toThrow(/check/);
  });

  it("recusa débito suspenso ou pago, e falha do Asaas não deixa cobrança pela metade", async () => {
    const s = await ready();
    s.asaas.fail(true);
    await expect(generateCollectionCharge(s.deps, s.org, s.debtId, s.actor)).rejects.toThrow("asaas_unavailable");
    expect(await run(s.org, (q) => q.one("select count(*)::int as n from collection_charges"))).toEqual({ n: 0 });
    s.asaas.fail(false);
    await run(s.org, (q) => recordCollectionAction(q, s.debtId, { kind: "dispute" }, s.actor, at));
    await expect(generateCollectionCharge(s.deps, s.org, s.debtId, s.actor)).rejects.toThrow("debt_suspended");
    await run(s.org, (q) => q.exec("update collection_debts set disputed = false, status = 'paid'"));
    await expect(generateCollectionCharge(s.deps, s.org, s.debtId, s.actor)).rejects.toThrow("debt_paid");
    await expect(generateCollectionCharge(s.deps, s.org, randomUUID(), s.actor)).rejects.toThrow("not_found");
  });

  it("não gera cobrança para a escola que está com o módulo desligado, e a outra escola não vê a cobrança", async () => {
    const a = await ready("R-A");
    const b = await ready("R-B");
    await generateCollectionCharge(a.deps, a.org, a.debtId, a.actor);
    expect(await run(b.org, (q) => q.one("select count(*)::int as n from collection_charges"))).toEqual({ n: 0 });
    await expect(generateCollectionCharge(b.deps, b.org, a.debtId, b.actor)).rejects.toThrow("not_found");
  });
});

describe("Recupera real: webhook e conciliação", () => {
  it("recusa token errado, escola desconhecida, chave desligada e corpo inválido", async () => {
    const s = await ready();
    const body = event("evt_1", "PAYMENT_RECEIVED", "pay_x");
    expect((await webhook(s, "token-errado", body)).status).toBe(401);
    expect((await webhook(s, "", body)).status).toBe(401);
    expect((await webhook(s, s.token, body, randomUUID())).status).toBe(401);
    expect((await webhook(s, s.token, body, "nao-e-uuid")).status).toBe(401);
    // O token de outra escola não vale aqui.
    const other = await ready("R-O");
    expect((await webhook(s, other.token, body)).status).toBe(401);
    expect((await handleCollectionAsaasWebhook({ db: app, secretKey: key, now: () => at }, s.org, s.token, "{não é json")).status).toBe(400);
    expect((await webhook(s, s.token, { id: "x", event: "PAYMENT_RECEIVED", dateCreated: "2026-12-04 15:00:00" })).status).toBe(400);
    await run(s.org, (q) => saveCollectionRealSettings(q, { enabled: false }, key, s.actor, at));
    expect((await webhook(s, s.token, body)).status).toBe(403);
    expect(await run(s.org, (q) => q.one("select count(*)::int as n from collection_asaas_events"))).toEqual({ n: 0 });
  });

  it("concilia o pagamento com o débito uma vez só, mesmo com evento repetido e dois eventos do mesmo pagamento", async () => {
    const s = await ready();
    const charge = await generateCollectionCharge(s.deps, s.org, s.debtId, s.actor);
    const first = await webhook(s, s.token, event("evt_a", "PAYMENT_RECEIVED", charge.asaasChargeId));
    expect(first).toEqual({ status: 200, body: { ok: true, data: { received: true, repeated: false, outcome: "reconciled" } } });
    expect((await webhook(s, s.token, event("evt_a", "PAYMENT_RECEIVED", charge.asaasChargeId))).body.data).toMatchObject({ repeated: true, outcome: "reconciled" });
    expect((await webhook(s, s.token, event("evt_b", "PAYMENT_CONFIRMED", charge.asaasChargeId))).body.data).toMatchObject({ repeated: false, outcome: "reconciled" });
    expect(await paymentEvents(s.org)).toEqual({ n: 1 });
    expect(await run(s.org, (q) => q.one("select status, promised_on from collection_debts"))).toEqual({ status: "paid", promised_on: null });
    expect(await run(s.org, (q) => q.one("select status, received_at from collection_charges"))).toEqual({ status: "received", received_at: at });
    expect(await run(s.org, (q) => q.one("select amount_cents from collection_events where kind = 'payment'"))).toEqual({ amount_cents: "10000" });
    const indicators = await run(s.org, (q) => collectionIndicators(q, { from: "2026-12-01", until: "2026-12-31" }, at));
    expect(indicators.charges).toEqual({ generated: { count: 1, amountCents: 10000 }, received: { count: 1, amountCents: 10000 }, open: { count: 0, amountCents: 0 } });
    expect(indicators.reconciled).toEqual({ count: 1, amountCents: 10000 });
    // Pago, o débito não aceita nova cobrança.
    await expect(generateCollectionCharge(s.deps, s.org, s.debtId, s.actor)).rejects.toThrow("debt_paid");
  });

  it("evento fora de ordem não ressuscita o pagamento: confirmada → estornada → confirmação nova não quita de novo", async () => {
    const s = await ready();
    const charge = await generateCollectionCharge(s.deps, s.org, s.debtId, s.actor);
    expect((await webhook(s, s.token, event("evt_c1", "PAYMENT_CONFIRMED", charge.asaasChargeId))).body.data).toMatchObject({ outcome: "reconciled" });
    expect((await webhook(s, s.token, event("evt_f1", "PAYMENT_REFUNDED", charge.asaasChargeId))).body.data).toMatchObject({ outcome: "refunded" });
    expect((await webhook(s, s.token, event("evt_c2", "PAYMENT_CONFIRMED", charge.asaasChargeId))).body.data).toMatchObject({ repeated: false, outcome: "ignored" });
    expect((await webhook(s, s.token, event("evt_r2", "PAYMENT_RECEIVED", charge.asaasChargeId))).body.data).toMatchObject({ outcome: "ignored" });
    expect((await webhook(s, s.token, event("evt_o2", "PAYMENT_OVERDUE", charge.asaasChargeId))).body.data).toMatchObject({ outcome: "ignored" });
    expect((await webhook(s, s.token, event("evt_f2", "PAYMENT_REFUNDED", charge.asaasChargeId))).body.data).toMatchObject({ outcome: "ignored" });
    expect(await run(s.org, (q) => q.one("select status from collection_debts"))).toEqual({ status: "open" });
    expect(await run(s.org, (q) => q.one("select status from collection_charges"))).toEqual({ status: "refunded" });
    expect(await paymentEvents(s.org)).toEqual({ n: 1 });
    // Vencida depois de recebida também não volta atrás.
    const t = await ready("R-2");
    const c2 = await generateCollectionCharge(t.deps, t.org, t.debtId, t.actor);
    await webhook(t, t.token, event("e1", "PAYMENT_RECEIVED", c2.asaasChargeId));
    expect((await webhook(t, t.token, event("e2", "PAYMENT_OVERDUE", c2.asaasChargeId))).body.data).toMatchObject({ outcome: "ignored" });
    expect(await run(t.org, (q) => q.one("select status from collection_charges"))).toEqual({ status: "received" });
    // Estornada, a escola pode gerar uma cobrança nova para o débito reaberto.
    await run(s.org, (q) => q.exec("update collection_debts set divergent = false"));
    expect(await generateCollectionCharge(s.deps, s.org, s.debtId, s.actor)).toMatchObject({ created: true });
  });

  it("valor diferente do cobrado não quita: suspende e abre tarefa para uma pessoa", async () => {
    const s = await ready();
    const charge = await generateCollectionCharge(s.deps, s.org, s.debtId, s.actor);
    expect((await webhook(s, s.token, event("evt_v", "PAYMENT_RECEIVED", charge.asaasChargeId, 99.5))).body.data).toMatchObject({ outcome: "divergent" });
    expect(await run(s.org, (q) => q.one("select status, divergent from collection_debts"))).toEqual({ status: "open", divergent: true });
    expect(await run(s.org, (q) => q.one("select status from collection_charges"))).toEqual({ status: "pending" });
    expect((await run(s.org, (q) => collectionOverview(q, at))).tasks.map((t) => t.reason)).toEqual(["divergent"]);
    expect(await paymentEvents(s.org)).toEqual({ n: 0 });
  });

  it("vencida, estornada e desconhecida têm destino próprio; estorno reabre o débito", async () => {
    const s = await ready();
    const charge = await generateCollectionCharge(s.deps, s.org, s.debtId, s.actor);
    expect((await webhook(s, s.token, event("evt_o", "PAYMENT_OVERDUE", charge.asaasChargeId))).body.data).toMatchObject({ outcome: "overdue" });
    expect(await run(s.org, (q) => q.one("select status from collection_charges"))).toEqual({ status: "overdue" });
    expect((await webhook(s, s.token, event("evt_r", "PAYMENT_RECEIVED", charge.asaasChargeId))).body.data).toMatchObject({ outcome: "reconciled" });
    expect((await webhook(s, s.token, event("evt_f", "PAYMENT_REFUNDED", charge.asaasChargeId))).body.data).toMatchObject({ outcome: "refunded" });
    expect(await run(s.org, (q) => q.one("select status, divergent from collection_debts"))).toEqual({ status: "open", divergent: true });
    expect(await run(s.org, (q) => q.one("select status from collection_charges"))).toEqual({ status: "refunded" });
    expect((await webhook(s, s.token, event("evt_u", "PAYMENT_RECEIVED", "pay_que_nao_existe"))).body.data).toMatchObject({ outcome: "unmatched" });
    expect((await webhook(s, s.token, { id: "evt_s", event: "SUBSCRIPTION_CREATED", dateCreated: "2026-12-04 15:00:00" })).body.data).toMatchObject({ outcome: "ignored" });
  });

  it("pagamento que o arquivo da escola já quitou só marca a cobrança, sem registrar pagamento duas vezes", async () => {
    const s = await ready();
    const charge = await generateCollectionCharge(s.deps, s.org, s.debtId, s.actor);
    await run(s.org, (q) => q.exec("update collection_debts set status = 'paid'"));
    await run(s.org, (q) => q.exec("insert into collection_events (organization_id, debt_id, kind, at, amount_cents) values ($1,$2,'payment',$3,10000)", [s.org, s.debtId, at]));
    await webhook(s, s.token, event("evt_p", "PAYMENT_RECEIVED", charge.asaasChargeId));
    expect(await paymentEvents(s.org)).toEqual({ n: 1 });
    expect(await run(s.org, (q) => q.one("select status from collection_charges"))).toEqual({ status: "received" });
  });

  it("a cobrança sai junto com o apagamento do débito (cascata) e do módulo", async () => {
    const s = await ready();
    const charge = await generateCollectionCharge(s.deps, s.org, s.debtId, s.actor);
    await run(s.org, (q) => saveCollectionSettings(q, { enabled: false }, s.actor, at));
    expect(await run(s.org, (q) => q.one("select count(*)::int as n from collection_charges"))).toEqual({ n: 0 });
    expect((await webhook(s, s.token, event("evt_d", "PAYMENT_RECEIVED", charge.asaasChargeId))).status).toBe(403);
  });
});
