import { z } from "zod";
import type { InstallationCosts } from "./platform-fixed-costs";
import { PLAN_CATALOG, type CatalogPlanId, type PlanDefinition } from "./plans";

/**
 * Simulador de venda: o comercial informa o que o cliente faz hoje (ligações por mês, duração e
 * quanto gasta) e a conta devolve o plano, o preço de venda, o gasto estimado do cliente com o
 * Ozavo e o retorno dele. Modelo A (planos com franquia, preços da especificação de 2026-11-16) e a
 * taxa de implantação da opção C como item à parte (proposta t492, ponto 3).
 *
 * Nada é inventado: taxa de implantação, preço do minuto excedente e gasto atual do cliente só
 * existem quando o comercial informa; sem eles, o valor que depende deles fica `null`
 * ("não informado") em vez de zero.
 *
 * A vista do cliente (`simulateSale`) nunca carrega nosso custo nem a margem: essa conta é outra
 * função (`estimateInternalView`), que a rota só chama para quem pode ver.
 *
 * Dinheiro em centavos de real.
 */

const CATALOG_ORDER: readonly CatalogPlanId[] = ["starter", "pro", "growth", "scale"];

export const saleSimulationInput = z.object({
  callsPerMonth: z.number().int().min(1).max(1_000_000),
  /** Duração média de uma ligação atendida, em minutos. */
  averageMinutes: z.number().positive().max(600),
  /** Parte das ligações que é atendida, de 1 a 100. Sem valor, todas. */
  answeredPercent: z.number().int().min(1).max(100).default(100),
  /** Chamadas ao mesmo tempo no pico. Sem valor, não filtra plano. */
  peakConcurrentCalls: z.number().int().min(1).max(500).optional(),
  /** Quanto o cliente gasta por mês hoje para fazer essas ligações (equipe, central, telefonia). */
  currentMonthlySpendCents: z.number().int().min(0).max(1_000_000_000).optional(),
  /** Taxa única de implantação (opção C). Sem valor, "não informado"; zero é "sem taxa". */
  setupFeeCents: z.number().int().min(0).max(100_000_000).optional(),
  /** Preço por minuto acima da franquia. Sem valor, o excedente fica "não informado". */
  overagePriceCentsPerMinute: z.number().int().min(0).max(100_000).optional(),
});
export type SaleSimulationInput = z.output<typeof saleSimulationInput>;

export interface PlanQuote {
  plan: CatalogPlanId;
  monthlyPriceCents: number;
  includedMinutes: number;
  maxConcurrentCalls: number;
  overageMinutes: number;
  /** Excedente em reais; `null` quando há excedente e o preço do minuto não foi informado. */
  overageCents: number | null;
  /** Mensalidade mais excedente; `null` pelo mesmo motivo. */
  monthlyTotalCents: number | null;
  coversMinutes: boolean;
  coversPeak: boolean;
}

export interface SaleSimulation {
  /** Minutos por mês: ligações × % atendidas × duração, arredondado para cima. */
  minutesPerMonth: number;
  answeredCalls: number;
  quotes: PlanQuote[];
  /** O plano recomendado; `null` quando o pico passa de todos os planos (Personalizado). */
  recommended: CatalogPlanId | null;
  /** Gasto estimado do cliente com o Ozavo. */
  customer: {
    monthlyCents: number | null;
    setupFeeCents: number | null;
    firstYearCents: number | null;
  };
  /** Retorno do cliente; cada número é `null` quando falta um dado para a conta. */
  roi: {
    currentMonthlySpendCents: number | null;
    monthlySavingsCents: number | null;
    /** Economia sobre o gasto de hoje, em %. */
    savingsPercent: number | null;
    /** Economia do 1º ano, já com a implantação. */
    firstYearSavingsCents: number | null;
    /** Retorno do 1º ano sobre o que o cliente paga ao Ozavo, em %. */
    firstYearRoiPercent: number | null;
    /** Meses para a economia pagar a implantação; `null` sem economia ou sem taxa informada. */
    paybackMonths: number | null;
  };
  /** As premissas que a tela mostra, para o cliente ver de onde sai cada número. */
  assumptions: {
    answeredPercent: number;
    averageMinutes: number;
    peakConcurrentCalls: number | null;
    priceTableDate: "2026-11-16";
    overagePriceCentsPerMinute: number | null;
    setupFeeInformed: boolean;
    currentSpendInformed: boolean;
  };
}

