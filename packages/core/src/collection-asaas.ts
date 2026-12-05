// Recupera real (RF-16/17/18) com Asaas, SOMENTE em sandbox e desligado por padrão (t949).
// Gera a cobrança do responsável pela escola, recebe o webhook de pagamento e concilia com o débito.
// Três travas, todas conferidas aqui e provadas por teste: o módulo de cobrança ligado, a chave
// "Recupera real" da escola ligada e o gate jurídico confirmado com ator na versão vigente. O cliente
// do Asaas não aceita ambiente: só fala com o sandbox. Este arquivo não manda mensagem nem liga: o
// link da cobrança fica na tela, e qualquer envio ao responsável é outro cartão, pelo portão de envio.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { asaasCollectionClient, collectionAsaasEvent, type CollectionAsaasEvent } from "./asaas-client";
import { CollectionError, collectionInternals, collectionSettings } from "./collection";
import { collectionInvoiceUrl, suspensionOf } from "./collection-rules";
import { recordOrgEvent } from "./events";
import { decryptSecret, encryptSecret } from "./secrets";
import type { Db, OrgQuery } from "./types";
import { withOrg } from "./with-org";

/** Versão do texto do gate jurídico. Mudou o texto, a escola confirma de novo e a chave volta a ficar desligada. */
export const COLLECTION_REAL_GATE_VERSION = "recupera-real-gate-2026-12-05";

export interface CollectionRealSettings {
  /** Efetivo: chave ligada, gate vigente confirmado e módulo de cobrança ligado. */
  enabled: boolean;
  environment: "sandbox";
  gateVersion: string;
  gateConfirmedAt: Date | null;
  gateConfirmedBy: string | null;
  hasApiKey: boolean;
  hasWebhookToken: boolean;
}

interface RealRow { enabled: boolean; gateVersion: string | null; gateConfirmedAt: Date | null; gateConfirmedBy: string | null; apiKeyEnc: string | null; webhookTokenEnc: string | null }
const REAL_SQL = `select enabled, gate_version as "gateVersion", gate_confirmed_at as "gateConfirmedAt", gate_confirmed_by as "gateConfirmedBy",
  api_key_enc as "apiKeyEnc", webhook_token_enc as "webhookTokenEnc" from collection_real_settings`;

const gateIsCurrent = (row: RealRow | null): boolean => row !== null && row.gateVersion === COLLECTION_REAL_GATE_VERSION && row.gateConfirmedAt !== null;

export async function collectionRealSettings(q: OrgQuery): Promise<CollectionRealSettings> {
  const row = await q.one<RealRow>(REAL_SQL);
  const moduleOn = (await collectionSettings(q)).enabled;
  return {
    enabled: moduleOn && row?.enabled === true && gateIsCurrent(row), environment: "sandbox", gateVersion: COLLECTION_REAL_GATE_VERSION,
    gateConfirmedAt: gateIsCurrent(row) ? row!.gateConfirmedAt : null, gateConfirmedBy: gateIsCurrent(row) ? row!.gateConfirmedBy : null,
    hasApiKey: row?.apiKeyEnc != null, hasWebhookToken: row?.webhookTokenEnc != null,
  };
}

export const collectionRealInput = z.object({
  enabled: z.boolean(),
  /** Confirmação do gate jurídico: vale só para a versão vigente do texto. */
  confirmGate: z.boolean().optional(),
  gateVersion: z.string().max(100).optional(),
  apiKey: z.string().min(1).max(500).optional(),
  rotateWebhookToken: z.boolean().optional(),
}).strict();
export type CollectionRealInput = z.output<typeof collectionRealInput>;

