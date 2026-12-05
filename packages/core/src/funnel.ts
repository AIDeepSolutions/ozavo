import { createHash } from "node:crypto";
import { z } from "zod";
import { toE164 } from "./phone";
import type { OrgQuery } from "./types";

export const FUNNEL_STAGES = ["new", "contacted", "qualified", "scheduled", "visited", "negotiating", "enrolled", "no_response", "no_show", "lost", "ineligible", "opt_out"] as const;
export type FunnelStage = typeof FUNNEL_STAGES[number];
const transitions: Record<FunnelStage, readonly FunnelStage[]> = {
  new: ["contacted", "no_response", "lost", "ineligible", "opt_out"],
  contacted: ["qualified", "no_response", "lost", "ineligible", "opt_out"],
  qualified: ["scheduled", "lost", "ineligible", "opt_out"],
  scheduled: ["visited", "no_show", "lost", "opt_out"],
  visited: ["negotiating", "lost", "opt_out"],
  negotiating: ["enrolled", "lost", "opt_out"],
  no_response: ["contacted", "lost", "opt_out"],
  no_show: ["scheduled", "lost", "opt_out"],
  enrolled: [], lost: [], ineligible: [], opt_out: [],
};
export const canTransition = (from: FunnelStage, to: FunnelStage): boolean => transitions[from].includes(to);
export class FunnelError extends Error {}
const text = z.string().trim().max(200);
const contactSchema = z.object({
  name: text.min(1), phone: text.transform((raw, ctx) => {
    const phone = toE164(raw);
    if (phone === null) { ctx.addIssue({ code: "custom", message: "invalid_phone" }); return z.NEVER; }
    return phone;
  }),
  email: z.union([z.email(), z.literal("")]), externalId: text, source: text.min(1),
  stage: z.enum(FUNNEL_STAGES), interest: text, lastContact: z.union([z.iso.datetime({ offset: true }), z.literal("")]),
  contactBasis: text.min(1), situation: z.enum(["active", "opt_out"]), lossReason: text,
}).refine(v => v.stage !== "lost" || v.lossReason.length > 0);
export type FunnelContactInput = z.output<typeof contactSchema>;
export type PreviewStatus = "ready" | "invalid" | "duplicate_file" | "duplicate_base" | "opt_out" | "do_not_call";
export interface FunnelPreviewRow { line: number; status: PreviewStatus; data?: FunnelContactInput }
export const FUNNEL_CSV_COLUMNS = ["nome", "telefone", "email", "identificador", "origem", "estagio", "interesse", "ultimo_contato", "base_contato", "situacao", "motivo_perda"];

/** RFC 4180: vírgula ou ponto e vírgula, BOM, CRLF e campos entre aspas (inclusive quebras). */
export function csvRecords(input: string): string[][] {
  if (Buffer.byteLength(input) > 2_000_000) throw new FunnelError("csv_too_large");
  const source = input.replace(/^\uFEFF/, "");
  const delimiter = source.slice(0, source.indexOf("\n") < 0 ? source.length : source.indexOf("\n")).includes(";") ? ";" : ",";
  const records: string[][] = []; let row: string[] = []; let field = ""; let quoted = false; let closed = false;
  const push = (): void => { row.push(field); field = ""; closed = false; };
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quoted) {
      if (c === '"') { if (source[i + 1] === '"') { field += '"'; i++; } else { quoted = false; closed = true; } }
      else field += c;
    } else if (c === delimiter) push();
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && source[i + 1] === "\n") i++;
      push(); if (row.some(v => v !== "")) records.push(row); row = [];
    } else if (c === '"' && field === "" && !closed) quoted = true;
    else if (closed || c === '"') throw new FunnelError("invalid_csv");
    else field += c;
  }
  if (quoted) throw new FunnelError("invalid_csv");
  push(); if (row.some(v => v !== "")) records.push(row);
  if (records.length > 1501) throw new FunnelError("csv_too_many_rows");
  return records;
}

