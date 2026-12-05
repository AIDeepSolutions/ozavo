import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { OrgQuery } from "../src/types";
import { createDb } from "../src/db";
import { withOrg, withSystem } from "../src/with-org";
import { createOrganization, openTestDbs } from "./helpers";

type Row = Record<string, unknown>;
/** Monta uma linha válida da tabela para a organização, apontando para linhas já criadas dela. */
type Factory = (organizationId: string, parents: Record<string, Row>) => Row;

const at = new Date("2026-01-15T12:00:00Z");
const unique = (prefix: string): string => `${prefix}-${randomUUID()}`;

// Uma fábrica por tabela com `organization_id`, em ordem de dependência. Tabela nova sem fábrica
// reprova este arquivo: é assim que ela é obrigada a entrar no teste de isolamento.
const factories: Record<string, Factory> = {
  asaas_events: (organization_id) => ({ organization_id, environment: "sandbox", event_id: unique("evt"), event_kind: "PAYMENT_RECEIVED", payload: {}, received_at: at }),
  asaas_subscriptions: (organization_id) => ({ organization_id, environment: "sandbox", subscription_id: unique("sub"), tenant_id: organization_id }),
  asaas_payments: (organization_id) => ({ organization_id, environment: "sandbox", subscription_id: unique("sub"), payment_id: unique("pay"), status: "paid" }),
  users: (organization_id) => ({ organization_id, email: `${unique("user")}@example.com`, name: "User", password_hash: "x", role: "owner" }),
  funnel_contacts: (organization_id) => ({ organization_id, name: "Fictício", phone_e164: "+5531999990000", source: "test", contact_basis: "consent", created_at: at }),
  funnel_imports: (organization_id, p) => ({ organization_id, content_hash: unique("hash"), actor_user_id: p.users?.id, at, total: 1, imported: 1, rejected: 0 }),
  funnel_opportunities: (organization_id, p) => ({ organization_id, contact_id: p.funnel_contacts?.id, source: "test", created_at: at, updated_at: at }),
  funnel_stage_events: (organization_id, p) => ({ organization_id, opportunity_id: p.funnel_opportunities?.id, actor_user_id: p.users?.id, at, to_stage: "new" }),
  collection_settings: (organization_id) => ({ organization_id, updated_at: at }),
  collection_imports: (organization_id, p) => ({ organization_id, actor_user_id: p.users?.id, at, total: 1, created: 1, updated: 0, rejected: 0, divergent: 0 }),
  collection_debts: (organization_id) => ({ organization_id, reference: unique("ref"), guardian_name: "Fictício", phone_e164: "+5531999990000", due_on: "2026-01-15", amount_cents: 100, status: "open", source_updated_at: at, created_at: at, updated_at: at }),
  collection_events: (organization_id, p) => ({ organization_id, debt_id: p.collection_debts?.id, kind: "attempt", at }),
  collection_real_settings: (organization_id) => ({ organization_id, updated_at: at }),
  collection_charges: (organization_id, p) => ({ organization_id, debt_id: p.collection_debts?.id, asaas_charge_id: unique("pay"), amount_cents: 100, due_on: "2026-01-15", status: "pending", created_at: at, updated_at: at }),
  collection_asaas_events: (organization_id) => ({ organization_id, event_id: unique("evt"), event_kind: "PAYMENT_RECEIVED", outcome: "ignored", received_at: at }),
  collection_tasks: (organization_id, p) => ({ organization_id, debt_id: p.collection_debts?.id, reason: "stale", created_at: at, closed_at: at }),
  lead_capture_settings: (organization_id) => ({ organization_id, updated_at: at }),
  lead_captures: (organization_id, p) => ({ organization_id, channel: "api", status: "processed", phone_e164: "+5531999990000", source: "test", contact_basis: "consent", outcome: "new_contact", contact_id: p.funnel_contacts?.id, received_at: at }),
  lead_responses: (organization_id, p) => ({ organization_id, contact_id: p.funnel_contacts?.id, capture_id: p.lead_captures?.id, priority: "normal", due_at: at, created_at: at, closed_at: at }),
  campaign_settings: (organization_id) => ({ organization_id, updated_at: at }),
  campaigns: (organization_id) => ({ organization_id, name: "Campanha fictícia", playbook: "missed_visit", channel: "text", status: "draft", created_at: at, updated_at: at }),
  campaign_items: (organization_id, p) => ({ organization_id, campaign_id: p.campaigns?.id, contact_id: p.funnel_contacts?.id, status: "stopped", reason: "stage:no_show", stop_reason: "declined", created_at: at, updated_at: at }),
  campaign_touches: (organization_id, p) => ({ organization_id, item_id: p.campaign_items?.id, contact_id: p.funnel_contacts?.id, channel: "text", at }),
  visit_settings: (organization_id) => ({ organization_id, updated_at: at }),
  school_visits: (organization_id) => ({ organization_id, guardian_name: "Fictício", phone_e164: "+5531999990000", starts_at: at, created_at: at, updated_at: at }),
  school_visit_events: (organization_id, p) => ({ organization_id, visit_id: p.school_visits?.id, to_status: "scheduled", at }),
  school_visit_messages: (organization_id, p) => ({ organization_id, visit_id: p.school_visits?.id, kind: "confirmation", reason: "scheduled", due_at: at, visit_starts_at: at, created_at: at }),
  survey_settings: (organization_id) => ({ organization_id, updated_at: at }),
  surveys: (organization_id) => ({ organization_id, name: "Pesquisa fictícia", questions: JSON.stringify([{ id: "a", kind: "text", prompt: "Comentário?" }]), status: "draft", created_at: at, updated_at: at }),
  survey_invites: (organization_id, p) => ({ organization_id, survey_id: p.surveys?.id, contact_id: p.funnel_contacts?.id, status: "answered", created_at: at, updated_at: at }),
  contact_feedback: (organization_id, p) => ({ organization_id, contact_id: p.funnel_contacts?.id, source: "manual", comment: "ok", created_at: at }),
  retention_tasks: (organization_id, p) => ({ organization_id, contact_id: p.funnel_contacts?.id, feedback_id: p.contact_feedback?.id, kind: "dissatisfaction", reason: "manual", summary: "Resumo fictício", status: "open", created_at: at }),
  sessions: (organization_id, p) => ({ organization_id, user_id: p.users?.id, token_hash: unique("token"), expires_at: at }),
  invites: (organization_id, p) => ({ organization_id, email: `${unique("invite")}@example.com`, name: "Invited", role: "operator", token_hash: unique("invite-token"), expires_at: at, created_by: p.users?.id }),
  settings: (organization_id) => ({ organization_id, key: unique("key"), value: { on: true } }),
  trunks: (organization_id) => ({ organization_id, name: "Trunk", host: "sip.example.com", auth_mode: "register" }),
  agents: (organization_id) => ({ organization_id, name: "Agent", engine: "simulated" }),
  phone_numbers: (organization_id, p) => ({ organization_id, trunk_id: p.trunks?.id, e164: `+55${Math.floor(1e10 + Math.random() * 9e10)}`, agent_id: p.agents?.id }),
  calls: (organization_id, p) => ({ organization_id, agent_id: p.agents?.id, direction: "inbound", channel: "phone", status: "ringing", started_at: at }),
  call_events: (organization_id, p) => ({ organization_id, call_id: p.calls?.id, at, kind: "call_started", payload: {} }),
  approvals: (organization_id, p) => ({ organization_id, call_id: p.calls?.id, question: "Pode?", default_on_timeout: "denied", expires_at: at }),
  tasks: (organization_id, p) => ({ organization_id, call_id: p.calls?.id, kind: "isolation_probe", payload: {}, status: "done" }),
  follow_ups: (organization_id, p) => ({ organization_id, call_id: p.calls?.id, title: "Retornar", owner_user_id: p.users?.id, due_at: at, created_at: at }),
  notifications: (organization_id, p) => ({ organization_id, call_id: p.calls?.id, follow_up_id: p.follow_ups?.id, channel: "panel", body: "Aviso" }),
  caller_notes: (organization_id, p) => ({ organization_id, call_id: p.calls?.id, caller_e164: "+5531999990000", text: "Nota", created_at: at }),
  outbound_policy: (organization_id) => ({ organization_id }),
  tenant_profiles: (organization_id) => ({ organization_id, created_at: at, updated_at: at }),
  api_keys: (organization_id) => ({ organization_id, name: "crm", key_prefix: "ozk_teste", key_hash: unique("api-key"), scopes: ["calls:outbound"], created_at: at }),
  webhook_subscriptions: (organization_id) => ({ organization_id, url: "https://hooks.example.com/isolation", events: ["call.ended"], secret_enc: "isolation-probe", created_at: at, updated_at: at }),
  knowledge_sources: (organization_id) => ({ organization_id, name: "Base", kind: "text", embedding_model: "openai/text-embedding-3-small", created_at: at, updated_at: at }),
  knowledge_versions: (organization_id, p) => ({ organization_id, source_id: p.knowledge_sources?.id, version: 1, embedding_model: "openai/text-embedding-3-small", created_at: at }),
  knowledge_chunks: (organization_id, p) => ({
    organization_id,
    source_id: p.knowledge_sources?.id,
    version_id: p.knowledge_versions?.id,
    position: 0,
    content: "Trecho",
    token_count: 2,
    search_text: "trecho",
    embedding: `[${new Array<number>(1536).fill(0.01).join(",")}]`,
    created_at: at,
  }),
  agent_knowledge_sources: (organization_id, p) => ({ organization_id, agent_id: p.agents?.id, source_id: p.knowledge_sources?.id, created_at: at }),
  knowledge_usage: (organization_id, p) => ({ organization_id, source_id: p.knowledge_sources?.id, version_id: p.knowledge_versions?.id, kind: "index", model: "openai/text-embedding-3-small", tokens: 10, cost_microcents: 100, at }),
  do_not_call: (organization_id) => ({ organization_id, e164: `+55${Math.floor(1e10 + Math.random() * 9e10)}` }),
  usage_ledger: (organization_id, p) => ({ organization_id, call_id: p.calls?.id, engine: "simulated", at }),
  plan_subscriptions: (organization_id) => ({ organization_id, plan: "starter", monthly_price_cents: 49700, included_minutes: 300, max_concurrent_calls: 2, cycle_started_on: "2026-01-15", updated_at: at }),
  usage_alerts: (organization_id) => ({ organization_id, period_start: "2026-01-15", threshold: 80, consumed_seconds: 14400, included_seconds: 18000, at }),
  plan_message_usage: (organization_id) => ({ organization_id, period_start: "2026-01-15", text_credits: 1, sends: 1, updated_at: at }),
  plan_message_usage_alerts: (organization_id) => ({ organization_id, period_start: "2026-01-15", metric: "sends", threshold: 80, consumed: 1, included: 2, at }),
  platform_school_plan_prices: (organization_id, p) => ({ organization_id, plan: "essencial", monthly_price_cents: 100, updated_by: p.users?.id, updated_at: at }),
  overage_charges: (organization_id) => ({
    organization_id,
    period_start: "2026-01-15",
    period_end: "2026-02-15",
    included_minutes: 300,
    consumed_seconds: 18600,
    overage_seconds: 600,
    overage_minutes: 10,
    price_cents_per_minute: 150,
    amount_cents: 1500,
    provider: "asaas_fake",
    provider_charge_id: unique("fake_pay"),
    idempotency_key: unique("overage"),
    status: "pending",
    due_date: "2026-02-20",
    created_at: at,
    updated_at: at,
  }),
  platform_fixed_costs: (organization_id) => ({ organization_id, month: "2026-01-01", vps_cents: 1000, updated_at: at }),
  operation_settings: (organization_id) => ({ organization_id, updated_at: at }),
  real_send_settings: (organization_id, p) => ({ organization_id, updated_at: at, updated_by: p.users?.id }),
  cadence_breakers: (organization_id) => ({ organization_id, line_e164: "+553133330000", day: "2026-01-15", total_calls: 1200, short_calls: 950, tripped_at: at }),
  // Encerrado de propósito: só cabe um pedido ABERTO na instalação inteira, e aqui há duas organizações.
  update_requests: (organization_id, p) => ({ organization_id, requested_by: p.users?.id, status: "succeeded", from_version: "0.1.0", target_version: "0.2.0" }),
  update_agent_status: (organization_id) => ({ organization_id, last_seen_at: at, announced_version: "0.1.0" }),
  whatsapp_sessions: (organization_id) => ({ organization_id, session_name: unique("session") }),
  whatsapp_call_sessions: (organization_id) => ({ organization_id, session_name: unique("call-session") }),
  whatsapp_meta_accounts: (organization_id) => ({ organization_id, business_account_id: unique("business"), phone_number_id: unique("phone-id"), access_token_enc: "enc-token", verify_token_enc: "enc-verify", app_secret_enc: "enc-secret", created_at: at, updated_at: at }),
  whatsapp_meta_conversations: (organization_id) => ({ organization_id, phone_e164: `+55${Math.floor(1e10 + Math.random() * 9e10)}`, last_inbound_at: at }),
  whatsapp_meta_messages: (organization_id) => ({ organization_id, message_id: unique("wamid"), phone_e164: `+55${Math.floor(1e10 + Math.random() * 9e10)}`, direction: "inbound", body: "Mensagem fictícia", status: "received", at }),
  human_handoffs: (organization_id) => ({ organization_id, phone_e164: `+55${Math.floor(1e10 + Math.random() * 9e10)}`, requested_by: "staff", reason: "Motivo fictício", summary: "Resumo fictício", created_at: at, updated_at: at }),
  organization_events: (organization_id, p) => ({ organization_id, at, kind: "isolation_probe", actor_user_id: p.users?.id, payload: {} }),
  external_refs: (organization_id) => ({ organization_id, entity: "enrollment", entity_id: unique("entity"), source: "erp:csv", external_id: unique("external") }),
  integration_events: (organization_id) => ({ organization_id, event_name: "enrollment.updated", version: 1, source: "erp:csv", idempotency_key: unique("event"), payload: {} }),
  inbound_events: (organization_id) => ({ organization_id, source: "erp:csv", external_event_id: unique("inbound"), event_name: "enrollment.updated", version: 1, payload: {} }),
  integration_exceptions: (organization_id) => ({ organization_id, source: "erp:csv", event_name: "enrollment.updated", idempotency_key: unique("exception"), reason: "Falha fictícia" }),
  integration_reconciliation_reports: (organization_id) => ({ organization_id, adapter: "erp-csv", status: "completed", divergences: [], started_at: at }),
  share_links: (organization_id, p) => ({
    organization_id,
    call_id: p.calls?.id,
    token_hash: unique("share-token"),
    kind: "recording",
    expires_at: at,
    max_uses: 10,
    created_by: p.users?.id,
    created_at: at,
  }),
};

