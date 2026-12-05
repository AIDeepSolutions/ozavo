-- RF-12/P2: contrato comum de integrações. Tudo é aditivo e isolado por organização.
-- Volta ensaiada (depois de reverter o código; nunca editar migration publicada):
-- drop table integration_reconciliation_reports; drop table integration_exceptions;
-- drop table inbound_events; drop table integration_events; drop table external_refs;

create table external_refs (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references organizations(id),
  entity text not null check (entity ~ '^[a-z][a-z0-9_.-]{0,79}$'), entity_id text not null,
  source text not null check (source ~ '^[a-z][a-z0-9_.:-]{0,79}$'), external_id text not null,
  created_at timestamptz not null default now(),
  unique (organization_id, source, external_id), unique (organization_id, entity, entity_id, source)
);
create index external_refs_entity_idx on external_refs (organization_id, entity, entity_id);

create table integration_events (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references organizations(id),
  event_id uuid not null default gen_random_uuid(), event_name text not null check (event_name ~ '^[a-z][a-z0-9_.-]{2,79}$'),
  version integer not null check (version > 0), source text not null, idempotency_key text not null,
  external_id text, payload jsonb not null default '{}', created_at timestamptz not null default now(),
  unique (organization_id, event_id), unique (organization_id, idempotency_key)
);
create index integration_events_created_idx on integration_events (organization_id, created_at desc);

create table inbound_events (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references organizations(id),
  source text not null, external_event_id text not null, idempotency_key text, event_name text not null,
  version integer not null check (version > 0), payload jsonb not null default '{}',
  status text not null default 'received' check (status in ('received', 'processed', 'failed')),
  receipt jsonb not null default '{}', received_at timestamptz not null default now(), processed_at timestamptz,
  unique (organization_id, source, external_event_id), unique (organization_id, idempotency_key)
);
create index inbound_events_status_idx on inbound_events (organization_id, status, received_at);

create table integration_exceptions (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references organizations(id),
  source text not null, event_name text not null, idempotency_key text not null, reason text not null,
  payload jsonb not null default '{}', attempts integer not null default 0 check (attempts >= 0),
  status text not null default 'open' check (status in ('open', 'queued', 'resolved', 'discarded')),
  last_error text, discarded_reason text, created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(), discarded_at timestamptz,
  unique (organization_id, idempotency_key)
);
create index integration_exceptions_open_idx on integration_exceptions (organization_id, created_at desc) where status <> 'discarded';

create table integration_reconciliation_reports (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references organizations(id),
  adapter text not null, status text not null check (status in ('completed', 'failed')),
  checked_count integer not null default 0, divergence_count integer not null default 0,
  divergences jsonb not null default '[]', started_at timestamptz not null, finished_at timestamptz,
  error text
);
create index integration_reconciliation_reports_idx on integration_reconciliation_reports (organization_id, started_at desc);

do $$ declare t text; begin
  foreach t in array array['external_refs','integration_events','inbound_events','integration_exceptions','integration_reconciliation_reports'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy organization_isolation on %I using (organization_id = nullif(current_setting(''app.organization_id'', true), '''')::uuid) with check (organization_id = nullif(current_setting(''app.organization_id'', true), '''')::uuid)', t);
    execute format('grant select, insert, update, delete on %I to ozavo_app, ozavo_system', t);
  end loop;
end $$;
