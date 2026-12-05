// Cobrança de inadimplentes (RF-16 a RF-18), demonstração com dados de teste. Este módulo lê e grava
// só as tabelas `collection_*`: não enfileira tarefa, não notifica, não liga e não envia nada
// (cerca `collection-sends-nothing`). A fonte da verdade de pagamento é o arquivo da escola.
import { z } from "zod";
import { COLLECTION_DISCLAIMER_VERSION, collectionInvoiceUrl, collectionRulesSchema, collectionStep, suspensionOf, type CollectionDebtState, type CollectionRules, type CollectionStep, type CollectionSuspension } from "./collection-rules";
import { csvRecords } from "./funnel";
import { toE164 } from "./phone";
import type { OrgQuery } from "./types";

export class CollectionError extends Error {}
export const COLLECTION_CSV_COLUMNS = ["referencia", "responsavel", "telefone", "vencimento", "valor_atualizado", "situacao", "link_pagamento", "atualizado_em"];
const STATUS = { aberto: "open", pago: "paid", contestado: "contested" } as const;
/** Folga para relógio adiantado de quem gerou o arquivo. */
const CLOCK_SKEW_MS = 5 * 60_000;

// --- configuração -----------------------------------------------------------------------------

export interface CollectionSettings { enabled: boolean; acceptedAt: Date | null; disclaimerVersion: string; rules: CollectionRules }

export async function collectionSettings(q: OrgQuery): Promise<CollectionSettings> {
  const row = await q.one<{ enabled: boolean; rules: unknown; acceptedAt: Date | null; version: string | null }>(
    `select enabled, rules, accepted_at as "acceptedAt", disclaimer_version as version from collection_settings`);
  const stored = collectionRulesSchema.safeParse(row?.rules ?? {});
  // Aviso aceito em versão antiga não vale: o módulo volta a ficar desligado.
  const enabled = row?.enabled === true && row.version === COLLECTION_DISCLAIMER_VERSION;
  return { enabled, acceptedAt: enabled ? row.acceptedAt : null, disclaimerVersion: COLLECTION_DISCLAIMER_VERSION, rules: stored.success ? stored.data : collectionRulesSchema.parse({}) };
}

/** O que o salvamento devolve: a configuração e quantos débitos saíram por desligar. */
export interface CollectionSettingsSaved extends CollectionSettings { discardedDebts: number }

export async function saveCollectionSettings(q: OrgQuery, input: { enabled: boolean; accept?: boolean; disclaimerVersion?: string; rules?: CollectionRules }, actorId: string, at: Date): Promise<CollectionSettingsSaved> {
  if (q.organizationId === "") throw new CollectionError("organization_required");
  await lock(q);
  const current = await collectionSettings(q);
  const accepting = input.accept === true && input.disclaimerVersion === COLLECTION_DISCLAIMER_VERSION;
  if (input.enabled && !current.enabled && !accepting) throw new CollectionError("acceptance_required");
  const rules = collectionRulesSchema.parse(input.rules ?? current.rules);
  const acceptedNow = input.enabled && !current.enabled;
  const values = [input.enabled, JSON.stringify(rules), acceptedNow ? COLLECTION_DISCLAIMER_VERSION : null, acceptedNow ? at : null, acceptedNow ? actorId : null, at];
  // Atualiza antes de inserir: o `check` valeria sobre a linha proposta de um `on conflict`, que não traz o aceite.
  const updated = await q.exec(
    `update collection_settings set enabled = $1, rules = $2, disclaimer_version = coalesce($3, disclaimer_version),
       accepted_at = coalesce($4, accepted_at), accepted_by = coalesce($5, accepted_by), updated_at = $6`, values);
  if (updated === 0) {
    await q.exec("insert into collection_settings (enabled, rules, disclaimer_version, accepted_at, accepted_by, updated_at, organization_id) values ($1,$2,$3,$4,$5,$6,$7)", [...values, q.organizationId]);
  }
  // Desligado não guarda dado pessoal: os débitos saem inteiros (nome, telefone, referência, link,
  // valores), e a cascata leva o histórico e as tarefas. `collection_imports` fica: só contagens.
  const discardedDebts = input.enabled ? 0 : await q.exec("delete from collection_debts");
  // O Recupera real depende do módulo ligado: desligar o módulo desliga a chave junto (os segredos ficam).
  if (!input.enabled) await q.exec("update collection_real_settings set enabled = false, updated_at = $1 where enabled", [at]);
  return { ...(await collectionSettings(q)), discardedDebts };
}

