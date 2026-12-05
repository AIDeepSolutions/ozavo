import { z } from "zod";
import { recordOrgEvent } from "./events";
import type { Db, OrgQuery } from "./types";
import { withSystem } from "./with-org";

/**
 * Motor de planos. O catálogo mora aqui, e a organização guarda em `plan_subscriptions` a cópia
 * dos valores em vigor: é o que deixa o plano Personalizado existir sem tabela à parte, e o que
 * faz uma mudança de preço do catálogo não alterar calada quem já contratou.
 *
 * Dinheiro em centavos de real.
 */
/** Os planos da vertical de educação (RF-13). */
export const SCHOOL_PLAN_IDS = ["essencial", "crescimento", "performance"] as const;
export type SchoolPlanId = (typeof SCHOOL_PLAN_IDS)[number];
export const PLAN_IDS = ["starter", "pro", "growth", "scale", "custom", ...SCHOOL_PLAN_IDS] as const;
export type PlanId = (typeof PLAN_IDS)[number];
export type CatalogPlanId = Exclude<PlanId, "custom" | SchoolPlanId>;

export const OVERAGE_RULES = ["pause_outbound", "bill_overage"] as const;
export type OverageRule = (typeof OVERAGE_RULES)[number];

export interface PlanDefinition {
  monthlyPriceCents: number;
  includedMinutes: number;
  /**
   * Chamadas simultâneas do plano. A especificação comercial só diz que o Scale tem "canais
   * simultâneos ampliados": os números são o padrão desta versão, à espera da decisão do dono
   * (docs/guides/planos-e-finops.md, "Decisões em aberto").
   */
  maxConcurrentCalls: number;
}

/** Preço e franquia da especificação comercial (seção 5, recebida em 2026-11-16). */
export const PLAN_CATALOG: Readonly<Record<CatalogPlanId, PlanDefinition>> = {
  starter: { monthlyPriceCents: 49_700, includedMinutes: 300, maxConcurrentCalls: 2 },
  pro: { monthlyPriceCents: 99_700, includedMinutes: 750, maxConcurrentCalls: 3 },
  growth: { monthlyPriceCents: 149_700, includedMinutes: 1_500, maxConcurrentCalls: 4 },
  scale: { monthlyPriceCents: 199_700, includedMinutes: 2_500, maxConcurrentCalls: 8 },
};

export interface SchoolPlanDefinition {
  /** A especificação não traz preço: `null` é "a definir", e a plataforma informa o negociado ao contratar. */
  monthlyPriceCents: number | null;
  /** Créditos de IA textual por mês. O canal de texto ainda não existe: o limite não é medido. */
  includedTextCredits: number;
  includedMinutes: number;
  /** Envios ativos automatizados por mês. O canal ainda não existe: o limite não é medido. */
  includedSends: number;
  maxUsers: number;
}

/** Especificação "Ozavo Educação V2", RF-13 (página 5): uma unidade, por mês. */
export const SCHOOL_PLAN_CATALOG: Readonly<Record<SchoolPlanId, SchoolPlanDefinition>> = {
  essencial: { monthlyPriceCents: null, includedTextCredits: 250, includedMinutes: 0, includedSends: 750, maxUsers: 2 },
  crescimento: { monthlyPriceCents: null, includedTextCredits: 500, includedMinutes: 400, includedSends: 2_000, maxUsers: 3 },
  performance: { monthlyPriceCents: null, includedTextCredits: 900, includedMinutes: 750, includedSends: 4_000, maxUsers: 5 },
};

/** O preço dos planos de escola mora na organização da plataforma (só ela grava); vale a gravação mais recente. */
const PLATFORM_PRICES = `select distinct on (plan) plan, monthly_price_cents from platform_school_plan_prices
  where organization_id in (select id from organizations where platform) order by plan, updated_at desc`;

/**
 * Preços negociados pela plataforma, lidos sob a organização da plataforma. Só enxerga a linha quem
 * está nela ou usa o acesso de sistema; numa transação de empresa cliente a RLS esconde e o preço fica nulo.
 */