/** Devolve o token do webhook em claro uma única vez, quando ele nasce ou é trocado. */
export async function saveCollectionRealSettings(q: OrgQuery, input: CollectionRealInput, key: Buffer, actorId: string, at: Date): Promise<CollectionRealSettings & { webhookToken: string | null }> {
  if (q.organizationId === "") throw new CollectionError("organization_required");
  await collectionInternals.lock(q);
  if (input.enabled) await collectionInternals.requireEnabled(q);
  const current = await q.one<RealRow>(`${REAL_SQL} for update`);
  const confirming = input.confirmGate === true && input.gateVersion === COLLECTION_REAL_GATE_VERSION;
  if (input.enabled && !gateIsCurrent(current) && !confirming) throw new CollectionError("legal_gate_required");
  const apiKeyEnc = input.apiKey ? encryptSecret(input.apiKey, key) : current?.apiKeyEnc ?? null;
  const fresh = input.rotateWebhookToken === true || current?.webhookTokenEnc == null ? randomBytes(32).toString("hex") : null;
  const webhookTokenEnc = fresh ? encryptSecret(fresh, key) : current?.webhookTokenEnc ?? null;
  if (input.enabled && apiKeyEnc === null) throw new CollectionError("api_key_required");
  const newGate = confirming && !gateIsCurrent(current);
  const values = [
    q.organizationId, input.enabled, newGate ? COLLECTION_REAL_GATE_VERSION : current?.gateVersion ?? null, newGate ? at : current?.gateConfirmedAt ?? null,
    newGate ? actorId : current?.gateConfirmedBy ?? null, apiKeyEnc, webhookTokenEnc, at,
  ];
  await q.exec(
    `insert into collection_real_settings (organization_id, enabled, gate_version, gate_confirmed_at, gate_confirmed_by, api_key_enc, webhook_token_enc, updated_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8)
     on conflict (organization_id) do update set enabled = excluded.enabled, gate_version = excluded.gate_version, gate_confirmed_at = excluded.gate_confirmed_at,
       gate_confirmed_by = excluded.gate_confirmed_by, api_key_enc = excluded.api_key_enc, webhook_token_enc = excluded.webhook_token_enc, updated_at = excluded.updated_at`, values);
  await recordOrgEvent(q, "collection_real_changed", { enabled: input.enabled, gateConfirmed: newGate }, at, actorId);
  return { ...(await collectionRealSettings(q)), webhookToken: fresh };
}

/** A trava de tudo que sai para o Asaas: sem as três condições, nada é chamado. */
async function requireCollectionReal(q: OrgQuery): Promise<string> {
  const row = await q.one<RealRow>(REAL_SQL);
  if (!(await collectionRealSettings(q)).enabled || row?.apiKeyEnc == null) throw new CollectionError("real_disabled");
  return row.apiKeyEnc;
}

// --- gerar a cobrança --------------------------------------------------------------------------

export interface CollectionChargeDeps { db: Db; secretKey: Buffer; fetch: typeof fetch; now(): Date }
export interface CollectionChargeResult { chargeId: string; asaasChargeId: string; invoiceUrl: string | null; created: boolean }

/**
 * Gera a cobrança do débito no sandbox do Asaas. A rede é consultada fora da transação: lê e
 * decide, chama, e só então grava. Clique repetido devolve a cobrança em aberto sem chamar o Asaas.
 */
export async function generateCollectionCharge(deps: CollectionChargeDeps, organizationId: string, debtId: string, actorId: string): Promise<CollectionChargeResult> {
  const prepared = await withOrg(deps.db, organizationId, async (q) => {
    await collectionInternals.lock(q);
    const rules = await collectionInternals.requireEnabled(q);
    const apiKeyEnc = await requireCollectionReal(q);
    const [debt] = await collectionInternals.loadDebts(q, debtId);
    if (!debt) throw new CollectionError("not_found");
    if (debt.status === "paid") throw new CollectionError("debt_paid");
    const at = deps.now();
    const today = await collectionInternals.localToday(q, at);
    if (suspensionOf(debt, rules, at, today) !== null) throw new CollectionError("debt_suspended");
    const open = await q.one<{ id: string; asaas: string; url: string | null }>(
      `select id, asaas_charge_id as asaas, invoice_url as url from collection_charges where debt_id = $1 and status in ('pending','overdue')`, [debtId]);
    if (open) return { existing: { chargeId: open.id, asaasChargeId: open.asaas, invoiceUrl: open.url, created: false } as CollectionChargeResult | null, debt, today, apiKey: "" };
    return { existing: null, debt, today, apiKey: decryptApiKey(apiKeyEnc, deps.secretKey) };
  });
  if (prepared.existing) return prepared.existing;
  const { debt, today, apiKey } = prepared;
  const dueOn = debt.dueOn > today ? debt.dueOn : today;
  const client = asaasCollectionClient(apiKey, deps.fetch);
  let remote: { id: string; invoiceUrl?: string | undefined };
  try {
    const customer = await client.createCustomer(debt.name);
    remote = await client.createPayment({ customer, valueCents: debt.amountCents, dueDate: dueOn, description: `Débito ${debt.reference}`.slice(0, 200), externalReference: debt.id });
  } catch (error) {
    if (error instanceof Error) throw new CollectionError("asaas_unavailable");
    throw error;
  }
  return withOrg(deps.db, organizationId, async (q) => {
    await collectionInternals.lock(q);
    const at = deps.now();
    // Duas pessoas clicando juntas: a primeira grava, a segunda devolve a mesma cobrança.
    const raced = await q.one<{ id: string; asaas: string; url: string | null }>(
      `select id, asaas_charge_id as asaas, invoice_url as url from collection_charges where debt_id = $1 and status in ('pending','overdue')`, [debt.id]);
    if (raced) return { chargeId: raced.id, asaasChargeId: raced.asaas, invoiceUrl: raced.url, created: false };
    const row = await q.one<{ id: string }>(
      `insert into collection_charges (organization_id, debt_id, asaas_charge_id, amount_cents, due_on, status, invoice_url, created_at, updated_at)
       values ($1,$2,$3,$4,$5,'pending',$6,$7,$7) returning id`, [q.organizationId, debt.id, remote.id, debt.amountCents, dueOn, collectionInvoiceUrl(remote.invoiceUrl), at]);
    await recordOrgEvent(q, "collection_charge_created", { amountCents: debt.amountCents, environment: "sandbox" }, at, actorId);
    return { chargeId: row!.id, asaasChargeId: remote.id, invoiceUrl: collectionInvoiceUrl(remote.invoiceUrl), created: true };
  });
}