async function requireEnabled(q: OrgQuery): Promise<CollectionRules> {
  const settings = await collectionSettings(q);
  if (!settings.enabled) throw new CollectionError("module_disabled");
  return settings.rules;
}

/** Serializa importação, prévia e registros da mesma empresa; nunca trava outra. */
async function lock(q: OrgQuery): Promise<void> {
  await q.exec("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`collection:${q.organizationId}`]);
}

/** O dia de hoje no fuso da empresa (o mesmo da política de saída), e não no do servidor. */
async function localToday(q: OrgQuery, at: Date): Promise<string> {
  const row = await q.one<{ today: string }>(
    "select ($1::timestamptz at time zone coalesce((select timezone from outbound_policy limit 1), 'America/Sao_Paulo'))::date::text as today", [at]);
  if (!row) throw new CollectionError("clock_unavailable");
  return row.today;
}

// --- importação (RF-16) -----------------------------------------------------------------------

const isDate = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);

/** `1234,56`, `1.234,56` ou `1234.56`, em centavos; nulo se não for um valor positivo claro. */
export function parseAmountCents(raw: string): number | null {
  const match = /^(\d{1,9})(?:[.,](\d{2}))?$/.exec(raw) ?? /^(\d{1,3}(?:\.\d{3}){1,2}),(\d{2})$/.exec(raw);
  if (!match?.[1]) return null;
  const cents = Number(match[1].replaceAll(".", "")) * 100 + Number(match[2] ?? 0);
  return cents > 0 ? cents : null;
}

function isHttpsLink(value: string): boolean {
  const url = URL.canParse(value) ? new URL(value) : null;
  return url !== null && url.protocol === "https:" && url.username === "" && url.password === "";
}

const debtSchema = z.object({
  reference: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(200),
  phone: z.string().transform((raw, ctx) => {
    const phone = toE164(raw);
    if (phone === null) { ctx.addIssue({ code: "custom", message: "invalid_phone" }); return z.NEVER; }
    return phone;
  }),
  dueOn: z.string().transform((raw) => raw.replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, "$3-$2-$1")).refine(isDate),
  amountCents: z.string().transform((raw, ctx) => {
    const cents = parseAmountCents(raw);
    if (cents === null) { ctx.addIssue({ code: "custom", message: "invalid_amount" }); return z.NEVER; }
    return cents;
  }),
  status: z.enum(["aberto", "pago", "contestado"]).transform((s) => STATUS[s]),
  link: z.string().trim().max(500).refine((v) => v === "" || isHttpsLink(v)),
  updatedAt: z.iso.datetime({ offset: true }).transform((v) => new Date(v)),
});
export type CollectionRowData = z.output<typeof debtSchema>;

export type CollectionRowStatus = "new" | "update" | "unchanged" | "outdated" | "divergent" | "duplicate_file" | "invalid";
export interface CollectionPreviewRow { line: number; status: CollectionRowStatus; reference: string; data?: CollectionRowData; /** Entra já suspenso. */ suspends?: "paid" | "contested" | "stale" }

