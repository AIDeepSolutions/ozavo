import { encryptSecret, withSystem } from "@ozavo/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { metaSignature } from "@ozavo/tools";
import { createOrganization, startPanel } from "../../../../../test/kit";
import { setServerDeps } from "../../../../server/context";
import { POST, GET } from "./whatsapp-meta/route";

const panel = startPanel();
const secretKey = panel.deps.secretKey;
const phoneId = "phone-route-fixed";
const appSecret = "route-app-secret";
let org: string;

beforeAll(async () => {
  org = await createOrganization(panel.app, "Meta webhook route");
  await withSystem(panel.app, (q) => q.exec(
    `insert into whatsapp_meta_accounts (organization_id, business_account_id, phone_number_id, access_token_enc, verify_token_enc, app_secret_enc, enabled, created_at, updated_at)
     values ($1, 'business-route', $2, $3, $4, $5, true, now(), now())`,
    [org, phoneId, encryptSecret("access", secretKey), encryptSecret("verify-route", secretKey), encryptSecret(appSecret, secretKey)],
  ));
});
afterAll(async () => { setServerDeps(undefined); await panel.close(); });

const body = (messageId = "wamid.route") => JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "biz", changes: [{ field: "messages", value: { metadata: { phone_number_id: phoneId }, messages: [{ id: messageId, from: "5511999998888", timestamp: "1796500000", type: "text", text: { body: "Oi" } }], statuses: [{ id: "wamid.sent", status: "delivered", timestamp: "1796500001" }] } }] }] });