export function parseFunnelCsv(csv: string): FunnelPreviewRow[] {
  const [header, ...rows] = csvRecords(csv);
  if (!header || header.length !== FUNNEL_CSV_COLUMNS.length || new Set(header).size !== header.length || FUNNEL_CSV_COLUMNS.some(c => !header.includes(c))) throw new FunnelError("invalid_csv_columns");
  if (rows.length === 0) throw new FunnelError("empty_csv");
  const seen = new Set<string>();
  return rows.map((row, i) => {
    const v = (name: string): string => row[header.indexOf(name)]?.trim() ?? "";
    const parsed = contactSchema.safeParse({ name: v("nome"), phone: v("telefone"), email: v("email"), externalId: v("identificador"), source: v("origem"), stage: v("estagio"), interest: v("interesse"), lastContact: v("ultimo_contato"), contactBasis: v("base_contato"), situation: v("situacao"), lossReason: v("motivo_perda") });
    if (row.length !== header.length || !parsed.success) return { line: i + 2, status: "invalid" };
    const data = parsed.data;
    // Exclusão tem precedência e vale mesmo se outra linha do arquivo repete o telefone.
    const status = data.situation === "opt_out" || data.stage === "opt_out" ? "opt_out" : seen.has(data.phone) ? "duplicate_file" : "ready";
    seen.add(data.phone);
    return { line: i + 2, status, data };
  });
}

export async function previewFunnelImport(q: OrgQuery, csv: string): Promise<FunnelPreviewRow[]> {
  const rows = parseFunnelCsv(csv);
  const phones = rows.flatMap(r => r.data ? [r.data.phone] : []);
  const contacts = await q.many<{ phone: string; opted_out: boolean }>("select phone_e164 as phone, opted_out from funnel_contacts where phone_e164 = any($1::text[])", [phones]);
  const excluded = await q.many<{ e164: string }>("select e164 from do_not_call where e164 = any($1::text[])", [phones]);
  const optedOut = new Set([...contacts.filter(c => c.opted_out).map(c => c.phone), ...rows.filter(r => r.status === "opt_out").flatMap(r => r.data ? [r.data.phone] : [])]);
  const existing = new Set(contacts.map(c => c.phone)); const dnc = new Set(excluded.map(c => c.e164));
  return rows.map(r => {
    const phone = r.data?.phone;
    if (!phone) return r;
    return { ...r, status: optedOut.has(phone) ? "opt_out" : dnc.has(phone) ? "do_not_call" : r.status === "ready" && existing.has(phone) ? "duplicate_base" : r.status };
  });
}