export function parseCollectionCsv(csv: string, now: Date): CollectionPreviewRow[] {
  let records: string[][];
  try { records = csvRecords(csv); }
  catch (error) { throw new CollectionError(error instanceof Error ? error.message : "invalid_csv"); }
  const [header, ...rows] = records;
  if (!header || header.length !== COLLECTION_CSV_COLUMNS.length || COLLECTION_CSV_COLUMNS.some((c) => !header.includes(c))) throw new CollectionError("invalid_csv_columns");
  if (rows.length === 0) throw new CollectionError("empty_csv");
  const parsed: CollectionPreviewRow[] = rows.map((row, i) => {
    const v = (name: string): string => row[header.indexOf(name)]?.trim() ?? "";
    const result = debtSchema.safeParse({ reference: v("referencia"), name: v("responsavel"), phone: v("telefone"), dueOn: v("vencimento"), amountCents: v("valor_atualizado"), status: v("situacao"), link: v("link_pagamento"), updatedAt: v("atualizado_em") });
    const reference = v("referencia").slice(0, 80);
    if (row.length !== header.length || !result.success || result.data.updatedAt.getTime() > now.getTime() + CLOCK_SKEW_MS) return { line: i + 2, status: "invalid", reference };
    return { line: i + 2, status: "new", reference, data: result.data };
  });
  // Mesma referência repetida: idêntica é duplicata; diferente é divergência, e nenhuma delas entra.
  const first = new Map<string, string>();
  const conflicting = new Set<string>();
  for (const row of parsed) {
    if (!row.data) continue;
    const print = JSON.stringify(row.data);
    const seen = first.get(row.reference);
    if (seen === undefined) first.set(row.reference, print);
    else if (seen !== print) conflicting.add(row.reference);
    else row.status = "duplicate_file";
  }
  for (const row of parsed) if (row.data && conflicting.has(row.reference)) row.status = "divergent";
  return parsed;
}

interface StoredDebt { id: string; reference: string; name: string; phone: string; dueOn: string; amountCents: string; status: "open" | "paid" | "contested"; link: string | null; updatedAt: Date }
const STORED_SQL = `select id, reference, guardian_name as name, phone_e164 as phone, due_on::text as "dueOn", amount_cents as "amountCents", status,
  payment_link as link, source_updated_at as "updatedAt" from collection_debts where reference = any($1::text[])`;

/** Reconciliação de uma linha com o que já existe. Em dúvida, divergente: nada é sobrescrito. */
function reconcile(row: CollectionRowData, stored: StoredDebt): CollectionRowStatus {
  // Outro telefone pode ser outra pessoa: nunca troca sozinho para quem a dívida seria mostrada.
  if (stored.phone !== row.phone || stored.dueOn !== row.dueOn) return "divergent";
  const same = stored.name === row.name && Number(stored.amountCents) === row.amountCents && stored.status === row.status && (stored.link ?? "") === row.link;
  const age = row.updatedAt.getTime() - stored.updatedAt.getTime();
  // Arquivo velho é ignorado, a não ser que fale em pagamento ou contestação que a base não tem.
  if (age < 0) return row.status !== "open" && stored.status === "open" ? "divergent" : "outdated";
  if (age === 0) return same ? "unchanged" : "divergent";
  if (stored.status === "paid" && row.status !== "paid") return "divergent";
  return "update";
}

async function classify(q: OrgQuery, csv: string, at: Date, rules: CollectionRules): Promise<{ rows: CollectionPreviewRow[]; stored: Map<string, StoredDebt> }> {
  const rows = parseCollectionCsv(csv, at);
  const stored = new Map((await q.many<StoredDebt>(STORED_SQL, [rows.map((r) => r.reference)])).map((d) => [d.reference, d]));
  for (const row of rows) {
    if (!row.data || row.status !== "new") continue;
    const existing = stored.get(row.reference);
    if (existing) row.status = reconcile(row.data, existing);
    if (row.status === "new" || row.status === "update") {
      if (row.data.status !== "open") row.suspends = row.data.status;
      else if (at.getTime() - row.data.updatedAt.getTime() > rules.staleAfterHours * 3_600_000) row.suspends = "stale";
    }
  }
  return { rows, stored };
}

export async function previewCollectionImport(q: OrgQuery, csv: string, at: Date): Promise<CollectionPreviewRow[]> {
  const rules = await requireEnabled(q);
  return (await classify(q, csv, at, rules)).rows;
}

export interface CollectionImportResult { total: number; created: number; updated: number; rejected: number; divergent: number }

