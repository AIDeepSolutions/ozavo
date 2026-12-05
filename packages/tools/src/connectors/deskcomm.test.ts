import { describe, expect, it } from "vitest";
import { fakeFetch, fakeLookup, permitFor } from "../../test/helpers";
import { sendViaDeskcomm } from "./deskcomm";
import { sendWhatsApp, type WhatsAppConnector, type WhatsAppMessage } from "./whatsapp";

const TOKEN = "token-do-conector";
const ORG = "0b9f4f0e-3a51-4c0f-9d53-6f1f8a1c2d3e";
const DESKCOMM: WhatsAppConnector = { type: "deskcomm", url: "https://crm.example.test/api/v1/messages", token: TOKEN, organizationId: ORG };
const WEBHOOK: WhatsAppConnector = { type: "webhook", url: "https://hooks.example.test/aviso", token: TOKEN, organizationId: ORG };

function enviar(connector: WhatsAppConnector, message: WhatsAppMessage, status = 200) {
  const net = fakeFetch(() => new Response("{}", { status }));
  const run = permitFor(message.to, ORG).then((permit) => sendWhatsApp(connector, message, permit, { fetch: net.fetch, lookup: fakeLookup() }));
  return { net, run };
}

describe("conector HTTP", () => {
  it("manda número, texto e chamada, com o token", async () => {
    const message = { to: "+5511900000000", text: "Sua remarcação ficou para sexta.", callId: "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0" };
    const { net, run } = enviar(DESKCOMM, message);
    await run;

    const [request] = net.requests;
    expect(request?.url).toBe(DESKCOMM.url);
    expect(request?.method).toBe("POST");
    expect(request?.body).toEqual(message);
    expect(request?.headers).toEqual({ authorization: `Bearer ${TOKEN}`, "content-type": "application/json" });
  });

  it("manda Idempotency-Key quando o aviso tem id, e não manda quando não tem", async () => {
    const comChave = enviar(DESKCOMM, { to: "+5511900000000", text: "Oi", idempotencyKey: "8a7b6c5d-0000-4000-8000-000000000001" });
    await comChave.run;
    expect(comChave.net.requests[0]?.headers["idempotency-key"]).toBe("8a7b6c5d-0000-4000-8000-000000000001");

    const semChave = enviar(DESKCOMM, { to: "+5511900000000", text: "Oi" });
    await semChave.run;
    expect(semChave.net.requests[0]?.headers).not.toHaveProperty("idempotency-key");
  });

  it("o conector webhook fala o mesmo formato do deskcomm", async () => {
    const comChave = enviar(WEBHOOK, { to: "+5511900000000", text: "Oi", idempotencyKey: "8a7b6c5d-0000-4000-8000-000000000002" });
    await comChave.run;

    const [request] = comChave.net.requests;
    expect(request?.url).toBe(WEBHOOK.url);
    expect(request?.body).toEqual({ to: "+5511900000000", text: "Oi", callId: null });
    expect(request?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(request?.headers["idempotency-key"]).toBe("8a7b6c5d-0000-4000-8000-000000000002");
  });

  it("recusa destino que responde fora de 2xx", async () => {
    const { run } = enviar(DESKCOMM, { to: "+5511900000000", text: "Oi" }, 502);
    await expect(run).rejects.toThrow("answered HTTP 502");
  });

  it("o envio cru recusa passe forjado, de outra organização ou já usado (t876 M1/M2)", async () => {
    const message = { to: "+5511900000000", text: "Oi" };
    const net = fakeFetch();
    const raw = (permit: Parameters<typeof sendViaDeskcomm>[2]) => sendViaDeskcomm(DESKCOMM as Parameters<typeof sendViaDeskcomm>[0], message, permit, { fetch: net.fetch, lookup: fakeLookup() });
    await expect(raw({ organizationId: ORG, to: message.to, channel: "whatsapp", audience: "contact" })).rejects.toThrow(/not issued/);
    await expect(raw(await permitFor(message.to, "11111111-2222-4333-8444-555555555555"))).rejects.toThrow(/another organization/);
    expect(net.requests).toEqual([]);
    const once = await permitFor(message.to, ORG);
    await raw(once);
    await expect(raw(once)).rejects.toThrow(/already used/);
    expect(net.requests).toHaveLength(1);
    // pelo sendWhatsApp, o mesmo passe gasto também não envia
    await expect(sendWhatsApp(WEBHOOK, message, once, { fetch: net.fetch, lookup: fakeLookup() })).rejects.toThrow(/already used/);
    expect(net.requests).toHaveLength(1);
  });
});

