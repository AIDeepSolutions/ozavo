import { describe, expect, it } from "vitest";
import { completeInstallationCosts, platformFixedCostsInput } from "./platform-fixed-costs";

const base = { month: "2026-03-01", vpsCents: 10000, asaasCents: 2000, providerCents: 5000, telephonyCents: 3000, trunkFeesCents: 1000, consumedSeconds: 6000 };
describe("custo real da instalação", () => {
  it("inclui VPS, Asaas e mensalidades dos troncos no rateio por minuto falado", () => {
    expect(completeInstallationCosts(base)).toMatchObject({ totalCents: 21000, costPerMinuteCents: 210 });
  });
  it.each(["vpsCents", "asaasCents", "providerCents", "telephonyCents", "trunkFeesCents"] as const)("%s ausente mantém o total desconhecido", (part) => {
    expect(completeInstallationCosts({ ...base, [part]: null })).toMatchObject({ totalCents: null, costPerMinuteCents: null });
  });
  it("custo zero explícito é válido; mês sem minutos não inventa rateio", () => {
    expect(completeInstallationCosts({ ...base, vpsCents: 0, asaasCents: 0 })).toMatchObject({ totalCents: 9000, costPerMinuteCents: 90 });
    expect(completeInstallationCosts({ ...base, consumedSeconds: 0 })).toMatchObject({ totalCents: 21000, costPerMinuteCents: null });
  });
  it("valida mês, inteiro e valores não negativos", () => {
    for (const input of [{ month: "2026-13-01" }, { month: "2026-03-02" }, { vpsCents: -1 }, { asaasCents: 1.5 }]) {
      expect(platformFixedCostsInput.safeParse({ ...base, ...input }).success).toBe(false);
    }
  });
});
