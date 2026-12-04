-- Cobrança de inadimplentes (RF-16 a RF-18), demonstração com dados de teste. Só cadastro, prévia e
-- registro manual: nada aqui enfileira tarefa, notifica, liga, envia ou cobra.
-- Aditiva: o código anterior ignora estas tabelas.
-- Volta (migration nova, depois de reverter o código; nunca editar esta):
--   drop table collection_tasks; drop table collection_events; drop table collection_debts;
--   drop table collection_imports; drop table collection_settings;

-- Desligado por padrão: sem linha, ou com `enabled` falso, o módulo não faz nada.
create table collection_settings (
  organization_id uuid primary key references organizations(id),
  enabled boolean not null default false,
  rules jsonb not null default '{}',
  disclaimer_version text,
  accepted_at timestamptz,
  accepted_by uuid,
  updated_at timestamptz not null,
  check (not enabled or (accepted_at is not null and disclaimer_version is not null)),
  foreign key (organization_id, accepted_by) references users(organization_id, id) on delete set null (accepted_by)
);
create table collection_imports (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  actor_user_id uuid,
  at timestamptz not null,
  total integer not null,
  created integer not null,
  updated integer not null,
  rejected integer not null,
  divergent integer not null,
  unique (organization_id, id),
  foreign key (organization_id, actor_user_id) references users(organization_id, id) on delete set null (actor_user_id)
);
-- Único lugar com dado pessoal do módulo. O apagamento do titular (`eraseCaller`) remove a linha, e
-- os eventos e tarefas dela saem junto pela cascata.
create table collection_debts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  reference text not null check (length(reference) between 1 and 80),
  guardian_name text not null,
  phone_e164 text not null check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  due_on date not null,
  amount_cents bigint not null check (amount_cents > 0),
  status text not null check (status in ('open','paid','contested')),
  payment_link text,
  source_updated_at timestamptz not null,
  divergent boolean not null default false,
  disputed boolean not null default false,
  agreement_pending boolean not null default false,
  promised_on date,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  unique (organization_id, id),
  unique (organization_id, reference)
);
create index collection_debts_phone_idx on collection_debts(organization_id, phone_e164);
-- Histórico sem texto livre: só tipo, datas, valores e quem registrou.
create table collection_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  debt_id uuid not null,
  kind text not null check (kind in ('attempt','promise','agreement_request','agreement','dispute','payment','released')),
  at timestamptz not null,
  actor_user_id uuid,
  promised_on date,
  amount_cents bigint,
  unique (organization_id, id),
  foreign key (organization_id, debt_id) references collection_debts(organization_id, id) on delete cascade,
  foreign key (organization_id, actor_user_id) references users(organization_id, id) on delete set null (actor_user_id)
);
create index collection_events_debt_idx on collection_events(organization_id, debt_id, at);
create index collection_events_period_idx on collection_events(organization_id, at);
-- Tarefa humana do módulo. Separada de `follow_ups` de propósito: aquela tem lembrete e aviso.
create table collection_tasks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  debt_id uuid not null,
  reason text not null check (reason in ('paid','stale','divergent','contested','agreement')),
  created_at timestamptz not null,
  closed_at timestamptz,
  closed_by uuid,
  unique (organization_id, id),
  foreign key (organization_id, debt_id) references collection_debts(organization_id, id) on delete cascade,
  foreign key (organization_id, closed_by) references users(organization_id, id) on delete set null (closed_by)
);
create unique index collection_tasks_open_idx on collection_tasks(organization_id, debt_id, reason) where closed_at is null;

alter table collection_settings enable row level security;
alter table collection_settings force row level security;
create policy organization_isolation on collection_settings
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
alter table collection_imports enable row level security;
alter table collection_imports force row level security;
create policy organization_isolation on collection_imports
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
alter table collection_debts enable row level security;
alter table collection_debts force row level security;
create policy organization_isolation on collection_debts
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
alter table collection_events enable row level security;
alter table collection_events force row level security;
create policy organization_isolation on collection_events
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
alter table collection_tasks enable row level security;
alter table collection_tasks force row level security;
create policy organization_isolation on collection_tasks
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);

grant select, insert, update, delete on collection_settings, collection_debts, collection_tasks to ozavo_app, ozavo_system;
-- Lotes e histórico são auditoria: não se reescrevem. A cascata do apagamento roda como dona da tabela.
grant select, insert on collection_imports, collection_events to ozavo_app, ozavo_system;
