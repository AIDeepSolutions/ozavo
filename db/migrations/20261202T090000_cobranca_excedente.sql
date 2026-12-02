-- Registro de cobranças de excedente da franquia por organização e ciclo fechado (MT-09).
-- Chave única em (organization_id, period_start, period_end) garante idempotência mesmo sob
-- concorrência; RLS isola as cobranças estritamente por organização.
create table overage_charges (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  period_start date not null,
  period_end date not null,
  included_minutes integer not null check (included_minutes >= 0),
  consumed_seconds integer not null check (consumed_seconds >= 0),
  overage_seconds integer not null check (overage_seconds > 0),
  overage_minutes integer not null check (overage_minutes > 0),
  price_cents_per_minute integer not null check (price_cents_per_minute > 0),
  amount_cents integer not null check (amount_cents > 0),
  provider text not null check (provider in ('asaas_fake', 'asaas')),
  provider_charge_id text not null,
  idempotency_key text not null,
  status text not null check (status in ('pending', 'paid', 'overdue', 'cancelled')),
  due_date date not null,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  check (period_end > period_start),
  unique (organization_id, period_start, period_end),
  unique (organization_id, idempotency_key)
);

alter table overage_charges enable row level security;
alter table overage_charges force row level security;
create policy organization_isolation on overage_charges
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
grant select, insert, update, delete on overage_charges to ozavo_app, ozavo_system;
