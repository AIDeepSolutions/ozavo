import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { asaasEnvironment } from "./asaas-client";
import { recordOrgEvent } from "./events";
import { localDay } from "./metering";
import { billingPeriod, getPlanSubscription, type OverageRule } from "./plans";
import type { Clock, OrgQuery } from "./types";

/**
 * Cobrança de excedente da franquia (MT-09 — parte local).
 *
 * Calcula os minutos acima da franquia em um ciclo fechado, aplica o preço por minuto da
 * organização somente na regra `bill_overage`, gera a cobrança por uma interface do Asaas
 * (com implementação FALSA local, sem rede, quando não há chave) e grava o estado em
 * `overage_charges` de forma idempotente e isolada por organização (RLS).
 */

/** Teto de amount_cents (Postgres integer), validado antes do gateway. */
export const MAX_OVERAGE_AMOUNT_CENTS = 2_147_483_647;

export const OVERAGE_PRICE_NOT_INFORMED_LABEL = "não informado" as const;

const calendarDaySchema = z.iso.date();

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export interface BillingCycle {
  /** Primeiro dia do ciclo (inclusivo), `AAAA-MM-DD`. */
  start: string;
  /** Primeiro dia do ciclo seguinte (exclusivo), `AAAA-MM-DD`. */
  end: string;
}

export interface OverageChargeCalculationInput {
  overageRule: OverageRule;
  includedMinutes: number;
  consumedSeconds: number;
  /** Preço por minuto excedente em centavos de real. Nulo/ausente/zero = não informado. */
  overagePriceCentsPerMinute: number | null | undefined;
  period: BillingCycle;
  /** Dia atual no calendário da organização (`AAAA-MM-DD`). */
  today: string;
}

export type OverageCalculationStatus = "billable" | "no_overage" | "price_not_informed" | "not_billable" | "cycle_open" | "invalid_input" | "amount_out_of_range";

export interface OverageChargeCalculation {
  status: OverageCalculationStatus;
  overageSeconds: number;
  overageMinutes: number;
  priceCentsPerMinute: number | null;
  priceLabel: typeof OVERAGE_PRICE_NOT_INFORMED_LABEL | null;
  /** Valor total em centavos inteiros; `null` quando não há cobrança calculável. */
  amountCents: number | null;
}

export interface OverageChargeRequest {
  organizationId: string;
  periodStart: string;
  periodEnd: string;
  idempotencyKey: string;
  overageMinutes: number;
  priceCentsPerMinute: number;
  amountCents: number;
  dueDate: string;
  description: string;
}

export interface OverageChargeGatewayResult {
  provider: "asaas_fake" | "asaas";
  chargeId: string;
  status: "pending";
  amountCents: number;
  dueDate: string;
  idempotencyKey: string;
  createdAt: string;
}

export interface AsaasOverageGateway {
  readonly mode: "fake" | "real";
  createOverageCharge(request: OverageChargeRequest): Promise<OverageChargeGatewayResult>;
}

export interface FakeAsaasOverageGateway extends AsaasOverageGateway {
  readonly mode: "fake";
  listCharges(): OverageChargeGatewayResult[];
  getCharge(idempotencyKey: string): OverageChargeGatewayResult | null;
}

export type OverageChargeStatus = "pending" | "paid" | "overdue" | "cancelled";

export interface OverageChargeRecord {
  id: string;
  organizationId: string;
  periodStart: string;
  periodEnd: string;
  includedMinutes: number;
  consumedSeconds: number;
  overageSeconds: number;
  overageMinutes: number;
  priceCentsPerMinute: number;
  amountCents: number;
  provider: "asaas_fake" | "asaas";
  providerChargeId: string;
  idempotencyKey: string;
  status: OverageChargeStatus;
  dueDate: string;
  createdAt: Date;
  updatedAt: Date;
}

export type BillOverageResult =
  | { outcome: "no_plan" }
  | { outcome: "invalid_period"; period: BillingCycle; reason: "invalid_dates" | "non_canonical_cycle" }
  | { outcome: "invalid_input" | "amount_out_of_range"; period: BillingCycle; calculation: OverageChargeCalculation }
  | { outcome: "not_billable"; reason: OverageRule }
  | { outcome: "cycle_open"; period: BillingCycle | null }
  | { outcome: "no_overage"; period: BillingCycle; calculation: OverageChargeCalculation }
  | { outcome: "price_not_informed"; period: BillingCycle; calculation: OverageChargeCalculation }
  | { outcome: "already_billed"; period: BillingCycle; charge: OverageChargeRecord }
  | { outcome: "billed"; period: BillingCycle; charge: OverageChargeRecord; calculation: OverageChargeCalculation };

