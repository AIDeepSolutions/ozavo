// Régua de cobrança (RF-17), parte pura: sem banco, sem rede, sem relógio próprio. Ela descreve o
// que SERIA feito; não existe aqui nem em outro lugar um caminho que execute (cerca
// `collection-sends-nothing`).
import { z } from "zod";

/**
 * Link da cobrança do Recupera: só https no host de fatura do sandbox do Asaas, sem credencial na URL.
 * Qualquer outra coisa (`javascript:`, `http:`, outro host) vira nulo: o link vai para um `href` na tela.
 * `@` também: o check da coluna `invoice_url` o reprova, e um link aceito aqui que o insert recusa deixaria
 * a cobrança órfã no Asaas.
 */
export function collectionInvoiceUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 1000) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "sandbox.asaas.com" && url.username === "" && url.password === "" && url.port === "" && !url.href.includes("@") ? url.href : null;
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

/** Versão do aviso que a empresa precisa aceitar para ligar a demonstração. Mudou o aviso, aceita de novo. */
export const COLLECTION_DISCLAIMER_VERSION = "demo-test-data-2026-12-04";

export const COLLECTION_EVENTS = ["before_due", "early_overdue", "persistent_overdue", "agreement_request", "payment_promise", "payment_or_dispute"] as const;
export type CollectionEvent = typeof COLLECTION_EVENTS[number];
export const COLLECTION_SUSPENSIONS = ["paid", "contested", "divergent", "stale", "agreement", "excluded", "promise"] as const;
export type CollectionSuspension = typeof COLLECTION_SUSPENSIONS[number];
export type CollectionAction = "message_preview" | "voice_preview" | "human_task" | "consult_terms" | "schedule_followup" | "suspended";

const days = (min: number, max: number, fallback: number) => z.number().int().min(min).max(max).default(fallback);
export const collectionRulesSchema = z.object({
  staleAfterHours: days(1, 720, 48),
  beforeDue: z.object({ enabled: z.boolean().default(true), days: days(0, 60, 3) }).strict().prefault({}),
  earlyOverdue: z.object({ enabled: z.boolean().default(true), days: days(1, 90, 3) }).strict().prefault({}),
  persistentOverdue: z.object({ enabled: z.boolean().default(true), days: days(2, 365, 15), channel: z.enum(["whatsapp", "voice"]).default("whatsapp"), maxAttempts: days(1, 10, 3) }).strict().prefault({}),
  // Sem `validUntil` não há condição aprovada: nenhum acordo pode ser registrado.
  agreement: z.object({ enabled: z.boolean().default(true), maxInstallments: days(1, 48, 1), maxDiscountPercent: days(0, 100, 0), minDownPaymentPercent: days(0, 100, 0), validUntil: z.iso.date().nullable().default(null) }).strict().prefault({}),
  promise: z.object({ enabled: z.boolean().default(true), followUpDays: days(0, 30, 1) }).strict().prefault({}),
}).strict().refine((r) => r.persistentOverdue.days > r.earlyOverdue.days, { message: "persistent_must_follow_early", path: ["persistentOverdue", "days"] });
export type CollectionRules = z.output<typeof collectionRulesSchema>;

export interface CollectionDebtState {
  status: "open" | "paid" | "contested";
  dueOn: string;
  sourceUpdatedAt: Date;
  divergent: boolean;
  disputed: boolean;
  agreementPending: boolean;
  promisedOn: string | null;
  excluded: boolean;
}

/** Por que a régua não pode agir sobre este débito, ou nulo. A ordem é a da gravidade. */
export function suspensionOf(debt: CollectionDebtState, rules: CollectionRules, now: Date, today: string): CollectionSuspension | null {
  if (debt.status === "paid") return "paid";
  if (debt.status === "contested" || debt.disputed) return "contested";
  if (debt.divergent) return "divergent";
  if (now.getTime() - debt.sourceUpdatedAt.getTime() > rules.staleAfterHours * 3_600_000) return "stale";
  if (debt.agreementPending) return "agreement";
  if (debt.excluded) return "excluded";
  // Até o dia prometido, inclusive, espera. Depois dele o débito volta à régua.
  if (debt.promisedOn !== null && debt.promisedOn >= today) return "promise";
  return null;
}

export const addDays = (date: string, amount: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + amount * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export interface CollectionStep {
  event: CollectionEvent;
  action: CollectionAction;
  suspension: CollectionSuspension | null;
  /** Quando o passo caberia. Nulo: depende de uma pessoa. */
  scheduledOn: string | null;
}

/** O próximo passo que a régua mostraria para o débito, ou nulo quando não há nada a mostrar. */
export function collectionStep(debt: CollectionDebtState, rules: CollectionRules, now: Date, today: string, attempts: number): CollectionStep | null {
  const suspension = suspensionOf(debt, rules, now, today);
  if (suspension === "promise" && debt.promisedOn) {
    return rules.promise.enabled
      ? { event: "payment_promise", action: "schedule_followup", suspension, scheduledOn: addDays(debt.promisedOn, rules.promise.followUpDays) }
      : { event: "payment_promise", action: "suspended", suspension, scheduledOn: null };
  }
  if (suspension === "agreement") return { event: "agreement_request", action: rules.agreement.enabled ? "consult_terms" : "human_task", suspension, scheduledOn: null };
  if (suspension === "excluded") return { event: "payment_or_dispute", action: "suspended", suspension, scheduledOn: null };
  // Pagamento, contestação, divergência e dado velho: suspende e vai para uma pessoa. Não é parametrizável.
  if (suspension !== null) return { event: "payment_or_dispute", action: "human_task", suspension, scheduledOn: null };

  const late = daysBetween(debt.dueOn, today);
  if (late <= 0) {
    return rules.beforeDue.enabled && -late <= rules.beforeDue.days ? { event: "before_due", action: "message_preview", suspension, scheduledOn: today } : null;
  }
  if (late >= rules.persistentOverdue.days) {
    if (!rules.persistentOverdue.enabled) return null;
    const action = attempts >= rules.persistentOverdue.maxAttempts ? "human_task" : rules.persistentOverdue.channel === "voice" ? "voice_preview" : "message_preview";
    return { event: "persistent_overdue", action, suspension, scheduledOn: action === "human_task" ? null : today };
  }
  return rules.earlyOverdue.enabled && late >= rules.earlyOverdue.days ? { event: "early_overdue", action: "message_preview", suspension, scheduledOn: today } : null;
}