/** Chamado dentro de withOrg: lote, contatos, oportunidades e eventos confirmam juntos. */
export async function confirmFunnelImport(q: OrgQuery, csv: string, actorId: string, at: Date, unit = "", period = ""): Promise<{ id: string; imported: number; rejected: number; replay: boolean }> {
  const hash = createHash("sha256").update(JSON.stringify([csv, unit, period])).digest("hex");
  // Serializa importações e alterações de etapa por empresa; nunca trava outra empresa.
  await q.exec("select pg_advisory_xact_lock(hashtextextended($1, 0))", [q.organizationId]);
  const prior = await q.one<{ id: string; imported: number; rejected: number }>("select id, imported, rejected from funnel_imports where content_hash=$1", [hash]);
  if (prior) return { ...prior, replay: true };
  const rows = await previewFunnelImport(q, csv);
  const ready = rows.filter(r => r.status === "ready" && r.data);
  const batch = await q.one<{ id: string }>("insert into funnel_imports (organization_id, content_hash, actor_user_id, at, total, imported, rejected) values ($1,$2,$3,$4,$5,$6,$7) returning id", [q.organizationId, hash, actorId, at, rows.length, ready.length, rows.length - ready.length]);
  if (!batch) throw new FunnelError("import_failed");
  // Uma declaração de opt-out só acrescenta proteção, nunca a remove. Não importa a oportunidade.
  for (const phone of new Set(rows.filter(r => r.status === "opt_out").flatMap(r => r.data ? [r.data.phone] : []))) {
    await q.exec("insert into do_not_call (organization_id,e164,reason) values ($1,$2,'opt_out') on conflict do nothing", [q.organizationId, phone]);
    await q.exec("update funnel_contacts set opted_out=true where phone_e164=$1", [phone]);
    // Pesquisa de satisfação (RF-07): o convite na fila simulada deste telefone sai dela.
    await q.exec("update survey_invites set status = 'skipped', skip_reason = 'opt_out', updated_at = $2 where status = 'queued' and contact_id in (select id from funnel_contacts where phone_e164 = $1)", [phone, at]);
  }
  for (const row of ready) {
    const d = row.data; if (!d) continue;
    const contact = await q.one<{ id: string }>(`insert into funnel_contacts (organization_id,name,phone_e164,email,external_id,source,contact_basis,last_contact_at,created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`, [q.organizationId,d.name,d.phone,d.email || null,d.externalId || null,d.source,d.contactBasis,d.lastContact || null,at]);
    if (!contact) throw new FunnelError("import_failed");
    const opportunity = await q.one<{ id: string }>(`insert into funnel_opportunities (organization_id,contact_id,unit,period,interest,stage,source,loss_reason,import_id,created_at,updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10) returning id`, [q.organizationId,contact.id,unit,period,d.interest,d.stage,d.source,d.lossReason || null,batch.id,at]);
    if (!opportunity) throw new FunnelError("import_failed");
    await q.exec("insert into funnel_stage_events (organization_id,opportunity_id,actor_user_id,at,to_stage,reason) values ($1,$2,$3,$4,$5,'import')", [q.organizationId,opportunity.id,actorId,at,d.stage]);
  }
  return { id: batch.id, imported: ready.length, rejected: rows.length - ready.length, replay: false };
}

export async function transitionFunnel(q: OrgQuery, id: string, to: FunnelStage, actorId: string, at: Date, reason: string, reversalOf?: string): Promise<void> {
  await q.exec("select pg_advisory_xact_lock(hashtextextended($1, 0))", [q.organizationId]);
  const opportunity = await q.one<{ stage: FunnelStage; contact_id: string }>("select stage, contact_id from funnel_opportunities where id=$1 for update", [id]);
  if (!opportunity) throw new FunnelError("not_found");
  if (reversalOf) {
    const last = await q.one<{ id: string; from_stage: FunnelStage | null; to_stage: FunnelStage }>("select id,from_stage,to_stage from funnel_stage_events where opportunity_id=$1 order by event_no desc limit 1", [id]);
    if (!reason.trim() || !last || last.id !== reversalOf || last.from_stage !== to || last.to_stage !== opportunity.stage || opportunity.stage === "opt_out") throw new FunnelError("invalid_reversal");
  } else if (!canTransition(opportunity.stage, to)) throw new FunnelError("invalid_transition");
  if (to === "lost" && !reason.trim()) throw new FunnelError("loss_reason_required");
  const blocked = await q.one("select 1 from funnel_contacts c where c.id=$1 and (c.opted_out or exists (select 1 from do_not_call d where d.e164=c.phone_e164))", [opportunity.contact_id]);
  if (blocked && to !== "opt_out") throw new FunnelError("contact_excluded");
  await q.exec("update funnel_opportunities set stage=$2,loss_reason=$3,updated_at=$4 where id=$1", [id,to,to === "lost" ? reason : null,at]);
  await q.exec("insert into funnel_stage_events (organization_id,opportunity_id,actor_user_id,at,from_stage,to_stage,reason,reversal_of) values ($1,$2,$3,$4,$5,$6,$7,$8)", [q.organizationId,id,actorId,at,opportunity.stage,to,reason || null,reversalOf || null]);
  if (to === "opt_out") {
    await q.exec("update funnel_contacts set opted_out=true where id=$1", [opportunity.contact_id]);
    // Pesquisa de satisfação (RF-07): o convite na fila simulada sai dela.
    await q.exec("update survey_invites set status = 'skipped', skip_reason = 'opt_out', updated_at = $2 where contact_id = $1 and status = 'queued'", [opportunity.contact_id, at]);
    await q.exec("insert into do_not_call (organization_id,e164,reason) select organization_id,phone_e164,'opt_out' from funnel_contacts where id=$1 on conflict do nothing", [opportunity.contact_id]);
  }
}