async function platformSchoolPrice(q: OrgQuery, plan: SchoolPlanId): Promise<number | null> {
  const row = await q.one<{ price: number | null }>(`select monthly_price_cents as price from (${PLATFORM_PRICES}) p where plan = $1`, [plan]);
  return row?.price ?? null;
}

/** O mesmo preço lido pelo acesso de sistema: a empresa cliente não o enxerga sob RLS. */
async function platformSchoolPriceViaSystem(db: Db, plan: SchoolPlanId): Promise<number | null> {
  const row = await withSystem(db, (q) => q.one<{ price: number | null }>(`select monthly_price_cents as price from (${PLATFORM_PRICES}) p where plan = $1`, [plan]));
  return row?.price ?? null;
}

/** O catálogo de escola com o preço que a plataforma gravou, visível a qualquer organização (usa o acesso de sistema). */
export async function schoolPlanCatalog(db: Db): Promise<Record<SchoolPlanId, SchoolPlanDefinition>> {
  const rows = await withSystem(db, (q) => q.many<{ plan: SchoolPlanId; monthlyPriceCents: number | null }>(`select plan, monthly_price_cents as "monthlyPriceCents" from (${PLATFORM_PRICES}) p`));
  return Object.fromEntries(SCHOOL_PLAN_IDS.map((plan) => [plan, { ...SCHOOL_PLAN_CATALOG[plan], monthlyPriceCents: rows.find((row) => row.plan === plan)?.monthlyPriceCents ?? SCHOOL_PLAN_CATALOG[plan].monthlyPriceCents }])) as Record<SchoolPlanId, SchoolPlanDefinition>;
}

/**
 * Adicional Recupera (RF-13): soma à franquia e herda os usuários. Não é contratável: o módulo
 * financeiro depende do gate jurídico (página 6) e não se vende antes do aceite.
 */
export const RECOVERY_ADDON = { includedTextCredits: 200, includedMinutes: 150, includedSends: 750 } as const;

/** A especificação não diz quantas chamadas simultâneas: vale o menor do catálogo até haver decisão. */
export const SCHOOL_PLAN_CONCURRENT_CALLS = 2;

export const isSchoolPlan = (plan: string): plan is SchoolPlanId => (SCHOOL_PLAN_IDS as readonly string[]).includes(plan);

/** Os limites que só os planos de escola têm; `null` é "sem este limite". */
export interface PlanLimits {
  includedTextCredits: number | null;
  includedSends: number | null;
  maxUsers: number | null;
}

