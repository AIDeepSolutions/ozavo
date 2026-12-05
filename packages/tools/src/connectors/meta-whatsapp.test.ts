import { describe, expect, it } from "vitest";
import { fakeFetch, fakeLookup, permitFor } from "../../test/helpers";
import { metaSignature, parseMetaWebhook, sendViaMeta, verifyMetaSignature, type MetaWhatsAppConnector } from "./meta-whatsapp";
import { sendWhatsApp } from "./whatsapp";

const ORG = "0b9f4f0e-3a51-4c0f-9d53-6f1f8a1c2d3e";
const connector: MetaWhatsAppConnector = { type: "meta", organizationId: ORG, phoneNumberId: "123456789", businessAccountId: "987654321", accessToken: "fake-access-token", appSecret: "fake-app-secret", enabled: true };

describe("WhatsApp oficial Meta", () => {
  it("assina e valida o webhook sem aceitar assinatura alterada", () => {
    const body = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
    const signature = metaSignature(body, connector.appSecret);
    expect(verifyMetaSignature(body, signature, connector.appSecret)).toBe(true);
    expect(verifyMetaSignature(`${body} `, signature, connector.appSecret)).toBe(false);
    expect(verifyMetaSignature(body, null, connector.appSecret)).toBe(false);
  });

  it("extrai texto recebido e status de entrega", () => {
    const parsed = parseMetaWebhook(JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "biz", changes: [{ field: "messages", value: { metadata: { phone_number_id: connector.phoneNumberId }, messages: [{ id: "wamid.in", from: "5511999998888", timestamp: "1796500000", type: "text", text: { body: "Olá" } }], statuses: [{ id: "wamid.out", status: "delivered", timestamp: "1796500001" }] } }] }] }));
    expect(parsed.messages[0]).toMatchObject({ messageId: "wamid.in", phone: "+5511999998888", text: "Olá", phoneNumberId: connector.phoneNumberId });
    expect(parsed.statuses[0]).toMatchObject({ messageId: "wamid.out", status: "delivered", phoneNumberId: connector.phoneNumberId });
  });

  it("envia texto pela Graph API somente com passe e chave ligada", async () => {
    const net = fakeFetch(() => new Response(JSON.stringify({ messages: [{ id: "wamid.sent" }] }), { status: 200 }));
    const permit = await permitFor("+5511999998888", ORG);
    await expect(sendViaMeta(connector, { to: "+5511999998888", text: "Resposta segura", idempotencyKey: "wamid.in" }, permit, { fetch: net.fetch, lookup: fakeLookup() })).resolves.toBe("wamid.sent");
    expect(net.requests[0]).toMatchObject({ method: "POST", body: { messaging_product: "whatsapp", to: "5511999998888", type: "text", text: { body: "Resposta segura" } } });
    const off = { ...connector, enabled: false };
    const second = await permitFor("+5511999998888", ORG);
    await expect(sendViaMeta(off, { to: "+5511999998888", text: "não sai" }, second, { fetch: net.fetch, lookup: fakeLookup() })).rejects.toThrow(/desligado/);
  });

  it("envia template aprovado fora da janela de sessão", async () => {
    const net = fakeFetch(() => new Response(JSON.stringify({ messages: [{ id: "wamid.template" }] }), { status: 200 }));
    const permit = await permitFor("+5511999998888", ORG);
    await expect(sendViaMeta(connector, { to: "+5511999998888", template: { name: "resposta_fora_da_janela", language: "pt_BR" } }, permit, { fetch: net.fetch, lookup: fakeLookup() })).resolves.toBe("wamid.template");
    expect(net.requests[0]?.body).toMatchObject({ type: "template", template: { name: "resposta_fora_da_janela", language: { code: "pt_BR" } } });
  });

  it("preserva o wamid no contrato compartilhado de envio", async () => {
    const net = fakeFetch(() => new Response(JSON.stringify({ messages: [{ id: "wamid.contract" }] }), { status: 200 }));
    const permit = await permitFor("+5511999998888", ORG);
    await expect(sendWhatsApp(connector, { to: "+5511999998888", text: "resposta" }, permit, { fetch: net.fetch, lookup: fakeLookup() })).resolves.toEqual({ addressVerified: true, messageId: "wamid.contract" });
  });
});
