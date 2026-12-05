import { describe, expect, it, vi } from "vitest";
import { assertErpConnectorContract, withErpRetries } from "./erp";
import { erpCsvConnector, parseErpCsv, reconcileErpCsv } from "./erp-csv";

describe("conector ERP CSV v1", () => {
  it("valida o formato e reconcilia matrícula e pagamento sem rede", () => {
    expect(erpCsvConnector.version).toBe(1);
    const result = reconcileErpCsv(new Map([["aluno-1", { studentStatus: "enrolled", paymentStatus: "paid" }]]), "external_id,student_status,payment_status\naluno-1,enrolled,paid\naluno-2,pending,overdue");
    expect(result).toEqual({ checked: 2, divergences: [{ externalId: "aluno-2", external: { studentStatus: "pending", paymentStatus: "overdue" } }] });
    expect(() => parseErpCsv("id,status\naluno-1,enrolled")).toThrow();
  });
  it("aplica timeout e retentativa do contrato", async () => {
    let attempts = 0;
    await expect(withErpRetries(async () => { attempts += 1; throw new Error("temporário"); }, { version: 1, timeoutMs: 50, maxAttempts: 2 })).rejects.toThrow("temporário");
    expect(attempts).toBe(2);
  });
  it("passa no teste de contrato genérico e reprova um adaptador fora do contrato", async () => {
    await expect(assertErpConnectorContract(erpCsvConnector, "external_id,student_status,payment_status\na,enrolled,paid", "lixo")).resolves.toBeUndefined();
    const broken = { ...erpCsvConnector, version: 2 as unknown as 1 };
    await expect(assertErpConnectorContract(broken, "external_id,student_status,payment_status\na,enrolled,paid", "lixo")).rejects.toThrow("contract version");
    const permissive = { ...erpCsvConnector, readSnapshot: async () => [] };
    await expect(assertErpConnectorContract(permissive, "x", "y")).rejects.toThrow("invalid input");
  });
  it("estoura o timeout, repete e não deixa timer pendente", async () => {
    vi.useFakeTimers();
    try {
      let attempts = 0;
      const result = withErpRetries(() => { attempts += 1; return new Promise<never>(() => undefined); }, { version: 1, timeoutMs: 100, maxAttempts: 2 });
      const assertion = expect(result).rejects.toThrow("ERP connector timeout");
      await vi.advanceTimersByTimeAsync(250);
      await assertion;
      expect(attempts).toBe(2);
      expect(vi.getTimerCount()).toBe(0);
      await withErpRetries(async () => "ok", { version: 1, timeoutMs: 100, maxAttempts: 1 });
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
});
