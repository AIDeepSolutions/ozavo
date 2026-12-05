-- Recupera com Asaas (RF-16/17/18), SOMENTE em sandbox e desligado por padrão (t949).
-- A cobrança do responsável pela escola só nasce com a chave "Recupera real" da escola ligada, e a
-- chave só liga com o gate jurídico confirmado e registrado com ator. `environment` aceita só
-- 'sandbox': abrir produção exige uma migration nova, escolhida de propósito.
-- Aditiva: o código anterior ignora estas tabelas. Nada aqui cobra, envia ou liga por si.
-- Volta (migration nova, depois de reverter o código; nunca editar esta):
--   drop table collection_asaas_events; drop table collection_charges; drop table collection_real_settings;

create table collection_real_settings (
  organization_id uuid primary key references organizations(id),
  enabled boolean not null default false,
  environment text not null default 'sandbox' check (environment = 'sandbox'),
  gate_version text,
  gate_confirmed_at timestamptz,
  gate_confirmed_by uuid,
  api_key_enc text,
  webhook_token_enc text,
  updated_at timestamptz not null,
  check (not enabled or (gate_version is not null and gate_confirmed_at is not null and api_key_enc is not null and webhook_token_enc is not null)),
  foreign key (organization_id, gate_confirmed_by) references users(organization_id, id) on delete set null (gate_confirmed_by)
);

-- Uma cobrança por tentativa de receber um débito. Sem dado pessoal: nome e telefone ficam em
-- `collection_debts`, e o apagamento do débito leva a cobrança pela cascata.
create table collection_charges (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  debt_id uuid not null,
  environment text not null default 'sandbox' check (environment = 'sandbox'),
  asaas_charge_id text not null check (length(asaas_charge_id) between 1 and 200),
  amount_cents bigint not null check (amount_cents > 0),
  due_on date not null,
  status text not null check (status in ('pending','received','overdue','refunded')),
  invoice_url text check (invoice_url is null or invoice_url ~ '^https://sandbox\.asaas\.com/[^@ ]*$'),
  created_at timestamptz not null,
  updated_at timestamptz not null,
  received_at timestamptz,
  unique (organization_id, id),
  unique (organization_id, asaas_charge_id),
  foreign key (organization_id, debt_id) references collection_debts(organization_id, id) on delete cascade
);
-- No máximo uma cobrança em aberto por débito: clique repetido não gera segunda cobrança.
create unique index collection_charges_open_idx on collection_charges(organization_id, debt_id) where status in ('pending','overdue');
create index collection_charges_debt_idx on collection_charges(organization_id, debt_id);

-- Caixa de entrada da conciliação: o mesmo evento entregue duas vezes só vale uma.
create table collection_asaas_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  event_id text not null check (length(event_id) between 1 and 200),
  event_kind text not null check (length(event_kind) between 1 and 100),
  charge_id text,
  outcome text not null check (outcome in ('reconciled','divergent','overdue','refunded','unmatched','ignored')),
  received_at timestamptz not null,
  unique (organization_id, event_id)
);

alter table collection_real_settings enable row level security;
alter table collection_real_settings force row level security;
create policy organization_isolation on collection_real_settings
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
alter table collection_charges enable row level security;
alter table collection_charges force row level security;
create policy organization_isolation on collection_charges
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
alter table collection_asaas_events enable row level security;
alter table collection_asaas_events force row level security;
create policy organization_isolation on collection_asaas_events
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);

grant select, insert, update, delete on collection_real_settings, collection_charges to ozavo_app, ozavo_system;
-- A caixa de entrada é auditoria: não se reescreve.
grant select, insert on collection_asaas_events to ozavo_app, ozavo_system;