const UNSCOPED_TABLES = ["organizations", "schema_migrations"];
const RLS_VIOLATION = "42501";

// Tabelas só de acréscimo: os papéis de aplicação e de sistema leem e inserem, e nunca alteram nem
// apagam. Para elas, os testes de isolamento abaixo conferem a recusa da permissão no lugar da
// alteração; todas as outras continuam provando que a dona altera e apaga as próprias linhas.
// Entrada nova precisa de motivo, e o teste de schema reprova lista que não bate com as permissões.
const APPEND_ONLY_TABLES: Record<string, string> = {
  collection_events: "histórico dos registros de cobrança; só sai pela cascata do apagamento do débito",
  collection_imports: "auditoria imutável dos lotes de débitos",
  collection_asaas_events: "caixa de entrada da conciliação do Recupera: o evento entregue não se reescreve",
  funnel_imports: "auditoria imutável dos lotes de importação",
  funnel_stage_events: "auditoria imutável das transições do funil",
  school_visit_events: "histórico das situações da visita; só sai pela cascata do apagamento da visita",
  organization_events: "auditoria dos direitos de quem ligou (registro 0014): registro que se reescreve não prova nada",
  plan_message_usage_alerts: "alerta de franquia por ciclo; só nasce uma vez por limiar",
};
const isAppendOnly = (table: string): boolean => Object.hasOwn(APPEND_ONLY_TABLES, table);
const PERMISSION_DENIED = { code: "42501", message: expect.stringMatching(/permission denied/) };