/** Dentro de `withOrg`: lote, débitos, eventos e tarefas confirmam juntos. */
export async function confirmCollectionImport(q: OrgQuery, csv: string, actorId: string, at: Date): Promise<CollectionImportResult> {
  await lock(q);
  const rules = await requireEnabled(q);
  const { rows, stored } = await classify(q, csv, at, rules);
  const result: CollectionImportResult = { total: rows.length, created: 0, updated: 0, rejected: 0, divergent: 0 };
  for (const row of rows) {
    const d = row.data;
    const existing = stored.get(row.reference);
    if (d && row.status === "new") {
      const inserted = await q.one<{ id: string }>(
        `insert into collection_debts (organization_id, reference, guardian_name, phone_e164, due_on, amount_cents, status, payment_link, source_updated_at, created_at, updated_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10) returning id`,
        [q.organizationId, d.reference, d.name, d.phone, d.dueOn, d.amountCents, d.status, d.link || null, d.updatedAt, at]);
      if (!inserted) throw new CollectionError("import_failed");
      if (row.suspends) await openTask(q, inserted.id, row.suspends, at);
      result.created += 1;
    } else if (d && existing && row.status === "update") {
      await q.exec("update collection_debts set guardian_name=$2, amount_cents=$3, status=$4, payment_link=$5, source_updated_at=$6, updated_at=$7 where id=$1",
        [existing.id, d.name, d.amountCents, d.status, d.link || null, d.updatedAt, at]);
      // Só o que era acompanhado em aberto (ou contestado) conta como pagamento conciliado.
      if (d.status === "paid" && existing.status !== "paid") {
        await recordCollectionEvent(q, existing.id, "payment", d.updatedAt, null, { amountCents: d.amountCents });
        await q.exec("update collection_debts set promised_on=null, agreement_pending=false where id=$1", [existing.id]);
      }
      if (row.suspends) await openTask(q, existing.id, row.suspends, at);
      result.updated += 1;
    } else {
      result.rejected += 1;
      if (row.status === "divergent") {
        result.divergent += 1;
        if (existing) {
          await q.exec("update collection_debts set divergent=true, updated_at=$2 where id=$1", [existing.id, at]);
          await openTask(q, existing.id, "divergent", at);
        }
      }
    }
  }
  await q.exec("insert into collection_imports (organization_id, actor_user_id, at, total, created, updated, rejected, divergent) values ($1,$2,$3,$4,$5,$6,$7,$8)",
    [q.organizationId, actorId, at, result.total, result.created, result.updated, result.rejected, result.divergent]);
  return result;
}

// --- tarefas e registros humanos --------------------------------------------------------------

type TaskReason = "paid" | "stale" | "divergent" | "contested" | "agreement";
const TASK_REASONS: ReadonlySet<string> = new Set(["paid", "stale", "divergent", "contested", "agreement"]);

/** Uma tarefa aberta por motivo; fechada, só volta se o débito mudar depois. */
async function openTask(q: OrgQuery, debtId: string, reason: TaskReason, at: Date): Promise<void> {
  await q.exec(
    `insert into collection_tasks (organization_id, debt_id, reason, created_at)
     select d.organization_id, d.id, $2, $3 from collection_debts d where d.id = $1
        and not exists (select 1 from collection_tasks t where t.debt_id = d.id and t.reason = $2 and (t.closed_at is null or t.created_at >= d.updated_at))
     on conflict do nothing`,
    [debtId, reason, at]);
}

type EventKind = "attempt" | "promise" | "agreement_request" | "agreement" | "dispute" | "payment" | "released";
async function recordCollectionEvent(q: OrgQuery, debtId: string, kind: EventKind, at: Date, actorId: string | null, extra: { promisedOn?: string; amountCents?: number } = {}): Promise<void> {
  await q.exec("insert into collection_events (organization_id, debt_id, kind, at, actor_user_id, promised_on, amount_cents) values ($1,$2,$3,$4,$5,$6,$7)",
    [q.organizationId, debtId, kind, at, actorId, extra.promisedOn ?? null, extra.amountCents ?? null]);
}

export interface CollectionDebt extends CollectionDebtState { id: string; reference: string; name: string; phone: string; amountCents: number; link: string | null; attempts: number;
  /** Cobrança mais recente do Recupera real (sandbox), se houver. */
  chargeStatus: "pending" | "received" | "overdue" | "refunded" | null; chargeUrl: string | null }
