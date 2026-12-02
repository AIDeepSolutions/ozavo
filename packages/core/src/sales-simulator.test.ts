import { describe, expect, it } from "vitest";
import { completeInstallationCosts } from "./platform-fixed-costs";
import { PROVISIONAL_COST_PER_MINUTE, costPerMinuteFromInstallation, estimateInternalView, saleSimulationInput, simulateSale } from "./sales-simulator";

const run = (input: Record<string, unknown>) => simulateSale(saleSimulationInput.parse(input));

describe("simulador de venda: preço", () => {
  it("minutos = ligações × % atendidas × duração, e recomenda o plano mais barato que cobre", () => {
    const result = run({ callsPerMonth: 800, averageMinutes: 3, answeredPercent: 50 });
    expect(result.answeredCalls).toBe(400);
    expect(result.minutesPerMonth).toBe(1200);
    expect(result.recommended).toBe("growth");
    expect(result.customer.monthlyCents).toBe(149_700);
  });

  it("com excedente sem preço informado, o total fica não informado (null), nunca zero", () => {
    const result = run({ callsPerMonth: 1000, averageMinutes: 3 });
    expect(result.minutesPerMonth).toBe(3000);
    expect(result.quotes.every((quote) => quote.monthlyTotalCents === null)).toBe(true);
    expect(result.recommended).toBe("scale");
    expect(result.customer.monthlyCents).toBeNull();
    expect(result.roi.monthlySavingsCents).toBeNull();
  });

  it("com preço do excedente, compara planos com excedente e escolhe o menor total", () => {
    // 800 min a R$ 3,00: Starter 497 + 1.500 = 1.997; Pro 997 + 150 = 1.147; Growth 1.497.
    const result = run({ callsPerMonth: 400, averageMinutes: 2, overagePriceCentsPerMinute: 300 });
    expect(result.recommended).toBe("pro");
    expect(result.customer.monthlyCents).toBe(99_700 + 50 * 300);
  });

  it("o pico ao mesmo tempo tira planos pequenos; acima de todos, pede Personalizado (null)", () => {
    expect(run({ callsPerMonth: 10, averageMinutes: 1, peakConcurrentCalls: 4 }).recommended).toBe("growth");
    expect(run({ callsPerMonth: 10, averageMinutes: 1, peakConcurrentCalls: 9 }).recommended).toBeNull();
  });
});

describe("simulador de venda: gasto e retorno do cliente", () => {
  it("economia, retorno do 1º ano e prazo para pagar a implantação", () => {
    const result = run({ callsPerMonth: 100, averageMinutes: 2, currentMonthlySpendCents: 400_000, setupFeeCents: 300_000 });
    // 200 min → Starter R$ 497.
    expect(result.customer).toEqual({ monthlyCents: 49_700, setupFeeCents: 300_000, firstYearCents: 300_000 + 12 * 49_700 });
    expect(result.roi.monthlySavingsCents).toBe(350_300);
    expect(result.roi.savingsPercent).toBe(87.6);
    expect(result.roi.firstYearSavingsCents).toBe(12 * 400_000 - (300_000 + 12 * 49_700));
    expect(result.roi.firstYearRoiPercent).toBe(435.5);
    expect(result.roi.paybackMonths).toBe(0.9);
  });

  it("sem taxa de implantação informada, o 1º ano e o prazo ficam não informados", () => {
    const result = run({ callsPerMonth: 100, averageMinutes: 2, currentMonthlySpendCents: 400_000 });
    expect(result.customer.setupFeeCents).toBeNull();
    expect(result.customer.firstYearCents).toBeNull();
    expect(result.roi.firstYearRoiPercent).toBeNull();
    expect(result.roi.paybackMonths).toBeNull();
    expect(result.roi.monthlySavingsCents).toBe(350_300);
  });

  it("sem gasto atual, não há retorno; as premissas dizem o que faltou", () => {
    const result = run({ callsPerMonth: 100, averageMinutes: 2, setupFeeCents: 0 });
    expect(result.roi).toMatchObject({ currentMonthlySpendCents: null, monthlySavingsCents: null, firstYearRoiPercent: null });
    expect(result.assumptions).toMatchObject({ answeredPercent: 100, priceTableDate: "2026-11-16", setupFeeInformed: true, currentSpendInformed: false, overagePriceCentsPerMinute: null });
  });

  it("gasto do Ozavo maior que o atual: economia negativa e sem prazo de retorno", () => {
    const result = run({ callsPerMonth: 100, averageMinutes: 2, currentMonthlySpendCents: 30_000, setupFeeCents: 100_000 });
    expect(result.roi.monthlySavingsCents).toBe(-19_700);
    expect(result.roi.paybackMonths).toBeNull();
  });
});