const { app, owner } = openTestDbs();

// A lista de tabelas vem do catálogo do Postgres, nunca de lista escrita à mão.
const catalog = await owner.pool.query<{ name: string; has_org: boolean; rls: boolean; forced: boolean; pk: string[] }>(`
  select c.relname as name,
         exists (select from pg_attribute a where a.attrelid = c.oid and a.attname = 'organization_id' and not a.attisdropped) as has_org,
         c.relrowsecurity as rls,
         c.relforcerowsecurity as forced,
         coalesce((select array_agg(a.attname::text order by a.attnum)
                     from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey)
                    where i.indrelid = c.oid and i.indisprimary), '{}') as pk
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'p')
   order by c.relname`);
const tables = catalog.rows;
const scoped = tables.filter((t) => t.has_org);
const pkOf = new Map(tables.map((t) => [t.name, t.pk]));

const ident = (name: string): string => `"${name.replaceAll('"', '""')}"`;

async function insert(q: OrgQuery, table: string, row: Row): Promise<Row> {
  const columns = Object.keys(row);
  const inserted = await q.one(
    `insert into ${ident(table)} (${columns.map(ident).join(", ")}) values (${columns.map((_, i) => `$${i + 1}`).join(", ")}) returning *`,
    Object.values(row),
  );
  if (!inserted) throw new Error(`insert into ${table} returned no row`);
  return inserted;
}