const round1 = (value: number): number => Math.round(value * 10) / 10;

function quote(plan: CatalogPlanId, definition: PlanDefinition, minutes: number, input: SaleSimulationInput): PlanQuote {
  const overageMinutes = Math.max(0, minutes - definition.includedMinutes);
  const price = input.overagePriceCentsPerMinute;
  const overageCents = overageMinutes === 0 ? 0 : price === undefined ? null : overageMinutes * price;
  return {
    plan,
    monthlyPriceCents: definition.monthlyPriceCents,
    includedMinutes: definition.includedMinutes,
    maxConcurrentCalls: definition.maxConcurrentCalls,
    overageMinutes,
    overageCents,
    monthlyTotalCents: overageCents === null ? null : definition.monthlyPriceCents + overageCents,
    coversMinutes: overageMinutes === 0,
    coversPeak: input.peakConcurrentCalls === undefined || input.peakConcurrentCalls <= definition.maxConcurrentCalls,
  };
}

/**
 * Recomenda o plano de menor total conhecido entre os que aguentam o pico. Sem total conhecido
 * (excedente sem preço), fica o de maior franquia, o que menos depende do excedente.
 */
function recommend(quotes: readonly PlanQuote[]): CatalogPlanId | null {
  const candidates = quotes.filter((item) => item.coversPeak);
  if (candidates.length === 0) return null;
  const priced = candidates.filter((item) => item.monthlyTotalCents !== null);
  if (priced.length === 0) return candidates.reduce((best, item) => (item.includedMinutes > best.includedMinutes ? item : best)).plan;
  return priced.reduce((best, item) => ((item.monthlyTotalCents ?? 0) < (best.monthlyTotalCents ?? 0) ? item : best)).plan;
}

/** A vista do cliente: plano, preço, gasto estimado e retorno. Sem custo nosso nem margem. */
export function simulateSale(input: SaleSimulationInput): SaleSimulation {
  const answeredCalls = Math.round((input.callsPerMonth * input.answeredPercent) / 100);
  const minutesPerMonth = Math.ceil(answeredCalls * input.averageMinutes);
  const quotes = CATALOG_ORDER.map((plan) => quote(plan, PLAN_CATALOG[plan], minutesPerMonth, input));
  const recommended = recommend(quotes);
  const chosen = quotes.find((item) => item.plan === recommended) ?? null;

  const monthlyCents = chosen?.monthlyTotalCents ?? null;
  const setupFeeCents = input.setupFeeCents ?? null;
  const firstYearCents = monthlyCents === null || setupFeeCents === null ? null : setupFeeCents + 12 * monthlyCents;

  const current = input.currentMonthlySpendCents ?? null;
  const monthlySavingsCents = current === null || monthlyCents === null ? null : current - monthlyCents;
  const firstYearSavingsCents = current === null || firstYearCents === null ? null : 12 * current - firstYearCents;
  return {
    minutesPerMonth,
    answeredCalls,
    quotes,
    recommended,
    customer: { monthlyCents, setupFeeCents, firstYearCents },
    roi: {
      currentMonthlySpendCents: current,
      monthlySavingsCents,
      savingsPercent: monthlySavingsCents === null || current === null || current <= 0 ? null : round1((monthlySavingsCents / current) * 100),
      firstYearSavingsCents,
      firstYearRoiPercent: firstYearSavingsCents === null || firstYearCents === null || firstYearCents <= 0 ? null : round1((firstYearSavingsCents / firstYearCents) * 100),
      paybackMonths:
        monthlySavingsCents === null || monthlySavingsCents <= 0 || setupFeeCents === null ? null : setupFeeCents === 0 ? 0 : round1(setupFeeCents / monthlySavingsCents),
    },
    assumptions: {
      answeredPercent: input.answeredPercent,
      averageMinutes: input.averageMinutes,
      peakConcurrentCalls: input.peakConcurrentCalls ?? null,
      priceTableDate: "2026-11-16",
      overagePriceCentsPerMinute: input.overagePriceCentsPerMinute ?? null,
      setupFeeInformed: setupFeeCents !== null,
      currentSpendInformed: current !== null,
    },
  };
}