const DEBTS_SQL = `
  select d.id, d.reference, d.guardian_name as name, d.phone_e164 as phone, d.due_on::text as "dueOn", d.amount_cents as "amountCents", d.status,
         d.payment_link as link, d.source_updated_at as "sourceUpdatedAt", d.divergent, d.disputed, d.agreement_pending as "agreementPending",
         d.promised_on::text as "promisedOn",
         exists (select 1 from do_not_call n where n.e164 = d.phone_e164) as excluded,
         (select count(*)::int from collection_events e where e.debt_id = d.id and e.kind = 'attempt') as attempts,
         (select c.status from collection_charges c where c.debt_id = d.id order by c.created_at desc, c.id limit 1) as "chargeStatus",
         (select c.invoice_url from collection_charges c where c.debt_id = d.id order by c.created_at desc, c.id limit 1) as "chargeUrl"
    from collection_debts d where ($1::uuid is null or d.id = $1) order by d.due_on, d.reference`;

async function loadDebts(q: OrgQuery, id: string | null = null): Promise<CollectionDebt[]> {
  return (await q.many<CollectionDebt>(DEBTS_SQL, [id])).map((d) => ({ ...d, amountCents: Number(d.amountCents), chargeUrl: collectionInvoiceUrl(d.chargeUrl) }));
}

export interface CollectionTask { id: string; debtId: string; reference: string; reason: TaskReason; createdAt: Date }
export interface CollectionOverview { settings: CollectionSettings; debts: Array<CollectionDebt & { suspension: CollectionSuspension | null }>; tasks: CollectionTask[] }

/** Desligado, devolve só a configuração: nenhum dado do módulo sai. */
export async function collectionOverview(q: OrgQuery, at: Date): Promise<CollectionOverview> {
  const settings = await collectionSettings(q);
  if (!settings.enabled) return { settings, debts: [], tasks: [] };
  const today = await localToday(q, at);
  const debts = (await loadDebts(q)).map((d) => ({ ...d, suspension: suspensionOf(d, settings.rules, at, today) }));
  const tasks = await q.many<CollectionTask>(
    `select t.id, t.debt_id as "debtId", d.reference, t.reason, t.created_at as "createdAt"
       from collection_tasks t join collection_debts d on d.id = t.debt_id where t.closed_at is null order by t.created_at, d.reference`);
  return { settings, debts, tasks };
}

export interface CollectionPlanItem extends CollectionStep {
  debtId: string;
  reference: string;
  name: string;
  /** A única mensagem inicial possível: confirma identidade, sem valor, vencimento, link ou dívida. */
  message: "identity_check" | null;
}

/** A prévia da régua. Abre as tarefas humanas das suspensões; não executa nenhum passo. */
export async function previewCollectionPlan(q: OrgQuery, at: Date): Promise<CollectionPlanItem[]> {
  await lock(q);
  const rules = await requireEnabled(q);
  const today = await localToday(q, at);
  const plan: CollectionPlanItem[] = [];
  for (const debt of await loadDebts(q)) {
    const step = collectionStep(debt, rules, at, today, debt.attempts);
    if (!step) continue;
    if (step.suspension !== null && TASK_REASONS.has(step.suspension)) await openTask(q, debt.id, step.suspension as TaskReason, at);
    plan.push({ ...step, debtId: debt.id, reference: debt.reference, name: debt.name, message: step.action === "message_preview" || step.action === "voice_preview" ? "identity_check" : null });
  }
  return plan;
}

export const collectionActionSchema = z.discriminatedUnion("kind", [
  // Contato feito pela equipe por fora: só um registro, para os indicadores.
  z.object({ kind: z.literal("attempt") }).strict(),
  z.object({ kind: z.literal("promise"), date: z.iso.date() }).strict(),
  z.object({ kind: z.literal("dispute") }).strict(),
  z.object({ kind: z.literal("agreement_request") }).strict(),
  z.object({ kind: z.literal("agreement"), installments: z.number().int().min(1), discountPercent: z.number().min(0).max(100), downPaymentPercent: z.number().min(0).max(100) }).strict(),
]);
export type CollectionActionInput = z.output<typeof collectionActionSchema>;