describe("simulador de venda: vista interna", () => {
  it("a vista do cliente não carrega custo nem margem", () => {
    const keys = JSON.stringify(run({ callsPerMonth: 100, averageMinutes: 2, currentMonthlySpendCents: 400_000 }));
    expect(keys).not.toMatch(/cost|margin/i);
  });

  it("custo provisório não informado: custo e margem ficam null", () => {
    const view = estimateInternalView(run({ callsPerMonth: 100, averageMinutes: 2 }), PROVISIONAL_COST_PER_MINUTE);
    expect(view).toEqual({ cost: PROVISIONAL_COST_PER_MINUTE, costCents: null, marginCents: null, marginPercent: null });
  });

  it("com custo por minuto, calcula custo do mês e margem", () => {
    const view = estimateInternalView(run({ callsPerMonth: 100, averageMinutes: 2 }), { ...PROVISIONAL_COST_PER_MINUTE, centsPerMinute: 28, basis: "installation_month" });
    expect(view).toMatchObject({ costCents: 5_600, marginCents: 44_100, marginPercent: 88.7 });
  });

  it("custo por minuto real = custo total do mês da instalação ÷ minutos falados, mês fechado", () => {
    // 1.000 min no mês; provedores R$ 120, telefonia R$ 0, números R$ 21,98, VPS R$ 150, Asaas R$ 8 → R$ 299,98.
    const costs = completeInstallationCosts({ month: "2026-12-01", vpsCents: 15_000, asaasCents: 800, providerCents: 12_000, telephonyCents: 0, trunkFeesCents: 2_198, consumedSeconds: 60_000 });
    const cost = costPerMinuteFromInstallation(costs, new Date("2027-01-01T00:00:00Z"));
    expect(cost).toEqual({ centsPerMinute: 30, basis: "installation_month", month: "2026-12-01", consumedMinutes: 1000, provisional: false, missing: [] });
    // 200 min × R$ 0,30 = R$ 60; Starter R$ 497 → margem R$ 437 (87,9%).
    expect(estimateInternalView(run({ callsPerMonth: 100, averageMinutes: 2 }), cost)).toMatchObject({ costCents: 6_000, marginCents: 43_700, marginPercent: 87.9 });
  });

  it("S9: fixos de R$ 222,48 e 5 min no mês corrente não geram custo nem margem", () => {
    const costs = completeInstallationCosts({ month: "2026-12-01", vpsCents: 22_248, asaasCents: 0, providerCents: 0, telephonyCents: 0, trunkFeesCents: 0, consumedSeconds: 300 });
    const cost = costPerMinuteFromInstallation(costs, new Date("2026-12-02T00:00:00Z"));
    expect(cost).toMatchObject({ centsPerMinute: null, provisional: true });
    expect(estimateInternalView(run({ callsPerMonth: 560, averageMinutes: 3 }), cost)).toMatchObject({ costCents: null, marginCents: null, marginPercent: null });
  });

  it("parcela não informada deixa o custo por minuto sem número e diz qual falta", () => {
    const costs = completeInstallationCosts({ month: "2026-12-01", vpsCents: null, asaasCents: 0, providerCents: 100, telephonyCents: 0, trunkFeesCents: null, consumedSeconds: 0 });
    const cost = costPerMinuteFromInstallation(costs, new Date("2027-01-01T00:00:00Z"));
    expect(cost.centsPerMinute).toBeNull();
    expect(cost.missing).toEqual(["number_fees", "vps", "minutes"]);
    expect(estimateInternalView(run({ callsPerMonth: 100, averageMinutes: 2 }), cost)).toMatchObject({ costCents: null, marginCents: null });
  });

  it("recusa entrada inválida", () => {
    expect(saleSimulationInput.safeParse({ callsPerMonth: 0, averageMinutes: 2 }).success).toBe(false);
    expect(saleSimulationInput.safeParse({ callsPerMonth: 10, averageMinutes: 2, answeredPercent: 101 }).success).toBe(false);
  });
});