function decryptApiKey(enc: string, key: Buffer): string {
  try {
    return decryptSecret(enc, key);
  } catch (error) {
    if (error instanceof Error) throw new CollectionError("api_key_unreadable");
    throw error;
  }
}

// --- webhook e conciliação ---------------------------------------------------------------------

type Outcome = "reconciled" | "divergent" | "overdue" | "refunded" | "unmatched" | "ignored";
export interface CollectionWebhookResult { status: 200 | 400 | 401 | 403; body: { ok: boolean; data?: { received: true; repeated: boolean; outcome: Outcome } } }

const digest = (value: string): Buffer => createHash("sha256").update(value).digest();
/** Falha ao decifrar o token de UMA escola é recusa dela, nunca erro do servidor. */
function tokenMatches(received: string, enc: string | null, key: Buffer): boolean {
  let expected = "";
  try { expected = enc === null ? "" : decryptSecret(enc, key); } catch (error) { if (!(error instanceof Error)) throw error; }
  // Compara sempre, até sem token cadastrado: o tempo não diz se a escola existe.
  const same = timingSafeEqual(digest(received), digest(expected));
  return same && expected !== "";
}

/**
 * Autentica pelo token da escola (cifrado em repouso), exige a chave "Recupera real" ligada e só
 * então lê o evento. A organização vem da rota e só vale com o token dela; erro não ecoa o corpo.
 */
export async function handleCollectionAsaasWebhook(deps: { db: Db; secretKey: Buffer; now(): Date }, organizationId: string, token: string, rawBody: string): Promise<CollectionWebhookResult> {
  if (!z.uuid().safeParse(organizationId).success) return { status: 401, body: { ok: false } };
  const auth = await withOrg(deps.db, organizationId, async (q) => ({ row: await q.one<RealRow>(REAL_SQL), real: (await collectionRealSettings(q)).enabled }));
  if (!tokenMatches(token, auth.row?.webhookTokenEnc ?? null, deps.secretKey)) return { status: 401, body: { ok: false } };
  if (!auth.real) return { status: 403, body: { ok: false } };
  let raw: unknown;
  try { raw = JSON.parse(rawBody); } catch (error) { if (error instanceof SyntaxError) return { status: 400, body: { ok: false } }; throw error; }
  const parsed = collectionAsaasEvent.safeParse(raw);
  if (!parsed.success || (parsed.data.event.startsWith("PAYMENT_") && !parsed.data.payment)) return { status: 400, body: { ok: false } };
  const result = await withOrg(deps.db, organizationId, (q) => reconcileCollectionAsaasEvent(q, parsed.data, deps.now()));
  return { status: 200, body: { ok: true, data: { received: true, ...result } } };
}