export interface PlanSubscription extends PlanLimits {
  plan: PlanId;
  monthlyPriceCents: number;
  includedMinutes: number;
  overageRule: OverageRule;
  overagePriceCentsPerMinute: number;
  maxConcurrentCalls: number;
  /** Dia em que o ciclo mensal começou a contar, `AAAA-MM-DD`. */
  cycleStartedOn: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * O que se pede para contratar ou trocar de plano. Num plano do catálogo, preço, franquia e
 * chamadas simultâneas vêm do catálogo e o que for mandado é ignorado; no Personalizado, os três
 * são obrigatórios.
 */
export const planSubscriptionInput = z
  .object({
    plan: z.enum(PLAN_IDS),
    overageRule: z.enum(OVERAGE_RULES),
    overagePriceCentsPerMinute: z.number().int().min(0).max(100_000),
    monthlyPriceCents: z.number().int().min(0).max(100_000_000).optional(),
    includedMinutes: z.number().int().min(0).max(10_000_000).optional(),
    maxConcurrentCalls: z.number().int().min(1).max(500).optional(),
    cycleStartedOn: z.string().regex(DAY, "use YYYY-MM-DD").optional(),
  })
  .superRefine((input, ctx) => {
    if (input.plan !== "custom") return;
    for (const key of ["monthlyPriceCents", "includedMinutes", "maxConcurrentCalls"] as const) {
      if (input[key] === undefined) ctx.addIssue({ code: "custom", path: [key], message: "required for the custom plan" });
    }
  });
export type PlanSubscriptionInput = z.output<typeof planSubscriptionInput>;

/** Os valores que valem para o pedido: os do catálogo, ou os informados no Personalizado. */
export function resolvePlan(input: PlanSubscriptionInput): PlanDefinition & PlanLimits {
  const none = { includedTextCredits: null, includedSends: null, maxUsers: null };
  if (isSchoolPlan(input.plan)) {
    const plan = SCHOOL_PLAN_CATALOG[input.plan];
    // Zero no preço gravado de um plano de escola é "a definir"; a tela não mostra como grátis.
    return { ...plan, monthlyPriceCents: input.monthlyPriceCents ?? 0, maxConcurrentCalls: input.maxConcurrentCalls ?? SCHOOL_PLAN_CONCURRENT_CALLS };
  }
  if (input.plan !== "custom") return { ...PLAN_CATALOG[input.plan], ...none };
  return {
    ...none,
    monthlyPriceCents: input.monthlyPriceCents ?? 0,
    includedMinutes: input.includedMinutes ?? 0,
    maxConcurrentCalls: input.maxConcurrentCalls ?? 1,
  };
}

const COLUMNS = `plan, monthly_price_cents as "monthlyPriceCents", included_minutes as "includedMinutes", overage_rule as "overageRule",
  overage_price_cents_per_minute as "overagePriceCentsPerMinute", max_concurrent_calls as "maxConcurrentCalls",
  to_char(cycle_started_on, 'YYYY-MM-DD') as "cycleStartedOn",
  included_text_credits as "includedTextCredits", included_sends as "includedSends", max_users as "maxUsers"`;

/** O plano da organização, ou `null` quando ela não tem plano (nada é limitado nem alertado). */
export function getPlanSubscription(q: OrgQuery): Promise<PlanSubscription | null> {
  return q.one<PlanSubscription>(`select ${COLUMNS} from plan_subscriptions where organization_id = $1`, [q.organizationId]);
}

/**
 * Contrata ou troca o plano da organização e registra `plan_changed`. É o único caminho que grava
 * em `plan_subscriptions`: a tela e o provisionamento por API chamam aqui.
 *
 * Sem `cycleStartedOn`, o ciclo continua de onde estava; na primeira contratação, começa em `today`.
 */
export async function setPlanSubscription(
  q: OrgQuery,
  input: PlanSubscriptionInput,
  at: Date,
  today: string,
  actorUserId: string | null = null,
  /** Vai junto no corpo de `plan_changed`: quem trocou, quando é a plataforma que troca o plano de uma empresa. */
  context: Record<string, string> = {},
  /** Quem chama de dentro da empresa (RLS esconde o preço da plataforma) passa o `Db` para o preço vir pelo acesso de sistema. */
  db?: Db,
): Promise<PlanSubscription> {
  if (q.organizationId === "") throw new Error("setPlanSubscription runs inside withOrg: the plan belongs to one organization");
  // Plano de escola sem preço informado: vale o que a plataforma gravou (nulo = "a definir", gravado como 0).
  const priced = isSchoolPlan(input.plan) && input.monthlyPriceCents === undefined ? { ...input, monthlyPriceCents: (db ? await platformSchoolPriceViaSystem(db, input.plan) : await platformSchoolPrice(q, input.plan)) ?? undefined } : input;
  const values = resolvePlan(priced);
  const previous = await getPlanSubscription(q);
  const cycleStartedOn = input.cycleStartedOn ?? previous?.cycleStartedOn ?? today;
  const saved = await q.one<PlanSubscription>(
    `insert into plan_subscriptions (organization_id, plan, monthly_price_cents, included_minutes, overage_rule, overage_price_cents_per_minute, max_concurrent_calls, cycle_started_on, updated_at, included_text_credits, included_sends, max_users)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     on conflict (organization_id) do update set plan = excluded.plan, monthly_price_cents = excluded.monthly_price_cents,
       included_minutes = excluded.included_minutes, overage_rule = excluded.overage_rule,
       overage_price_cents_per_minute = excluded.overage_price_cents_per_minute, max_concurrent_calls = excluded.max_concurrent_calls,
       cycle_started_on = excluded.cycle_started_on, updated_at = excluded.updated_at, included_text_credits = excluded.included_text_credits,
       included_sends = excluded.included_sends, max_users = excluded.max_users
     returning ${COLUMNS}`,
    [q.organizationId, input.plan, values.monthlyPriceCents, values.includedMinutes, input.overageRule, input.overagePriceCentsPerMinute, values.maxConcurrentCalls, cycleStartedOn, at, values.includedTextCredits, values.includedSends, values.maxUsers],
  );
  if (!saved) throw new Error("Plan subscription was not saved");
  await recordOrgEvent(q, "plan_changed", { from: previous?.plan ?? null, to: saved.plan, includedMinutes: saved.includedMinutes, overageRule: saved.overageRule, ...context }, at, actorUserId);
  return saved;
}

export interface SeatUsage {
  /** Pessoas ativas mais convites pendentes ainda válidos. */
  used: number;
  /** `null`: sem plano, ou plano sem limite de usuários (todos os anteriores aos de escola). */
  max: number | null;
}

/**
 * Os lugares ocupados na organização. `exceptEmail` não conta o convite pendente que vai ser
 * substituído. Com `lock`, a linha do plano fica presa até o fim da transação, para dois convites
 * simultâneos não passarem juntos pelo último lugar.
 */
export async function getSeatUsage(q: OrgQuery, now: Date, options: { exceptEmail?: string; lock?: boolean } = {}): Promise<SeatUsage> {
  const plan = await q.one<{ max: number | null }>(`select max_users as max from plan_subscriptions where organization_id = $1${options.lock ? " for update" : ""}`, [q.organizationId]);
  const row = await q.one<{ used: number }>(
    `select ((select count(*) from users where organization_id = $1 and disabled_at is null)
           + (select count(*) from invites where organization_id = $1 and accepted_at is null and revoked_at is null and expires_at > $2
                and ($3::text is null or email <> $3::citext)))::int as used`,
    [q.organizationId, now, options.exceptEmail ?? null],
  );
  return { used: row?.used ?? 0, max: plan?.max ?? null };
}

/** Se cabe mais uma pessoa. Chamar na mesma transação que vai convidar ou reativar. */
export async function hasFreeSeat(q: OrgQuery, now: Date, exceptEmail?: string): Promise<boolean> {
  const seats = await getSeatUsage(q, now, { ...(exceptEmail !== undefined && { exceptEmail }), lock: true });
  return seats.max === null || seats.used < seats.max;
}

const pad = (value: number): string => String(value).padStart(2, "0");
const daysInMonth = (year: number, month: number): number => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** O dia `day` do mês `index` (meses contados desde o ano zero), encolhido para caber no mês. */
function dayOfMonth(index: number, day: number): string {
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return `${year}-${pad(month)}-${pad(Math.min(day, daysInMonth(year, month)))}`;
}

/**
 * O ciclo mensal em que `today` cai, para um ciclo que começou em `cycleStartedOn`. As duas datas
 * são dias do calendário da organização (`AAAA-MM-DD`), então a conta não depende de fuso.
 * `end` é o primeiro dia do ciclo seguinte (fora do ciclo).
 *
 * Quem começou no dia 31 renova no último dia dos meses mais curtos. Antes do começo, o ciclo é o
 * primeiro.
 */
export function billingPeriod(cycleStartedOn: string, today: string): { start: string; end: string } {
  const [year = 0, month = 1, day = 1] = cycleStartedOn.split("-").map(Number);
  const [currentYear = 0, currentMonth = 1] = today.split("-").map(Number);
  const first = year * 12 + (month - 1);
  let index = Math.max(first, currentYear * 12 + (currentMonth - 1));
  // O dia de renovação deste mês ainda não chegou: o ciclo em curso é o que começou no mês anterior.
  if (index > first && dayOfMonth(index, day) > today) index -= 1;
  return { start: dayOfMonth(index, day), end: dayOfMonth(index + 1, day) };
}