const overageChargeRequestSchema = z.object({
  organizationId: z.string().uuid(),
  periodStart: z.string().regex(DAY, "use YYYY-MM-DD"),
  periodEnd: z.string().regex(DAY, "use YYYY-MM-DD"),
  idempotencyKey: z.string().min(1).max(200),
  overageMinutes: z.number().int().positive(),
  priceCentsPerMinute: z.number().int().positive(),
  amountCents: z.number().int().positive().max(MAX_OVERAGE_AMOUNT_CENTS),
  dueDate: z.string().regex(DAY, "use YYYY-MM-DD"),
  description: z.string().min(1).max(500),
});

function validCycle(period: BillingCycle): boolean {
  return calendarDaySchema.safeParse(period.start).success && calendarDaySchema.safeParse(period.end).success && period.start < period.end;
}

function shiftDays(day: string, delta: number): string {
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  const moved = new Date(Date.UTC(year, month - 1, date + delta));
  const y = String(moved.getUTCFullYear()).padStart(4, "0");
  const m = String(moved.getUTCMonth() + 1).padStart(2, "0");
  const d = String(moved.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Último ciclo mensal já fechado em `today` para uma assinatura que começou em `cycleStartedOn`.
 * Devolve `null` enquanto o primeiro ciclo ainda estiver aberto.
 */
export function closedBillingPeriod(cycleStartedOn: string, today: string): BillingCycle | null {
  if (!calendarDaySchema.safeParse(cycleStartedOn).success || !calendarDaySchema.safeParse(today).success || today <= cycleStartedOn) return null;
  const current = billingPeriod(cycleStartedOn, today);
  if (current.start <= cycleStartedOn) return null;
  const previous = billingPeriod(cycleStartedOn, shiftDays(current.start, -1));
  if (previous.end > today) return null;
  return previous;
}

/**
 * Cálculo puro do excedente de um ciclo por organização.
 * - Só cobra quando `overageRule === "bill_overage"` e o ciclo está fechado (`today >= period.end`).
 * - Minutos excedentes são tarifados por minuto começado (`Math.ceil(overageSeconds / 60)`), igual ao FinOps.
 * - Preço em centavos inteiros; fracionário é inválido e tratado como não informado.
 * - Entradas inválidas e total acima do integer do Postgres não geram cobrança.
 * - Sem excedente = nada a cobrar (`status: "no_overage"`, `amountCents: 0`).
 * - Sem preço informado (`null`, `undefined` ou `<= 0`) = `"não informado"`, nunca zero.
 */
export function computeOverageCharge(input: OverageChargeCalculationInput): OverageChargeCalculation {
  const empty = (status: OverageCalculationStatus): OverageChargeCalculation => ({
    status, overageSeconds: 0, overageMinutes: 0, priceCentsPerMinute: null, priceLabel: null, amountCents: null,
  });
  if (!validCycle(input.period) || !calendarDaySchema.safeParse(input.today).success ||
      !Number.isFinite(input.includedMinutes) || input.includedMinutes < 0 ||
      !Number.isFinite(input.consumedSeconds) || input.consumedSeconds < 0 ||
      !Number.isSafeInteger(Math.round(input.includedMinutes * 60)) ||
      !Number.isSafeInteger(Math.round(input.consumedSeconds))) {
    return empty("invalid_input");
  }
  const includedSeconds = Math.round(input.includedMinutes * 60);
  const consumedSeconds = Math.round(input.consumedSeconds);
  const overageSeconds = Math.max(0, consumedSeconds - includedSeconds);
  const overageMinutes = overageSeconds > 0 ? Math.ceil(overageSeconds / 60) : 0;

  if (input.overageRule !== "bill_overage") {
    return {
      status: "not_billable",
      overageSeconds,
      overageMinutes,
      priceCentsPerMinute: null,
      priceLabel: null,
      amountCents: null,
    };
  }

  if (input.today < input.period.end) {
    return {
      status: "cycle_open",
      overageSeconds,
      overageMinutes,
      priceCentsPerMinute: null,
      priceLabel: null,
      amountCents: null,
    };
  }

  if (overageMinutes <= 0) {
    const hasPrice = typeof input.overagePriceCentsPerMinute === "number" && Number.isSafeInteger(input.overagePriceCentsPerMinute) && input.overagePriceCentsPerMinute > 0;
    return {
      status: "no_overage",
      overageSeconds: 0,
      overageMinutes: 0,
      priceCentsPerMinute: hasPrice ? Math.round(input.overagePriceCentsPerMinute as number) : null,
      priceLabel: hasPrice ? null : OVERAGE_PRICE_NOT_INFORMED_LABEL,
      amountCents: 0,
    };
  }

  const rawPrice = input.overagePriceCentsPerMinute;
  if (typeof rawPrice !== "number" || !Number.isSafeInteger(rawPrice) || rawPrice <= 0) {
    return {
      status: "price_not_informed",
      overageSeconds,
      overageMinutes,
      priceCentsPerMinute: null,
      priceLabel: OVERAGE_PRICE_NOT_INFORMED_LABEL,
      amountCents: null,
    };
  }

  const amountCents = overageMinutes * rawPrice;
  if (!Number.isSafeInteger(amountCents) || amountCents > MAX_OVERAGE_AMOUNT_CENTS) {
    return { status: "amount_out_of_range", overageSeconds, overageMinutes, priceCentsPerMinute: rawPrice, priceLabel: null, amountCents: null };
  }
  return {
    status: "billable",
    overageSeconds,
    overageMinutes,
    priceCentsPerMinute: Math.round(rawPrice),
    priceLabel: null,
    amountCents,
  };
}

export function overageIdempotencyKey(organizationId: string, period: BillingCycle): string {
  return `overage:${organizationId}:${period.start}:${period.end}`;
}

function readFakeChargesFile(filePath: string): OverageChargeGatewayResult[] {
  try {
    const raw = readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as OverageChargeGatewayResult[]) : [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function writeFakeChargesFile(filePath: string, charges: OverageChargeGatewayResult[]): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(charges, null, 2)}\n`, "utf8");
  renameSync(tempPath, filePath);
}

/**
 * Implementação FALSA do gateway de cobrança do Asaas para testes e ambientes sem chave real.
 * Guarda cobranças em memória e, quando `filePath` é informado, em arquivo JSON local.
 * Nunca faz chamadas de rede.
 */
export function createFakeAsaasOverageGateway(options: { filePath?: string; clock?: Clock } = {}): FakeAsaasOverageGateway {
  const charges = new Map<string, OverageChargeGatewayResult>();
  if (options.filePath) {
    for (const item of readFakeChargesFile(options.filePath)) {
      charges.set(item.idempotencyKey, item);
    }
  }

  return {
    mode: "fake",
    async createOverageCharge(request: OverageChargeRequest): Promise<OverageChargeGatewayResult> {
      const valid = overageChargeRequestSchema.parse(request);
      const existing = charges.get(valid.idempotencyKey);
      if (existing) return existing;

      const digest = createHash("sha256").update(valid.idempotencyKey).digest("hex").slice(0, 16);
      const created: OverageChargeGatewayResult = {
        provider: "asaas_fake",
        chargeId: `fake_pay_${digest}`,
        status: "pending",
        amountCents: valid.amountCents,
        dueDate: valid.dueDate,
        idempotencyKey: valid.idempotencyKey,
        createdAt: options.clock ? options.clock.now().toISOString() : `${valid.periodEnd}T00:00:00.000Z`,
      };
      charges.set(valid.idempotencyKey, created);
      if (options.filePath) {
        writeFakeChargesFile(options.filePath, [...charges.values()]);
      }
      return created;
    },
    listCharges(): OverageChargeGatewayResult[] {
      return [...charges.values()];
    },
    getCharge(idempotencyKey: string): OverageChargeGatewayResult | null {
      return charges.get(idempotencyKey) ?? null;
    },
  };
}

/**
 * Implementação real permanece desligada sem chave de API (e nesta entrega local não envia
 * cobranças reais à rede). Exige chave não vazia apenas para validar configuração.
 */
export function createRealAsaasOverageGateway(options: {
  apiKey: string | null | undefined;
  environment: z.output<typeof asaasEnvironment>;
}): AsaasOverageGateway {
  asaasEnvironment.parse(options.environment);
  if (!options.apiKey || options.apiKey.trim() === "") {
    throw new Error("Asaas API key not configured; real overage billing is disabled");
  }
  return {
    mode: "real",
    async createOverageCharge(): Promise<OverageChargeGatewayResult> {
      throw new Error("Real Asaas overage charge creation is disabled in local MT-09 mode");
    },
  };
}

/**
 * Escolhe o gateway de cobrança de excedente: sem chave de API, sempre devolve o Asaas FALSO
 * local (sem chamadas de rede).
 */
export function resolveAsaasOverageGateway(options: {
  apiKey: string | null | undefined;
  environment?: z.output<typeof asaasEnvironment>;
  fakeFilePath?: string;
  clock?: Clock;
}): AsaasOverageGateway {
  if (!options.apiKey || options.apiKey.trim() === "") {
    return createFakeAsaasOverageGateway({ filePath: options.fakeFilePath, clock: options.clock });
  }
  return createRealAsaasOverageGateway({
    apiKey: options.apiKey,
    environment: options.environment ?? "sandbox",
  });
}

const OVERAGE_COLUMNS = `id, organization_id as "organizationId", to_char(period_start, 'YYYY-MM-DD') as "periodStart",
  to_char(period_end, 'YYYY-MM-DD') as "periodEnd", included_minutes as "includedMinutes",
  consumed_seconds as "consumedSeconds", overage_seconds as "overageSeconds", overage_minutes as "overageMinutes",
  price_cents_per_minute as "priceCentsPerMinute", amount_cents as "amountCents", provider,
  provider_charge_id as "providerChargeId", idempotency_key as "idempotencyKey", status,
  to_char(due_date, 'YYYY-MM-DD') as "dueDate", created_at as "createdAt", updated_at as "updatedAt"`;

/** Lista as cobranças de excedente registradas para a organização (dentro de `withOrg`). */
export function listOverageCharges(q: OrgQuery): Promise<OverageChargeRecord[]> {
  if (q.organizationId === "") throw new Error("listOverageCharges runs inside withOrg: charges belong to one organization");
  return q.many<OverageChargeRecord>(
    `select ${OVERAGE_COLUMNS} from overage_charges where organization_id = $1 order by period_start desc, created_at desc`,
    [q.organizationId],
  );
}

/**
 * Apura e gera a cobrança de excedente de um ciclo fechado da organização.
 * - Roda estritamente dentro de `withOrg` (isolamento por RLS).
 * - Só cobra quando a regra é `bill_overage`.
 * - Só aceita ciclos mensais canônicos da assinatura atual, inclusive backfill.
 * - Uma linha por organização/ciclo validado, com trava transacional + índice único.
 * - Sem excedente ou sem preço informado, não cria cobrança.
 */
export async function billClosedCycleOverage(
  q: OrgQuery,
  gateway: AsaasOverageGateway,
  now: Date,
  options: { period?: BillingCycle; dueDays?: number } = {},
): Promise<BillOverageResult> {
  if (q.organizationId === "") throw new Error("billClosedCycleOverage runs inside withOrg: billing belongs to one organization");
  const subscription = await getPlanSubscription(q);
  if (!subscription) return { outcome: "no_plan" };

  if (subscription.overageRule !== "bill_overage") {
    return { outcome: "not_billable", reason: subscription.overageRule };
  }

  const { day, zone } = await localDay(q, now);
  const period = options.period ?? closedBillingPeriod(subscription.cycleStartedOn, day);
  if (!period) return { outcome: "cycle_open", period: null };
  if (!validCycle(period)) {
    return { outcome: "invalid_period", period, reason: "invalid_dates" };
  }
  const canonical = billingPeriod(subscription.cycleStartedOn, period.start);
  if (period.start < subscription.cycleStartedOn || period.start !== canonical.start || period.end !== canonical.end) {
    return { outcome: "invalid_period", period, reason: "non_canonical_cycle" };
  }
  if (day < period.end) return { outcome: "cycle_open", period };

  const idempotencyKey = overageIdempotencyKey(q.organizationId, period);
  await q.one("select pg_advisory_xact_lock(hashtextextended($1, 0))", [idempotencyKey]);

  const existing = await q.one<OverageChargeRecord>(
    `select ${OVERAGE_COLUMNS} from overage_charges
      where organization_id = $1 and period_start = $2::date and period_end = $3::date`,
    [q.organizationId, period.start, period.end],
  );
  if (existing) {
    return { outcome: "already_billed", period, charge: existing };
  }

  const usageRow = await q.one<{ seconds: number }>(
    `select coalesce(sum(greatest(extract(epoch from (coalesce(ended_at, $2::timestamptz) - answered_at)), 0)), 0)::int as seconds
       from calls
      where organization_id = $1 and answered_at is not null and channel <> 'simulated'
        and (answered_at at time zone $3::text)::date >= $4::date and (answered_at at time zone $3::text)::date < $5::date`,
    [q.organizationId, now, zone, period.start, period.end],
  );
  const consumedSeconds = usageRow?.seconds ?? 0;

  const calculation = computeOverageCharge({
    overageRule: subscription.overageRule,
    includedMinutes: subscription.includedMinutes,
    consumedSeconds,
    overagePriceCentsPerMinute: subscription.overagePriceCentsPerMinute > 0 ? subscription.overagePriceCentsPerMinute : null,
    period,
    today: day,
  });

  if (calculation.status === "invalid_input" || calculation.status === "amount_out_of_range") {
    return { outcome: calculation.status, period, calculation };
  }
  if (calculation.status === "no_overage") {
    return { outcome: "no_overage", period, calculation };
  }
  if (calculation.status === "price_not_informed" || calculation.amountCents === null || calculation.priceCentsPerMinute === null) {
    return { outcome: "price_not_informed", period, calculation };
  }

  const dueDate = shiftDays(day, options.dueDays ?? 5);
  const description = `Excedente de franquia (${period.start} a ${period.end}): ${calculation.overageMinutes} min`;

  const gatewayResult = await gateway.createOverageCharge({
    organizationId: q.organizationId,
    periodStart: period.start,
    periodEnd: period.end,
    idempotencyKey,
    overageMinutes: calculation.overageMinutes,
    priceCentsPerMinute: calculation.priceCentsPerMinute,
    amountCents: calculation.amountCents,
    dueDate,
    description,
  });

  const inserted = await q.one<OverageChargeRecord>(
    `insert into overage_charges (
       organization_id, period_start, period_end, included_minutes, consumed_seconds,
       overage_seconds, overage_minutes, price_cents_per_minute, amount_cents,
       provider, provider_charge_id, idempotency_key, status, due_date, created_at, updated_at
     )
     values ($1, $2::date, $3::date, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::date, $15, $15)
     on conflict (organization_id, period_start, period_end) do nothing
     returning ${OVERAGE_COLUMNS}`,
    [
      q.organizationId,
      period.start,
      period.end,
      subscription.includedMinutes,
      consumedSeconds,
      calculation.overageSeconds,
      calculation.overageMinutes,
      calculation.priceCentsPerMinute,
      calculation.amountCents,
      gatewayResult.provider,
      gatewayResult.chargeId,
      idempotencyKey,
      gatewayResult.status,
      gatewayResult.dueDate,
      now,
    ],
  );

  if (!inserted) {
    const raced = await q.one<OverageChargeRecord>(
      `select ${OVERAGE_COLUMNS} from overage_charges
        where organization_id = $1 and period_start = $2::date and period_end = $3::date`,
      [q.organizationId, period.start, period.end],
    );
    if (!raced) throw new Error("Overage charge was neither inserted nor found");
    return { outcome: "already_billed", period, charge: raced };
  }

  await recordOrgEvent(
    q,
    "overage_charge_created",
    {
      periodStart: period.start,
      periodEnd: period.end,
      overageMinutes: calculation.overageMinutes,
      priceCentsPerMinute: calculation.priceCentsPerMinute,
      amountCents: calculation.amountCents,
      provider: inserted.provider,
      chargeId: inserted.providerChargeId,
      dueDate: inserted.dueDate,
    },
    now,
  );

  return { outcome: "billed", period, charge: inserted, calculation };
}