/** `where` que identifica a linha pela chave primária lida do catálogo. */
function byPk(table: string, row: Row, firstParam = 1): { where: string; params: unknown[] } {
  const pk = pkOf.get(table) ?? [];
  if (pk.length === 0) throw new Error(`table ${table} has no primary key`);
  return { where: pk.map((column, i) => `${ident(column)} = $${firstParam + i}`).join(" and "), params: pk.map((column) => row[column]) };
}

async function count(q: OrgQuery, table: string, where: string, params: unknown[]): Promise<number> {
  const row = await q.one<{ n: number }>(`select count(*)::int as n from ${ident(table)} where ${where}`, params);
  return row?.n ?? -1;
}

function factoryFor(table: string): Factory {
  const factory = factories[table];
  if (!factory) {
    throw new Error(`Table "${table}" has organization_id but no factory in isolation.db.test.ts: add one so its isolation is tested`);
  }
  return factory;
}

let orgA: string;
let orgB: string;
const rowsA: Record<string, Row> = {};
const rowsB: Record<string, Row> = {};

beforeAll(async () => {
  orgA = await createOrganization(app, "isolation A");
  orgB = await createOrganization(app, "isolation B");
  const known = new Set(scoped.map((t) => t.name));
  for (const [organizationId, rows] of [[orgA, rowsA], [orgB, rowsB]] as const) {
    await withOrg(app, organizationId, async (q) => {
      for (const [table, factory] of Object.entries(factories)) {
        if (known.has(table)) rows[table] = await insert(q, table, factory(organizationId, rows));
      }
    });
  }
});

