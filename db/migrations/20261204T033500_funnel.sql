-- Funil genérico. Cadastro apenas: importar não origina chamadas nem mensagens.
create table funnel_contacts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  name text not null,
  phone_e164 text not null check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  email text,
  external_id text,
  source text not null,
  contact_basis text not null check (length(trim(contact_basis)) > 0),
  opted_out boolean not null default false,
  last_contact_at timestamptz,
  created_at timestamptz not null,
  unique (organization_id, id),
  unique (organization_id, phone_e164)
);
create table funnel_imports (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  content_hash text not null,
  actor_user_id uuid not null,
  at timestamptz not null,
  total integer not null,
  imported integer not null,
  rejected integer not null,
  unique (organization_id, id),
  unique (organization_id, content_hash),
  foreign key (organization_id, actor_user_id) references users(organization_id, id)
);
create table funnel_opportunities (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  contact_id uuid not null,
  unit text not null default '',
  period text not null default '',
  interest text not null default '',
  stage text not null default 'new' check (stage in ('new','contacted','qualified','scheduled','visited','negotiating','enrolled','no_response','no_show','lost','ineligible','opt_out')),
  source text not null,
  loss_reason text,
  potential_cents bigint check (potential_cents >= 0),
  import_id uuid,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  unique (organization_id, id),
  unique (organization_id, contact_id, unit, period, interest),
  foreign key (organization_id, contact_id) references funnel_contacts(organization_id,id),
  foreign key (organization_id, import_id) references funnel_imports(organization_id,id)
);
create table funnel_stage_events (
  event_no bigint generated always as identity,
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  opportunity_id uuid not null,
  actor_user_id uuid not null,
  at timestamptz not null,
  from_stage text,
  to_stage text not null,
  reason text,
  reversal_of uuid,
  unique (organization_id, id),
  foreign key (organization_id, opportunity_id) references funnel_opportunities(organization_id,id),
  foreign key (organization_id, actor_user_id) references users(organization_id,id),
  foreign key (organization_id, reversal_of) references funnel_stage_events(organization_id,id)
);
create index funnel_opportunities_filter_idx on funnel_opportunities(organization_id,created_at,source);
create index funnel_stage_events_history_idx on funnel_stage_events(organization_id,opportunity_id,at);

alter table funnel_contacts enable row level security;
alter table funnel_contacts force row level security;
create policy organization_isolation on funnel_contacts
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
alter table funnel_imports enable row level security;
alter table funnel_imports force row level security;
create policy organization_isolation on funnel_imports
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
alter table funnel_opportunities enable row level security;
alter table funnel_opportunities force row level security;
create policy organization_isolation on funnel_opportunities
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
alter table funnel_stage_events enable row level security;
alter table funnel_stage_events force row level security;
create policy organization_isolation on funnel_stage_events
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
grant select, insert, update, delete on funnel_contacts, funnel_opportunities to ozavo_app, ozavo_system;
-- Histórico e lotes são registros de auditoria imutáveis.
grant select, insert on funnel_imports, funnel_stage_events to ozavo_app, ozavo_system;
grant usage, select on sequence funnel_stage_events_event_no_seq to ozavo_app, ozavo_system;
