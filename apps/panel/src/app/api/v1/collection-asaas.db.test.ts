import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { COLLECTION_CSV_COLUMNS, COLLECTION_DISCLAIMER_VERSION, COLLECTION_REAL_GATE_VERSION, withOrg } from "@ozavo/core";
import { NOW, call, createOrganization, createUser, startPanel } from "../../../../test/kit";
import { GET as overview, PUT as settings } from "./collection/route";
import { GET as realGet, PUT as realPut } from "./collection/real/route";
import { POST as charge } from "./collection/debts/[id]/charge/route";
import { POST as importCsv } from "./collection/import/route";
import { GET as indicators } from "./collection/indicators/route";
import { PUT as putSetting } from "./settings/[key]/route";
import { POST as webhook } from "./webhooks/asaas-recupera/[org]/route";

const panel = startPanel();
let org: string; let owner: string; let operator: string; let finance: string; let manager: string; let debtId: string;
const csv = `${COLLECTION_CSV_COLUMNS.join(",")}\nT-1,Pessoa fictícia,+5531999990211,2026-02-20,100.00,aberto,https://pay.example.com/t1,${NOW.toISOString()}`;
const asaasCalls: string[] = [];
const hook = (token: string, body: unknown, id = org) => call(webhook, { method: "POST", params: { org: id }, headers: { "asaas-access-token": token }, body });

beforeAll(async () => {
  org = await createOrganization(panel.app, "Recupera API");
  owner = (await createUser(panel.app, org, "owner")).cookie;
  operator = (await createUser(panel.app, org, "operator")).cookie;
  finance = (await createUser(panel.app, org, "finance")).cookie;
  manager = (await createUser(panel.app, org, "manager")).cookie;
  panel.voice.respond = (url) => {
    asaasCalls.push(url);
    return Response.json(url.endsWith("/customers") ? { id: "cus_sandbox_1" } : { id: "pay_sandbox_1", invoiceUrl: "https://sandbox.asaas.com/i/1" });
  };
});
afterAll(() => panel.close());