afterAll(async () => {
  await app.close();
  await owner.close();
});

describe("schema", () => {
  it("runs the tests as an application role that cannot bypass RLS", async () => {
    const role = await app.pool.query<{ name: string; rolsuper: boolean; rolbypassrls: boolean }>(
      "select current_user::text as name, rolsuper, rolbypassrls from pg_roles where rolname = current_user",
    );
    expect(role.rows).toEqual([{ name: "ozavo_app", rolsuper: false, rolbypassrls: false }]);
  });

  it("finds the tables in the catalog", () => {
    expect(scoped.length).toBeGreaterThanOrEqual(14);
    expect(tables.map((t) => t.name)).toEqual(expect.arrayContaining(UNSCOPED_TABLES));
  });

  it("has organization_id on every table except organizations and schema_migrations", () => {
    expect(tables.filter((t) => !t.has_org).map((t) => t.name).sort()).toEqual([...UNSCOPED_TABLES].sort());
  });

  it("forces row level security on every product table", () => {
    const unprotected = tables.filter((t) => t.name !== "schema_migrations" && !(t.rls && t.forced)).map((t) => t.name);
    expect(unprotected).toEqual([]);
  });

  it("keeps the migration ledger out of reach of the application and system roles", async () => {
    await expect(app.pool.query("select 1 from schema_migrations")).rejects.toMatchObject({ code: "42501" });
    await expect(withSystem(app, (q) => q.many("select 1 from schema_migrations"))).rejects.toMatchObject({ code: "42501" });
  });

  it("has a separate system role that bypasses RLS without being superuser", async () => {
    const role = await withSystem(app, (q) =>
      q.one("select current_user::text as name, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb from pg_roles where rolname = current_user"),
    );
    expect(role).toEqual({ name: "ozavo_system", rolsuper: false, rolbypassrls: true, rolcreaterole: false, rolcreatedb: false });
  });

  it("does not make the application role a member of any role", async () => {
    const memberships = await owner.pool.query(
      "select roleid::regrole::text as role from pg_auth_members where member = 'ozavo_app'::regrole",
    );
    expect(memberships.rows).toEqual([]);
  });

  it("has no policy that reads a session switch other than the organization id", async () => {
    const policies = await owner.pool.query<{ tablename: string; qual: string; with_check: string }>(
      "select tablename::text, qual, with_check from pg_policies where schemaname = 'public'",
    );
    expect(policies.rows.length).toBe(scoped.length + 1);
    for (const policy of policies.rows) {
      const column = policy.tablename === "organizations" ? "id" : "organization_id";
      const expected = `(${column} = (NULLIF(current_setting('app.organization_id'::text, true), ''::text))::uuid)`;
      expect(policy.qual, policy.tablename).toBe(expected);
      expect(policy.with_check, policy.tablename).toBe(expected);
    }
  });

  it("grants change and delete on every table with organization_id except the append-only ones, which only read and insert", async () => {
    expect(Object.keys(APPEND_ONLY_TABLES).filter((name) => !scoped.some((t) => t.name === name))).toEqual([]);
    for (const [name, reason] of Object.entries(APPEND_ONLY_TABLES)) expect(reason.trim(), name).not.toBe("");
    const privileges = await owner.pool.query<{ name: string; role: string; can_select: boolean; can_insert: boolean; can_update: boolean; can_delete: boolean }>(
      `select t.name, r.role,
              has_table_privilege(r.role, format('public.%I', t.name), 'select') as can_select,
              has_table_privilege(r.role, format('public.%I', t.name), 'insert') as can_insert,
              has_table_privilege(r.role, format('public.%I', t.name), 'update') as can_update,
              has_table_privilege(r.role, format('public.%I', t.name), 'delete') as can_delete
         from unnest($1::text[]) as t(name), unnest(array['ozavo_app', 'ozavo_system']) as r(role)`,
      [scoped.map((t) => t.name)],
    );
    for (const row of privileges.rows) {
      const changes = !isAppendOnly(row.name);
      expect([row.can_select, row.can_insert, row.can_update, row.can_delete], `${row.name} as ${row.role}`).toEqual([true, true, changes, changes]);
    }
  });

  it("has a factory for every table with organization_id, and no stale factory", () => {
    expect(scoped.map((t) => t.name).filter((name) => !(name in factories))).toEqual([]);
    expect(Object.keys(factories).filter((name) => !scoped.some((t) => t.name === name))).toEqual([]);
  });
});

