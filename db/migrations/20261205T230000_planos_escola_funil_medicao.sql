-- RF-10/RF-13: dimensões de campanha no funil e consumo mensal de texto/envios.
-- Só acrescenta. Volta ensaiada: drop index funnel_opportunities_campaign_idx;
-- alter table funnel_opportunities drop column campaign;
-- drop table platform_school_plan_prices;
-- drop table plan_message_usage_alerts;
-- drop table plan_message_usage;
alter table funnel_opportunities add column campaign text not null default '';
create index funnel_opportunities_campaign_idx on funnel_opportunities(organization_id, campaign, created_at);

create table plan_message_usage (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  period_start date not null,
  text_credits integer not null default 0 check (text_credits >= 0),
  sends integer not null default 0 check (sends >= 0),
  updated_at timestamptz not null,
  unique (organization_id, period_start)
);
alter table plan_message_usage enable row level security;
alter table plan_message_usage force row level security;
create policy organization_isolation on plan_message_usage
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
grant select, insert, update, delete on plan_message_usage to ozavo_app, ozavo_system;

create table plan_message_usage_alerts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  period_start date not null,
  metric text not null check (metric in ('text_credits', 'sends')),
  threshold integer not null check (threshold in (80, 100)),
  consumed integer not null check (consumed >= 0),
  included integer not null check (included > 0),
  at timestamptz not null,
  unique (organization_id, period_start, metric, threshold)
);
alter table plan_message_usage_alerts enable row level security;
alter table plan_message_usage_alerts force row level security;
create policy organization_isolation on plan_message_usage_alerts
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
grant select, insert on plan_message_usage_alerts to ozavo_app, ozavo_system;

create table platform_school_plan_prices (
  organization_id uuid not null references organizations(id),
  plan text not null check (plan in ('essencial', 'crescimento', 'performance')),
  monthly_price_cents integer check (monthly_price_cents >= 0),
  updated_by uuid not null references users(id),
  updated_at timestamptz not null,
  primary key (organization_id, plan),
  foreign key (organization_id, updated_by) references users(organization_id, id)
);
alter table platform_school_plan_prices enable row level security;
alter table platform_school_plan_prices force row level security;
create policy organization_isolation on platform_school_plan_prices
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
grant select, insert, update, delete on platform_school_plan_prices to ozavo_app, ozavo_system;