/** Células entre aspas, e fórmulas de planilha neutralizadas. */
export function funnelCsv(rows: unknown[][]): string {
  return rows.map(row => row.map(value => { const s = String(value ?? ""); return `"${(/^[\s]*[=+@-]/.test(s) ? "'" + s : s).replaceAll('"', '""')}"`; }).join(",")).join("\r\n");
}

export interface FunnelFilters { from?: string; until?: string; source?: string; campaign?: string; unit?: string }
export interface FunnelOpportunity { id: string; name: string; phone: string; unit: string; period: string; campaign: string; interest: string; stage: FunnelStage; source: string; lossReason: string | null }
export async function funnelReport(q: OrgQuery, filters: FunnelFilters) {
  const params = [filters.from || null, filters.until || null, filters.source || null, filters.campaign || null, filters.unit || null];
  const where = `($1::date is null or o.created_at >= $1::date) and ($2::date is null or o.created_at < $2::date + interval '1 day') and ($3::text is null or o.source=$3) and ($4::text is null or o.campaign=$4) and ($5::text is null or o.unit=$5)`;
  const items = await q.many<FunnelOpportunity>(`select o.id,c.name,c.phone_e164 as phone,o.unit,o.period,o.campaign,o.interest,o.stage,o.source,o.loss_reason as "lossReason" from funnel_opportunities o join funnel_contacts c on c.id=o.contact_id where ${where} order by o.created_at desc,o.id`, params);
  // Coorte por criação: cada oportunidade entra uma vez por etapa, mesmo após reversões.
  const reached = await q.many<{ stage: FunnelStage; count: number }>(`select e.to_stage as stage,count(distinct o.id)::int as count from funnel_opportunities o join funnel_stage_events e on e.opportunity_id=o.id where ${where} group by e.to_stage`, params);
  const stages = FUNNEL_STAGES.map((stage, i) => {
    const count = items.filter(o => o.stage === stage).length;
    const totalReached = reached.find(r => r.stage === stage)?.count ?? 0;
    const prior = i > 0 && i < 7 ? reached.find(r => r.stage === FUNNEL_STAGES[i - 1])?.count ?? 0 : 0;
    return { stage, count, reached: totalReached, conversion: prior ? totalReached / prior : null };
  });
  const losses = Object.create(null) as Record<string, number>;
  for (const item of items) if (item.stage === "lost") losses[item.lossReason ?? ""] = (losses[item.lossReason ?? ""] ?? 0) + 1;
  return { items, stages, losses, csv: funnelCsv([["id","name","phone","unit","period","campaign","interest","stage","source","loss_reason"], ...items.map(o => [o.id,o.name,o.phone,o.unit,o.period,o.campaign,o.interest,o.stage,o.source,o.lossReason])]), contacts: new Set(items.map(o => o.phone)).size, enrolled: items.filter(o => o.stage === "enrolled").length };
}

/**
 * Cadastro direto na lista de não ligar (tela ou lote colado). Quem entra sai também da fila de
 * convites de pesquisa na hora (t927 B2), sem esperar alguém tentar responder. Devolve quantos são novos.
 */
export async function addDoNotCallNumbers(q: OrgQuery, numbers: string[], reason: string | null, at: Date): Promise<number> {
  const added = await q.exec("insert into do_not_call (organization_id, e164, reason) select $1, unnest($2::text[]), $3 on conflict do nothing", [q.organizationId, numbers, reason]);
  await q.exec(
    "update survey_invites set status = 'skipped', skip_reason = 'do_not_call', updated_at = $2 where status = 'queued' and contact_id in (select id from funnel_contacts where phone_e164 = any($1::text[]))",
    [numbers, at]);
  return added;
}