describe.each(scoped.map((t) => t.name))("isolation of %s", (table) => {
  it("lets the owning organization read and change its own row", async () => {
    factoryFor(table);
    const { where, params } = byPk(table, rowsA[table] ?? {});
    const change = (q: OrgQuery) => q.exec(`update ${ident(table)} set organization_id = organization_id where ${where}`, params);
    await withOrg(app, orgA, async (q) => expect(await count(q, table, where, params)).toBe(1));
    if (isAppendOnly(table)) await expect(withOrg(app, orgA, change)).rejects.toMatchObject(PERMISSION_DENIED);
    else await withOrg(app, orgA, async (q) => expect(await change(q)).toBe(1));
  });

  it("hides the row of organization A from organization B", async () => {
    factoryFor(table);
    const { where, params } = byPk(table, rowsA[table] ?? {});
    await withOrg(app, orgB, async (q) => {
      expect(await count(q, table, where, params)).toBe(0);
      expect(await count(q, table, "organization_id = $1", [orgA])).toBe(0);
      // B enxerga as próprias linhas: o zero acima é isolamento, não tabela inacessível.
      expect(await count(q, table, "true", [])).toBeGreaterThanOrEqual(1);
    });
  });

  it("does not let organization B update the row of organization A", async () => {
    factoryFor(table);
    const row = rowsA[table] ?? {};
    const { where, params } = byPk(table, row);
    // Tentativa de sequestro: trazer a linha de A para B.
    const steal = byPk(table, row, 2);
    const touch = (q: OrgQuery) => q.exec(`update ${ident(table)} set organization_id = organization_id where ${where}`, params);
    const take = (q: OrgQuery) => q.exec(`update ${ident(table)} set organization_id = $1 where ${steal.where}`, [orgB, ...steal.params]);
    for (const attempt of [touch, take]) {
      if (isAppendOnly(table)) await expect(withOrg(app, orgB, attempt)).rejects.toMatchObject(PERMISSION_DENIED);
      else await withOrg(app, orgB, async (q) => expect(await attempt(q)).toBe(0));
    }
    await withOrg(app, orgA, async (q) => expect(await count(q, table, where, params)).toBe(1));
  });

  it("does not let organization B move its own row into organization A", async () => {
    const row = rowsB[table] ?? {};
    const { where, params } = byPk(table, row, 2);
    await expect(
      withOrg(app, orgB, (q) => q.exec(`update ${ident(table)} set organization_id = $1 where ${where}`, [orgA, ...params])),
    ).rejects.toMatchObject(isAppendOnly(table) ? PERMISSION_DENIED : { code: RLS_VIOLATION });
  });

  it("does not let organization B delete the row of organization A", async () => {
    factoryFor(table);
    const { where, params } = byPk(table, rowsA[table] ?? {});
    const byKey = (q: OrgQuery) => q.exec(`delete from ${ident(table)} where ${where}`, params);
    const byOrg = (q: OrgQuery) => q.exec(`delete from ${ident(table)} where organization_id = $1`, [orgA]);
    for (const attempt of [byKey, byOrg]) {
      if (isAppendOnly(table)) await expect(withOrg(app, orgB, attempt)).rejects.toMatchObject(PERMISSION_DENIED);
      else await withOrg(app, orgB, async (q) => expect(await attempt(q)).toBe(0));
    }
    await withOrg(app, orgA, async (q) => expect(await count(q, table, where, params)).toBe(1));
  });

  it("refuses an insert for organization A made inside organization B", async () => {
    const row = factoryFor(table)(orgA, rowsA);
    await expect(withOrg(app, orgB, (q) => insert(q, table, row))).rejects.toMatchObject({ code: RLS_VIOLATION });
  });
});