export async function recordCollectionAction(q: OrgQuery, debtId: string, action: CollectionActionInput, actorId: string, at: Date): Promise<void> {
  await lock(q);
  const rules = await requireEnabled(q);
  const today = await localToday(q, at);
  const [debt] = await loadDebts(q, debtId);
  if (!debt) throw new CollectionError("not_found");
  if (debt.status === "paid") throw new CollectionError("debt_paid");
  const suspension = suspensionOf(debt, rules, at, today);
  if (action.kind === "attempt") {
    // Antes de cobrar, valida saldo e situação: suspenso não recebe tentativa.
    if (suspension !== null) throw new CollectionError("debt_suspended");
    await recordCollectionEvent(q, debtId, "attempt", at, actorId);
  } else if (action.kind === "promise") {
    if (action.date < today) throw new CollectionError("promise_in_the_past");
    if (suspension === "contested" || suspension === "divergent") throw new CollectionError("debt_suspended");
    await q.exec("update collection_debts set promised_on=$2 where id=$1", [debtId, action.date]);
    await recordCollectionEvent(q, debtId, "promise", at, actorId, { promisedOn: action.date });
  } else if (action.kind === "dispute") {
    await q.exec("update collection_debts set disputed=true, updated_at=$2 where id=$1", [debtId, at]);
    await recordCollectionEvent(q, debtId, "dispute", at, actorId);
    await openTask(q, debtId, "contested", at);
  } else if (action.kind === "agreement_request") {
    await q.exec("update collection_debts set agreement_pending=true, updated_at=$2 where id=$1", [debtId, at]);
    await recordCollectionEvent(q, debtId, "agreement_request", at, actorId);
    await openTask(q, debtId, "agreement", at);
  } else {
    if (suspension !== null && suspension !== "agreement" && suspension !== "promise") throw new CollectionError("debt_suspended");
    const terms = rules.agreement;
    // A condição aprovada é a da escola; fora dela ou vencida, nada se concede.
    if (!terms.enabled || terms.validUntil === null || terms.validUntil < today || action.installments > terms.maxInstallments
      || action.discountPercent > terms.maxDiscountPercent || action.downPaymentPercent < terms.minDownPaymentPercent) throw new CollectionError("agreement_out_of_terms");
    await q.exec("update collection_debts set agreement_pending=true, updated_at=$2 where id=$1", [debtId, at]);
    await recordCollectionEvent(q, debtId, "agreement", at, actorId);
    await openTask(q, debtId, "agreement", at);
  }
}

/** Fecha a tarefa. `release` devolve o débito à régua, e só vale para o que uma pessoa pode resolver. */
export async function closeCollectionTask(q: OrgQuery, taskId: string, release: boolean, actorId: string, at: Date): Promise<void> {
  await lock(q);
  await requireEnabled(q);
  const task = await q.one<{ debtId: string; reason: TaskReason }>(`select debt_id as "debtId", reason from collection_tasks where id=$1 and closed_at is null for update`, [taskId]);
  if (!task) throw new CollectionError("not_found");
  if (release) {
    // Pagamento e dado velho só mudam com arquivo novo da escola.
    const column = { divergent: "divergent", contested: "disputed", agreement: "agreement_pending", paid: null, stale: null }[task.reason];
    if (column === null) throw new CollectionError("needs_new_data");
    await q.exec(`update collection_debts set ${column}=false where id=$1`, [task.debtId]);
    await recordCollectionEvent(q, task.debtId, "released", at, actorId);
  }
  await q.exec("update collection_tasks set closed_at=$2, closed_by=$3 where id=$1", [taskId, at, actorId]);
}

// --- indicadores (RF-18) ----------------------------------------------------------------------