/** Idempotente: o mesmo evento, ou o mesmo pagamento por outro evento, não paga nem registra duas vezes. */
export async function reconcileCollectionAsaasEvent(q: OrgQuery, event: CollectionAsaasEvent, now: Date): Promise<{ repeated: boolean; outcome: Outcome }> {
  await collectionInternals.lock(q);
  const seen = await q.one<{ outcome: Outcome }>("select outcome from collection_asaas_events where event_id = $1", [event.id]);
  if (seen) return { repeated: true, outcome: seen.outcome };
  const outcome = await apply(q, event, now);
  await q.exec("insert into collection_asaas_events (organization_id, event_id, event_kind, charge_id, outcome, received_at) values ($1,$2,$3,$4,$5,$6)",
    [q.organizationId, event.id, event.event, event.payment?.id ?? null, outcome, now]);
  return { repeated: false, outcome };
}

interface ChargeRow { id: string; debtId: string; status: "pending" | "received" | "overdue" | "refunded"; amountCents: string }

async function apply(q: OrgQuery, event: CollectionAsaasEvent, now: Date): Promise<Outcome> {
  const kind = event.event;
  if (!event.payment) return "ignored";
  if (!["PAYMENT_CONFIRMED", "PAYMENT_RECEIVED", "PAYMENT_OVERDUE", "PAYMENT_REFUNDED", "PAYMENT_CHARGEBACK_REQUESTED"].includes(kind)) return "ignored";
  const charge = await q.one<ChargeRow>(`select id, debt_id as "debtId", status, amount_cents as "amountCents" from collection_charges where asaas_charge_id = $1 for update`, [event.payment.id]);
  if (!charge) return "unmatched";
  // Máquina de estados da cobrança: pending → overdue → received → refunded. `refunded` não volta, e um
  // evento fora de ordem (confirmação nova depois do estorno, vencida depois de paga) não muda nada.
  if (kind === "PAYMENT_OVERDUE") {
    if (charge.status !== "pending") return "ignored";
    await q.exec("update collection_charges set status = 'overdue', updated_at = $2 where id = $1", [charge.id, now]);
    return "overdue";
  }
  if (kind === "PAYMENT_REFUNDED" || kind === "PAYMENT_CHARGEBACK_REQUESTED") {
    if (charge.status === "refunded") return "ignored";
    await q.exec("update collection_charges set status = 'refunded', updated_at = $2 where id = $1", [charge.id, now]);
    // O dinheiro voltou: o débito reabre e uma pessoa decide. Nunca fica "pago" sem pagamento.
    const reopened = await q.exec("update collection_debts set status = 'open', divergent = true, updated_at = $2 where id = $1 and status = 'paid'", [charge.debtId, now]);
    if (reopened > 0) await collectionInternals.openTask(q, charge.debtId, "divergent", now);
    await recordOrgEvent(q, "collection_charge_reconciled", { outcome: "refunded", environment: "sandbox" }, now);
    return "refunded";
  }
  // Pagamento: só cobrança em aberto. Recebida repete sem efeito; estornada não é quitada de novo.
  if (charge.status === "refunded") return "ignored";
  if (charge.status === "received") return "reconciled";
  const paidCents = Math.round(event.payment.value * 100);
  if (paidCents !== Number(charge.amountCents)) {
    // Valor diferente do combinado: não quita sozinho. Suspende o débito e entrega a uma pessoa.
    await q.exec("update collection_debts set divergent = true, updated_at = $2 where id = $1", [charge.debtId, now]);
    await collectionInternals.openTask(q, charge.debtId, "divergent", now);
    await recordOrgEvent(q, "collection_charge_reconciled", { outcome: "divergent", environment: "sandbox" }, now);
    return "divergent";
  }
  await q.exec("update collection_charges set status = 'received', received_at = $2, updated_at = $2 where id = $1", [charge.id, now]);
  const paid = await q.exec("update collection_debts set status = 'paid', promised_on = null, agreement_pending = false, updated_at = $2 where id = $1 and status <> 'paid'", [charge.debtId, now]);
  // Só o débito que ainda não estava pago ganha o registro de pagamento (o arquivo da escola pode ter chegado antes).
  if (paid > 0) await collectionInternals.recordCollectionEvent(q, charge.debtId, "payment", now, null, { amountCents: paidCents });
  await recordOrgEvent(q, "collection_charge_reconciled", { outcome: "reconciled", environment: "sandbox", amountCents: paidCents }, now);
  return "reconciled";
}
