-- Valores mensais efetivos, informados pela plataforma; nulo significa não informado.
create table platform_fixed_costs (
  organization_id uuid not null references organizations(id),
  month date not null check (extract(day from month) = 1),
  vps_cents integer check (vps_cents >= 0),
  asaas_cents integer check (asaas_cents >= 0),
  updated_at timestamptz not null,
  primary key (organization_id, month)
);

alter table platform_fixed_costs enable row level security;
alter table platform_fixed_costs force row level security;
create policy organization_isolation on platform_fixed_costs
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
grant select, insert, update, delete on platform_fixed_costs to ozavo_app, ozavo_system;
