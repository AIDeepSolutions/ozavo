import { describe, expect, it } from "vitest";
import { chargeHref } from "./collection-link";

describe("chargeHref", () => {
  it("aceita só https no host de fatura do sandbox do Asaas", () => {
    expect(chargeHref("https://sandbox.asaas.com/i/abc123")).toBe("https://sandbox.asaas.com/i/abc123");
    for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "http://sandbox.asaas.com/i/1", "https://evil.example/i/1", "https://sandbox.asaas.com@evil.example/i/1", "https://user:pw@sandbox.asaas.com/i/1", "data:text/html,x", "", null, undefined]) expect(chargeHref(bad)).toBeNull();
  });
});