describe("isolation of organizations", () => {
  it("shows an organization only itself", async () => {
    await withOrg(app, orgB, async (q) => {
      expect(await q.many<{ id: string }>("select id from organizations")).toEqual([{ id: orgB }]);
      expect(await q.exec("update organizations set name = 'taken' where id = $1", [orgA])).toBe(0);
      expect(await q.exec("delete from organizations where id = $1", [orgA])).toBe(0);
    });
    await expect(
      withOrg(app, orgB, (q) => q.exec("insert into organizations (id, name) values ($1, 'intruder')", [randomUUID()])),
    ).rejects.toMatchObject({ code: RLS_VIOLATION });
    await withOrg(app, orgA, async (q) => expect(await q.one("select name from organizations")).toEqual({ name: "isolation A" }));
  });
});

describe("phone numbers", () => {
  it("cannot be attached to a trunk of another organization", async () => {
    await expect(
      withOrg(app, orgB, (q) =>
        q.exec("insert into phone_numbers (organization_id, trunk_id, e164) values ($1, $2, '+5531900000001')", [orgB, rowsA.trunks?.id]),
      ),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      withOrg(app, orgB, (q) => q.exec("update phone_numbers set trunk_id = $1 where id = $2", [rowsA.trunks?.id, rowsB.phone_numbers?.id])),
    ).rejects.toMatchObject({ code: "23503" });
  });

  it("always has a trunk", async () => {
    await expect(
      withOrg(app, orgB, (q) => q.exec("insert into phone_numbers (organization_id, e164) values ($1, '+5531900000002')", [orgB])),
    ).rejects.toMatchObject({ code: "23502" });
  });

  it("cannot be reserved by another organization: the same number may exist in both", async () => {
    const taken = String(rowsA.phone_numbers?.e164);
    await withOrg(app, orgB, async (q) => {
      expect(await q.exec("insert into phone_numbers (organization_id, trunk_id, e164) values ($1, $2, $3)", [orgB, rowsB.trunks?.id, taken])).toBe(1);
      expect(await count(q, "phone_numbers", "e164 = $1", [taken])).toBe(1);
    });
    await expect(
      withOrg(app, orgB, (q) => q.exec("insert into phone_numbers (organization_id, trunk_id, e164) values ($1, $2, $3)", [orgB, rowsB.trunks?.id, taken])),
    ).rejects.toMatchObject({ code: "23505" });
  });
});