export interface CollectionAmount { count: number; amountCents: number }
export interface CollectionIndicators {
  /** Retrato de agora, sobre os débitos com vencimento no período. */
  eligibleContacts: number;
  overdueTrackedCents: number;
  suspended: number;
  /** Registros com data no período. */
  attempts: number;
  agreements: number;
  promises: number;
  reconciled: CollectionAmount;
  /** Pagamento com contato, promessa ou acordo registrado antes. Associação no tempo, não causa. */
  associated: CollectionAmount;
  spontaneous: CollectionAmount;
  /** Recupera real (sandbox): cobranças geradas e recebidas no período, e o que está em aberto agora. */
  charges: { generated: CollectionAmount; received: CollectionAmount; open: CollectionAmount };
}

export async function collectionIndicators(q: OrgQuery, period: { from: string; until: string }, at: Date): Promise<CollectionIndicators> {
  const rules = await requireEnabled(q);
  const today = await localToday(q, at);
  const debts = (await loadDebts(q)).filter((d) => d.dueOn >= period.from && d.dueOn <= period.until);
  const free = debts.filter((d) => suspensionOf(d, rules, at, today) === null);
  const rows = await q.many<{ kind: EventKind; associated: boolean; count: number; amount: string }>(
    `with zone as (select coalesce((select timezone from outbound_policy limit 1), 'America/Sao_Paulo') as name)
     select e.kind,
            e.kind = 'payment' and exists (select 1 from collection_events p where p.debt_id = e.debt_id and p.kind in ('attempt','promise','agreement') and p.at <= e.at) as associated,
            count(*)::int as count, coalesce(sum(e.amount_cents), 0) as amount
       from collection_events e, zone
      where (e.at at time zone zone.name)::date between $1::date and $2::date
      group by 1, 2`, [period.from, period.until]);
  const total = (kind: EventKind, associated?: boolean): CollectionAmount => rows.filter((r) => r.kind === kind && (associated === undefined || r.associated === associated))
    .reduce((sum, r) => ({ count: sum.count + r.count, amountCents: sum.amountCents + Number(r.amount) }), { count: 0, amountCents: 0 });
  const charge = await q.one<{ generated: number; generated_cents: string; received: number; received_cents: string; open: number; open_cents: string }>(
    `with zone as (select coalesce((select timezone from outbound_policy limit 1), 'America/Sao_Paulo') as name)
     select count(*) filter (where (c.created_at at time zone zone.name)::date between $1::date and $2::date)::int as generated,
            coalesce(sum(c.amount_cents) filter (where (c.created_at at time zone zone.name)::date between $1::date and $2::date), 0) as generated_cents,
            count(*) filter (where c.status = 'received' and (c.received_at at time zone zone.name)::date between $1::date and $2::date)::int as received,
            coalesce(sum(c.amount_cents) filter (where c.status = 'received' and (c.received_at at time zone zone.name)::date between $1::date and $2::date), 0) as received_cents,
            count(*) filter (where c.status in ('pending','overdue'))::int as open,
            coalesce(sum(c.amount_cents) filter (where c.status in ('pending','overdue')), 0) as open_cents
       from zone left join collection_charges c on true`, [period.from, period.until]);
  const amountOf = (count: number | undefined, cents: string | undefined): CollectionAmount => ({ count: count ?? 0, amountCents: Number(cents ?? 0) });
  return {
    charges: { generated: amountOf(charge?.generated, charge?.generated_cents), received: amountOf(charge?.received, charge?.received_cents), open: amountOf(charge?.open, charge?.open_cents) },
    eligibleContacts: new Set(free.map((d) => d.phone)).size,
    overdueTrackedCents: debts.filter((d) => d.status !== "paid" && d.dueOn < today).reduce((sum, d) => sum + d.amountCents, 0),
    suspended: debts.length - free.length,
    attempts: total("attempt").count,
    agreements: total("agreement").count,
    promises: total("promise").count,
    reconciled: total("payment"),
    associated: total("payment", true),
    spontaneous: total("payment", false),
  };
}

/** Para `collection-asaas.ts` (o Recupera real) gravar no mesmo caminho do resto do módulo, sem copiar a regra. */
export const collectionInternals = { requireEnabled, lock, localToday, openTask, recordCollectionEvent, loadDebts };
