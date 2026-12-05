import { describe, expect, it } from "vitest";
import { collectionInvoiceUrl } from "./collection-rules";

describe("collectionInvoiceUrl", () => {
  it("aceita só https no host de fatura do sandbox", () => {
    expect(collectionInvoiceUrl("https://sandbox.asaas.com/i/abc123")).toBe("https://sandbox.asaas.com/i/abc123");
    for (const bad of ["http://sandbox.asaas.com/i/1", "https://asaas.com/i/1", "javascript:alert(1)", "https://user:pw@sandbox.asaas.com/i/1", "https://sandbox.asaas.com:8443/i/1", 42, null]) {
      expect(collectionInvoiceUrl(bad), String(bad)).toBeNull();
    }
  });

  it("recusa @ no caminho, como o check da coluna invoice_url (t969, A7)", () => {
    // O check do banco (`[^@ ]*`) reprova; o filtro tem de recusar antes, ou o insert falha e a cobrança fica órfã.
    expect(collectionInvoiceUrl("https://sandbox.asaas.com/i/a@b")).toBeNull();
    expect(collectionInvoiceUrl("https://sandbox.asaas.com/i/%40x")).toBe("https://sandbox.asaas.com/i/%40x");
  });
});