/** Parcela do custo do mês que ainda não foi informada (o custo por minuto fica sem número). */
export type CostGap = "vps" | "asaas" | "providers" | "telephony" | "number_fees" | "minutes";

/**
 * Nosso custo por minuto usado na vista interna. O simulador estima uma venda futura, então usa a
 * média do mês da instalação: custo total do mês (provedores, telefonia por minuto, mensalidade
 * dos números, VPS e taxas do Asaas) ÷ minutos falados no mês. Inclui custo fixo: é custo médio,
 * não marginal. Só usa mês fechado; no mês em andamento não apresenta número.
 */
export interface CostPerMinute {
  /** Centavos de real por minuto; `null` quando falta parcela ou não há minuto no mês. */
  centsPerMinute: number | null;
  basis: "not_informed" | "installation_month";
  /** Primeiro dia do mês UTC medido, `AAAA-MM-01`; `null` sem medição. */
  month: string | null;
  /** Minutos falados no mês, a base do rateio. */
  consumedMinutes: number;
  /** O mês ainda está em andamento: o número muda até o mês fechar. */
  provisional: boolean;
  missing: CostGap[];
}

/** Sem medição: custo e margem "não informados". */
export const PROVISIONAL_COST_PER_MINUTE: CostPerMinute = { centsPerMinute: null, basis: "not_informed", month: null, consumedMinutes: 0, provisional: true, missing: [] };

/** Custo médio de um mês fechado. Recusa mês corrente ou futuro para não ratear fixos sobre uso parcial. */
export function costPerMinuteFromInstallation(costs: InstallationCosts, now: Date): CostPerMinute {
  const currentMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10);
  const provisional = costs.month >= currentMonth;
  const gaps: Array<[CostGap, boolean]> = [
    ["providers", costs.providerCents === null],
    ["telephony", costs.telephonyCents === null],
    ["number_fees", costs.trunkFeesCents === null],
    ["vps", costs.vpsCents === null],
    ["asaas", costs.asaasCents === null],
    ["minutes", costs.consumedSeconds <= 0],
  ];
  return {
    centsPerMinute: provisional ? null : costs.costPerMinuteCents,
    basis: "installation_month",
    month: costs.month,
    consumedMinutes: Math.round((costs.consumedSeconds / 60) * 10) / 10,
    provisional,
    missing: gaps.filter(([, gap]) => gap).map(([key]) => key),
  };
}

export interface InternalView {
  cost: CostPerMinute;
  /** Nosso custo estimado no mês; `null` sem custo por minuto. */
  costCents: number | null;
  marginCents: number | null;
  marginPercent: number | null;
}

/** Só para a plataforma (dono ou administrador): nosso custo e a margem da proposta. */
export function estimateInternalView(simulation: SaleSimulation, cost: CostPerMinute): InternalView {
  const costCents = cost.centsPerMinute === null ? null : Math.round(simulation.minutesPerMonth * cost.centsPerMinute);
  const revenue = simulation.customer.monthlyCents;
  const marginCents = costCents === null || revenue === null ? null : revenue - costCents;
  return {
    cost,
    costCents,
    marginCents,
    marginPercent: marginCents === null || revenue === null || revenue <= 0 ? null : round1((marginCents / revenue) * 100),
  };
}