describe("Recupera real API", () => {
  it("nasce desligado: só dono e administrador veem e operam, e gerar cobrança sem a chave não chama o Asaas", async () => {
    expect((await call(realGet)).status).toBe(401);
    for (const cookie of [operator, finance, manager]) {
      expect((await call(realGet, { cookie })).status).toBe(403);
      expect((await call(realPut, { method: "PUT", cookie, body: { enabled: false } })).status).toBe(403);
      expect((await call(charge, { method: "POST", cookie, params: { id: "00000000-0000-4000-8000-000000000000" } })).status).toBe(403);
    }
    // Com o módulo de cobrança desligado a chave nem liga.
    expect((await call(realPut, { method: "PUT", cookie: owner, body: { enabled: true, confirmGate: true, gateVersion: COLLECTION_REAL_GATE_VERSION, apiKey: "sandbox-key-inventada" } })).code).toBe("module_disabled");
    expect((await call(settings, { method: "PUT", cookie: owner, body: { enabled: true, accept: true, disclaimerVersion: COLLECTION_DISCLAIMER_VERSION } })).status).toBe(200);
    await call(importCsv, { method: "POST", cookie: owner, body: { csv, confirm: true } });
    debtId = (await withOrg(panel.app, org, (q) => q.one<{ id: string }>("select id from collection_debts")))!.id;
    const off = await call(realGet, { cookie: owner });
    expect(off.data).toMatchObject({ enabled: false, environment: "sandbox", hasApiKey: false, webhookUrl: `https://panel.test/api/v1/webhooks/asaas-recupera/${org}` });
    const refused = await call(charge, { method: "POST", cookie: owner, params: { id: debtId } });
    expect(refused.status).toBe(409); expect(refused.code).toBe("real_disabled");
    expect(asaasCalls).toEqual([]);
  });

  it("liga com o gate, gera a cobrança no sandbox, recebe o webhook e mostra a conciliação", async () => {
    expect((await call(realPut, { method: "PUT", cookie: owner, body: { enabled: true, apiKey: "sandbox-key-inventada" } })).code).toBe("legal_gate_required");
    const on = await call(realPut, { method: "PUT", cookie: owner, body: { enabled: true, confirmGate: true, gateVersion: COLLECTION_REAL_GATE_VERSION, apiKey: "sandbox-key-inventada" } });
    expect(on.status).toBe(200);
    const token = (on.data as { webhookToken: string }).webhookToken;
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(on.text).not.toContain("sandbox-key-inventada");
    expect((await call(realGet, { cookie: owner })).text).not.toContain(token);

    const made = await call(charge, { method: "POST", cookie: owner, params: { id: debtId } });
    expect(made.status).toBe(200); expect(made.data).toMatchObject({ created: true, asaasChargeId: "pay_sandbox_1" });
    expect(asaasCalls).toEqual(["https://api-sandbox.asaas.com/v3/customers", "https://api-sandbox.asaas.com/v3/payments"]);
    expect((await call(charge, { method: "POST", cookie: owner, params: { id: debtId } })).data).toMatchObject({ created: false });
    expect(asaasCalls).toHaveLength(2);
    // O link da cobrança vai a dono e administrador; o financeiro (só leitura) vê a situação, não o link.
    expect((await call(putSetting, { method: "PUT", cookie: owner, params: { key: "profile.finance_enabled" }, body: { value: true } })).status).toBe(200);
    expect((await call(overview, { cookie: owner })).data).toMatchObject({ debts: [{ chargeStatus: "pending", chargeUrl: "https://sandbox.asaas.com/i/1" }] });
    const seen = await call(overview, { cookie: finance });
    expect(seen.text).toContain('"chargeStatus":"pending"'); expect(seen.text).not.toContain("sandbox.asaas.com");

    const event = { id: "evt_1", event: "PAYMENT_RECEIVED", dateCreated: "2026-03-01 15:00:00", payment: { id: "pay_sandbox_1", value: 100 } };
    expect((await hook("token-errado", event)).status).toBe(401);
    expect((await hook(token, event, "00000000-0000-4000-8000-000000000000")).status).toBe(401);
    expect((await hook(token, event)).data).toMatchObject({ received: true, repeated: false, outcome: "reconciled" });
    expect((await hook(token, event)).data).toMatchObject({ repeated: true });
    const report = await call(indicators, { cookie: owner, query: "?from=2026-02-01&until=2026-03-31" });
    expect(report.data).toMatchObject({ reconciled: { count: 1, amountCents: 10000 }, charges: { generated: { count: 1 }, received: { count: 1, amountCents: 10000 }, open: { count: 0 } } });
    expect((await call(overview, { cookie: owner })).data).toMatchObject({ debts: [{ status: "paid", chargeStatus: "received" }] });
  });

  it("desligar a chave fecha o webhook e a geração, e o Asaas fora do ar vira 502 sem cobrança", async () => {
    const token = (await call(realPut, { method: "PUT", cookie: owner, body: { enabled: true, rotateWebhookToken: true } })).data as { webhookToken: string };
    expect(token.webhookToken).toMatch(/^[0-9a-f]{64}$/);
    await withOrg(panel.app, org, (q) => q.exec("update collection_debts set status = 'open'"));
    panel.voice.respond = () => new Response("{}", { status: 503 });
    const down = await call(charge, { method: "POST", cookie: owner, params: { id: debtId } });
    expect(down.status).toBe(502); expect(down.code).toBe("asaas_unavailable");
    expect((await call(realPut, { method: "PUT", cookie: owner, body: { enabled: false } })).status).toBe(200);
    expect((await hook(token.webhookToken, { id: "evt_2", event: "PAYMENT_RECEIVED", dateCreated: "2026-03-01 15:00:00", payment: { id: "pay_sandbox_1", value: 100 } })).status).toBe(403);
    expect((await call(charge, { method: "POST", cookie: owner, params: { id: debtId } })).code).toBe("real_disabled");
  });
  it("falha do banco no webhook vira 503 e fica no stderr, sem corpo e sem token (t969, A6)", async () => {
    const token = (await call(realPut, { method: "PUT", cookie: owner, body: { enabled: true, rotateWebhookToken: true } })).data as { webhookToken: string };
    const written: string[] = [];
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
      written.push(String(chunk));
      return true;
    });
    const realDb = panel.deps.db;
    // Um banco que cai: a mensagem do erro carrega o token de propósito, para provar que ela não é copiada.
    panel.deps.db = new Proxy(realDb, { get: () => { throw new Error(`connection lost ${token.webhookToken}`); } });
    try {
      const result = await hook(token.webhookToken, { id: "evt_segredo_do_corpo", event: "PAYMENT_RECEIVED", dateCreated: "2026-03-01 15:00:00", payment: { id: "pay_x", value: 1 } });
      expect(result.status).toBe(503);
    } finally {
      panel.deps.db = realDb;
      stderr.mockRestore();
    }
    const log = written.join("");
    expect(log).toContain("asaas-recupera webhook failed");
    expect(log).not.toContain(token.webhookToken);
    expect(log).not.toContain("evt_segredo_do_corpo");
  });
});
