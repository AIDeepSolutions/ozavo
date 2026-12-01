import { describe, expect, it } from "vitest";
import { costLines } from "./call-cost";

describe("costLines", () => {
  it("converte com a cotação gravada e soma a telefonia em reais", () => {
    const { lines, totalBrl } = costLines({ channel: "phone", telephonyMonthlyShareCents: 0,
      costBreakdown: [
        { component: "stt", usdMicrocents: 1_000_000, characters: 0 },
        { component: "tts", usdMicrocents: 3_000_000, characters: 1240 },
      ],
      telephonyCostCents: 90,
      usdBrlRate: 5,
    });
    expect(lines.map((line) => line.kind)).toEqual(["stt", "tts", "telephony", "telephony_fixed"]);
    // 1 000 000 micro-centavos = 1 centavo = US$ 0,01; a US$ 5 por real: R$ 0,05 e R$ 0,15, mais R$ 0,90 de telefonia.
    expect(lines[0]?.brl).toBeCloseTo(0.05, 6);
    expect(totalBrl).toBeCloseTo(1.1, 6);
  });

  it("telefonia sem tarifa fica nula, e o total em reais não é inventado", () => {
    const { lines, totalBrl } = costLines({ channel: "phone", telephonyMonthlyShareCents: 0, costBreakdown: [{ component: null, usdMicrocents: 2_000_000, characters: 0 }], telephonyCostCents: null, usdBrlRate: 5 });
    expect(lines.find((line) => line.kind === "telephony")?.brl).toBeNull();
    expect(lines[0]?.kind).toBe("unsplit");
    expect(totalBrl).toBeNull();
  });

  it("sem cotação só há dólar", () => {
    const { lines } = costLines({ channel: "phone", telephonyMonthlyShareCents: 0, costBreakdown: [{ component: "llm", usdMicrocents: 1_000_000, characters: 0 }], telephonyCostCents: 10, usdBrlRate: null });
    expect(lines[0]).toMatchObject({ brl: null });
    expect(lines[0]?.usd).toBeGreaterThan(0);
  });
});

it.each(["web", "whatsapp", "simulated"] as const)("%s não mostra telefonia ausente", (channel) => {
  const result = costLines({ channel, costBreakdown: [{ component: "llm", usdMicrocents: 1_000_000, characters: 0 }], usdBrlRate: 5, telephonyCostCents: null });
  expect(result.lines.map((line) => line.kind)).toEqual(["llm"]);
  expect(result.totalBrl).toBeCloseTo(0.05);
});

it("soma o rateio fixo na chamada, sem inventar mensalidade ausente", () => {
  const call = { channel: "phone" as const, costBreakdown: [], telephonyCostCents: 0, usdBrlRate: 5, telephonyMonthlyShareCents: 549.5 };
  expect(costLines(call).totalBrl).toBeCloseTo(5.495);
  expect(costLines({ ...call, telephonyMonthlyShareCents: null }).totalBrl).toBeNull();
});
