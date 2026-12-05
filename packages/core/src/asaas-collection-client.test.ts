import { describe, expect, it } from "vitest";
import { asaasCollectionClient, collectionAsaasEvent } from "./asaas-client";

describe("cliente da cobrança do Recupera", () => {
  it("só fala com o sandbox e manda só nome e valor", async () => {
    const urls: string[] = [];
    const bodies: unknown[] = [];
    const fetcher: typeof fetch = async (input, init) => { urls.push(String(input)); bodies.push(JSON.parse(String(init?.body))); return Response.json({ id: "x_1" }); };
    const client = asaasCollectionClient("chave-inventada", fetcher);
    const customer = await client.createCustomer("Pessoa fictícia");
    await client.createPayment({ customer, valueCents: 12345, dueDate: "2026-12-10", description: "Débito R-1", externalReference: "d1" });
    expect(urls).toEqual(["https://api-sandbox.asaas.com/v3/customers", "https://api-sandbox.asaas.com/v3/payments"]);
    expect(bodies[0]).toEqual({ name: "Pessoa fictícia" });
    expect(bodies[1]).toMatchObject({ value: 123.45, billingType: "UNDEFINED" });
  });
  it("descarta link de fatura que não seja https no host do sandbox", async () => {
    for (const [bad, expected] of [["javascript:alert(1)", undefined], ["http://sandbox.asaas.com/i/1", undefined], ["https://evil.example/i/1", undefined], ["https://sandbox.asaas.com/i/1", "https://sandbox.asaas.com/i/1"]] as const) {
      const client = asaasCollectionClient("chave-inventada", async () => Response.json({ id: "pay_1", invoiceUrl: bad }));
      expect((await client.createPayment({ customer: "c", valueCents: 100, dueDate: "2026-12-10", description: "d", externalReference: "x" })).invoiceUrl).toBe(expected);
    }
  });
  it("erro do provedor não vaza corpo nem chave", async () => {
    const client = asaasCollectionClient("chave-inventada", async () => new Response("segredo-do-provedor", { status: 500 }));
    await expect(client.createCustomer("A")).rejects.toThrow(/^Asaas API unavailable$/);
  });
  it("valida o evento de pagamento", () => {
    expect(collectionAsaasEvent.safeParse({ id: "e", event: "PAYMENT_RECEIVED", dateCreated: "2026-12-04 15:00:00", payment: { id: "p", value: 0 } }).success).toBe(false);
    expect(collectionAsaasEvent.safeParse({ id: "e", event: "PAYMENT_RECEIVED", dateCreated: "2026-12-04 15:00:00", payment: { id: "p", value: 10 } }).success).toBe(true);
  });
});