describe("withOrg and withSystem", () => {
  it("reads nothing outside a scoped transaction, even on a reused connection", async () => {
    await withOrg(app, orgA, (q) => q.many("select 1"));
    for (const { name } of [...scoped, { name: "organizations" }]) {
      const result = await app.pool.query<{ n: number }>(`select count(*)::int as n from ${ident(name)}`);
      expect(result.rows[0]?.n, name).toBe(0);
    }
  });

  it("withSystem sees every organization", async () => {
    const seen = await withSystem(app, (q) => q.many<{ id: string }>("select id from organizations where id = any ($1)", [[orgA, orgB]]));
    expect(seen.map((row) => row.id).sort()).toEqual([orgA, orgB].sort());
  });

  it("gives no access to organization A when organization B turns on app.system", async () => {
    await withOrg(app, orgB, async (q) => {
      await q.many("select set_config('app.system', 'on', true)");
      for (const { name } of scoped) {
        expect(await count(q, name, "organization_id = $1", [orgA]), name).toBe(0);
        // Tabela só de acréscimo recusa qualquer delete pela permissão; a recusa é provada acima.
        if (!isAppendOnly(name)) expect(await q.exec(`delete from ${ident(name)} where organization_id = $1`, [orgA]), name).toBe(0);
      }
      expect(await count(q, "organizations", "id = $1", [orgA])).toBe(0);
    });
    await withOrg(app, orgA, async (q) => {
      for (const { name } of scoped) expect(await count(q, name, "true", []), name).toBeGreaterThanOrEqual(1);
    });
  });

  it("does not let the application role become the system role", async () => {
    await expect(withOrg(app, orgB, (q) => q.exec("set local role ozavo_system"))).rejects.toMatchObject({ code: "42501" });
    await expect(withOrg(app, orgB, (q) => q.exec("set local session authorization ozavo_system"))).rejects.toMatchObject({ code: "42501" });
    // Desligar row_security não abre nada: para quem não tem BYPASSRLS a consulta passa a ser recusada.
    await expect(
      withOrg(app, orgB, async (q) => {
        await q.exec("set local row_security = off");
        return count(q, "users", "organization_id = $1", [orgA]);
      }),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("refuses withSystem on a Db created without the system connection", async () => {
    const appOnly = createDb(process.env.TEST_DATABASE_URL ?? "");
    try {
      await expect(withSystem(appOnly, (q) => q.many("select 1"))).rejects.toThrow(/no system pool/);
    } finally {
      await appOnly.close();
    }
  });

  it("rolls back when the callback throws and commits when it returns", async () => {
    const key = unique("rollback");
    await expect(
      withOrg(app, orgA, async (q) => {
        await q.exec("insert into settings (organization_id, key, value) values ($1, $2, '1')", [orgA, key]);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    await withOrg(app, orgA, async (q) => {
      expect(await count(q, "settings", "key = $1", [key])).toBe(0);
      await q.exec("insert into settings (organization_id, key, value) values ($1, $2, '1')", [orgA, key]);
    });
    await withOrg(app, orgA, async (q) => expect(await count(q, "settings", "key = $1", [key])).toBe(1));
  });

  it("exposes the organization id and refuses one that is not a uuid", async () => {
    expect(await withOrg(app, orgA, async (q) => q.organizationId)).toBe(orgA);
    await expect(withOrg(app, "not-a-uuid", async () => 1)).rejects.toThrow(/organization id/);
  });

  it("does not let a row point at a row of another organization", async () => {
    // Chave estrangeira ignora RLS; quem barra é a chave composta (organization_id, id).
    await expect(
      withOrg(app, orgB, (q) =>
        q.exec("insert into call_events (organization_id, call_id, at, kind) values ($1, $2, $3, 'call_started')", [orgB, rowsA.calls?.id, at]),
      ),
    ).rejects.toMatchObject({ code: "23503" });
  });
});