describe("webhook oficial Meta", () => {
  it("responde ao desafio verify_token", async () => {
    const response = await GET(new Request("https://panel.test/api/v1/webhooks/whatsapp-meta?hub.mode=subscribe&hub.verify_token=verify-route&hub.challenge=abc"));
    expect(response.status).toBe(200); expect(await response.text()).toBe("abc");
  });
  it("aceita HMAC válido, enfileira entrada e atualiza entrega; rejeita HMAC inválido", async () => {
    const raw = body();
    const ok = await POST(new Request("https://panel.test/api/v1/webhooks/whatsapp-meta", { method: "POST", body: raw, headers: { "x-hub-signature-256": metaSignature(raw, appSecret) } }));
    expect(ok.status).toBe(200);
    await withSystem(panel.app, async (q) => {
      expect(await q.one("select message_id from whatsapp_meta_messages where organization_id = $1 and message_id = 'wamid.route'", [org])).toEqual({ message_id: "wamid.route" });
      await q.exec("insert into whatsapp_meta_messages (organization_id, message_id, phone_e164, direction, body, status, at) values ($1, 'wamid.sent', '+5511999998888', 'outbound', 'x', 'sent', now())", [org]);
    });
    const delivery = await POST(new Request("https://panel.test/api/v1/webhooks/whatsapp-meta", { method: "POST", body: raw, headers: { "x-hub-signature-256": metaSignature(raw, appSecret) } }));
    expect(delivery.status).toBe(200);
    expect(await withSystem(panel.app, (q) => q.one("select status from whatsapp_meta_messages where message_id = 'wamid.sent'"))).toEqual({ status: "delivered" });
    const bad = await POST(new Request("https://panel.test/api/v1/webhooks/whatsapp-meta", { method: "POST", body: body("wamid.bad"), headers: { "x-hub-signature-256": metaSignature(body("wamid.bad"), "wrong") } }));
    expect(bad.status).toBe(403);
  });

  const post = (raw: string, signature: string | null) => POST(new Request("https://panel.test/api/v1/webhooks/whatsapp-meta", { method: "POST", body: raw, headers: signature === null ? {} : { "x-hub-signature-256": signature } }));
  const count = async (sql: string, ...params: unknown[]) => Number((await withSystem(panel.app, (q) => q.one<{ n: string }>(sql, params)))?.n);

  it("recusa o desafio com verify_token errado ou sem os parâmetros (403)", async () => {
    expect((await GET(new Request("https://panel.test/w?hub.mode=subscribe&hub.verify_token=errado&hub.challenge=abc"))).status).toBe(403);
    expect((await GET(new Request("https://panel.test/w?hub.mode=subscribe&hub.challenge=abc"))).status).toBe(403);
    expect((await GET(new Request("https://panel.test/w?hub.mode=unsubscribe&hub.verify_token=verify-route&hub.challenge=abc"))).status).toBe(403);
  });

  it("recusa POST sem assinatura (403) e não grava nada", async () => {
    const raw = body("wamid.semassinatura");
    expect((await post(raw, null)).status).toBe(403);
    expect(await count("select count(*)::text as n from whatsapp_meta_messages where message_id = 'wamid.semassinatura'")).toBe(0);
  });

  it("entrega duplicada da mesma mensagem enfileira uma única resposta", async () => {
    const raw = body("wamid.duplicada");
    expect((await post(raw, metaSignature(raw, appSecret))).status).toBe(200);
    expect((await post(raw, metaSignature(raw, appSecret))).status).toBe(200);
    expect(await count("select count(*)::text as n from whatsapp_meta_messages where message_id = 'wamid.duplicada'")).toBe(1);
    expect(await count("select count(*)::text as n from tasks where organization_id = $1 and kind = 'whatsapp_text_reply' and payload->>'messageId' = 'wamid.duplicada'", org)).toBe(1);
  });

  it("status failed marca a mensagem enviada como falha", async () => {
    await withSystem(panel.app, (q) => q.exec("insert into whatsapp_meta_messages (organization_id, message_id, phone_e164, direction, body, status, at) values ($1, 'wamid.vaifalhar', '+5511999998888', 'outbound', 'x', 'sent', now())", [org]));
    const raw = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "biz", changes: [{ field: "messages", value: { metadata: { phone_number_id: phoneId }, statuses: [{ id: "wamid.vaifalhar", status: "failed", timestamp: "1796500002" }] } }] }] });
    expect((await post(raw, metaSignature(raw, appSecret))).status).toBe(200);
    expect(await withSystem(panel.app, (q) => q.one("select status from whatsapp_meta_messages where message_id = 'wamid.vaifalhar'"))).toEqual({ status: "failed" });
  });

  it("conta de outra chave (segredo ilegível) não derruba o webhook das demais: pula e registra evento", async () => {
    const broken = await createOrganization(panel.app, "Meta conta ilegível");
    await withSystem(panel.app, (q) => q.exec(
      `insert into whatsapp_meta_accounts (organization_id, business_account_id, phone_number_id, access_token_enc, verify_token_enc, app_secret_enc, enabled, created_at, updated_at)
       values ($1, 'business-broken', 'phone-broken', 'lixo', 'lixo', 'lixo', true, now(), now())`, [broken]));
    try {
      const challenge = await GET(new Request("https://panel.test/w?hub.mode=subscribe&hub.verify_token=verify-route&hub.challenge=ok"));
      expect(challenge.status).toBe(200);
      const raw = body("wamid.contailegivel");
      expect((await post(raw, metaSignature(raw, appSecret))).status).toBe(200);
      expect(await count("select count(*)::text as n from whatsapp_meta_messages where message_id = 'wamid.contailegivel' and organization_id = $1", org)).toBe(1);
      expect(await count("select count(*)::text as n from organization_events where organization_id = $1 and kind = 'whatsapp_meta_message_failed' and payload->>'reason' = 'account_secret_unreadable'", broken)).toBeGreaterThanOrEqual(1);
    } finally {
      await withSystem(panel.app, (q) => q.exec("delete from whatsapp_meta_accounts where organization_id = $1", [broken]));
    }
  });

  it("um webhook com números de duas organizações (mesmo aplicativo Meta) processa as duas contas antes de responder", async () => {
    const second = await createOrganization(panel.app, "Meta segunda conta");
    const secondPhone = "phone-route-second";
    await withSystem(panel.app, (q) => q.exec(
      `insert into whatsapp_meta_accounts (organization_id, business_account_id, phone_number_id, access_token_enc, verify_token_enc, app_secret_enc, enabled, created_at, updated_at)
       values ($1, 'business-second', $2, $3, $4, $5, true, now(), now())`,
      [second, secondPhone, encryptSecret("access2", secretKey), encryptSecret("verify-second", secretKey), encryptSecret(appSecret, secretKey)],
    ));
    try {
      const message = (id: string, phone: string) => ({ id, from: "5511999997777", timestamp: "1796500000", type: "text", text: { body: "Oi" } });
      const raw = JSON.stringify({ object: "whatsapp_business_account", entry: [
        { id: "biz1", changes: [{ field: "messages", value: { metadata: { phone_number_id: phoneId }, messages: [message("wamid.duasorgs.a", phoneId)] } }] },
        { id: "biz2", changes: [{ field: "messages", value: { metadata: { phone_number_id: secondPhone }, messages: [message("wamid.duasorgs.b", secondPhone)] } }] },
      ] });
      expect((await post(raw, metaSignature(raw, appSecret))).status).toBe(200);
      expect(await count("select count(*)::text as n from whatsapp_meta_messages where message_id = 'wamid.duasorgs.a' and organization_id = $1", org)).toBe(1);
      expect(await count("select count(*)::text as n from whatsapp_meta_messages where message_id = 'wamid.duasorgs.b' and organization_id = $1", second)).toBe(1);
      expect(await count("select count(*)::text as n from tasks where kind = 'whatsapp_text_reply' and organization_id = $1 and payload->>'messageId' = 'wamid.duasorgs.b'", second)).toBe(1);
    } finally {
      await withSystem(panel.app, (q) => q.exec("delete from whatsapp_meta_accounts where organization_id = $1", [second]));
    }
  });
});
