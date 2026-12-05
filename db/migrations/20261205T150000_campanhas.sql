-- Orquestração de campanhas (RF-06), modo teste: os 6 playbooks do PDF sobre o contato do funil
-- (`funnel_contacts`), com rascunho, prévia, aprovação, agendamento na janela, limite de frequência
-- por contato e período, deduplicação entre campanhas, pausa global e opt-out persistente.
-- A execução é SIMULADA: cada contato vira um item com toques simulados (entrega, resposta, erro).
-- Nada aqui enfileira tarefa, notifica, liga ou envia (cerca `campaigns-send-nothing`).
-- Aditiva: o código anterior ignora estas tabelas.
-- Volta (migration nova, depois de reverter o código; nunca editar esta):
--   drop table campaign_touches; drop table campaign_items; drop table campaigns; drop table campaign_settings;

-- Desligado por padrão: sem linha, ou com `enabled` falso, nenhuma campanha anda.
create table campaign_settings (
  organization_id uuid primary key references organizations(id),
  enabled boolean not null default false,
  -- Pausa global da empresa: nenhum item é disparado enquanto valer (o agendado espera).
  paused boolean not null default false,
  paused_at timestamptz,
  paused_by uuid,
  -- Limite de frequência por contato, somando todas as campanhas: até N toques em P dias.
  max_touches_per_period integer not null default 2 check (max_touches_per_period between 1 and 20),
  period_days integer not null default 7 check (period_days between 1 and 60),
  -- Cadência: tentativas por contato numa campanha e intervalo entre elas.
  max_attempts integer not null default 3 check (max_attempts between 1 and 10),
  retry_after_days integer not null default 2 check (retry_after_days between 1 and 30),
  -- Horário permitido, no fuso da política de saída.
  window_start time not null default '09:00',
  window_end time not null default '18:00',
  updated_at timestamptz not null,
  updated_by uuid,
  check (window_start < window_end),
  foreign key (organization_id, updated_by) references users(organization_id, id) on delete set null (updated_by),
  foreign key (organization_id, paused_by) references users(organization_id, id) on delete set null (paused_by)
);

create table campaigns (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  name text not null check (length(trim(name)) between 1 and 120),
  playbook text not null check (playbook in ('historical_lead', 'missed_visit', 'post_visit', 'referral_event', 'grade_vacancy', 're_enrollment')),
  channel text not null check (channel in ('text', 'call')),
  -- Parâmetros do playbook (série, condições, link, prazo, lista de pendentes), validados no core.
  -- Nunca dado de criança nem situação socioeconômica: o esquema do core é estrito.
  params jsonb not null default '{}',
  status text not null check (status in ('draft', 'previewed', 'approved', 'scheduled', 'running', 'finished', 'cancelled')),
  created_by uuid,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  previewed_at timestamptz,
  approved_by uuid,
  approved_at timestamptz,
  scheduled_for timestamptz,
  finished_at timestamptz,
  unique (organization_id, id),
  -- Aprovação obrigatória antes de agendar. `approved_by` pode virar nulo se a pessoa sair; a data fica.
  check (status in ('draft', 'previewed', 'cancelled') or approved_at is not null),
  foreign key (organization_id, created_by) references users(organization_id, id) on delete set null (created_by),
  foreign key (organization_id, approved_by) references users(organization_id, id) on delete set null (approved_by)
);
create index campaigns_status_idx on campaigns(organization_id, status);

-- Um item por contato na campanha. Na prévia: `preview` (seria contatado, com o motivo) ou `skipped`
-- (não seria, com o motivo da exclusão). No agendamento, `queued`; disparado (simulado), `sent`; fim:
-- `stopped` (saída do playbook) ou `cancelled` (opt-out, não ligar, pausa da campanha).
create table campaign_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  campaign_id uuid not null,
  contact_id uuid not null,
  status text not null check (status in ('preview', 'skipped', 'queued', 'sent', 'stopped', 'cancelled')),
  reason text not null check (length(reason) between 1 and 80),
  skip_reason text check (skip_reason in ('opt_out', 'do_not_call', 'other_campaign', 'no_voluntary_interest')),
  stop_reason text check (length(stop_reason) between 1 and 40),
  attempts integer not null default 0 check (attempts >= 0),
  due_at timestamptz,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  unique (organization_id, id),
  unique (organization_id, campaign_id, contact_id),
  check (status <> 'skipped' or skip_reason is not null),
  check (status not in ('queued') or due_at is not null),
  foreign key (organization_id, campaign_id) references campaigns(organization_id, id) on delete cascade,
  foreign key (organization_id, contact_id) references funnel_contacts(organization_id, id) on delete cascade
);
-- Deduplicação entre campanhas: um contato tem no máximo um item em andamento na empresa.
create unique index campaign_items_open_idx on campaign_items(organization_id, contact_id) where status in ('queued', 'sent');
create index campaign_items_due_idx on campaign_items(organization_id, due_at) where status = 'queued';

-- Cada disparo SIMULADO e o retorno simulado dele. É o que o limite de frequência conta.
create table campaign_touches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  item_id uuid not null,
  contact_id uuid not null,
  channel text not null check (channel in ('text', 'call')),
  simulated boolean not null default true check (simulated),
  at timestamptz not null,
  result text check (result in ('delivered', 'error', 'no_reply', 'replied', 'opt_out')),
  outcome text check (length(outcome) between 1 and 40),
  result_at timestamptz,
  unique (organization_id, id),
  foreign key (organization_id, item_id) references campaign_items(organization_id, id) on delete cascade,
  foreign key (organization_id, contact_id) references funnel_contacts(organization_id, id) on delete cascade
);
create index campaign_touches_contact_idx on campaign_touches(organization_id, contact_id, at);

alter table campaign_settings enable row level security;
alter table campaign_settings force row level security;
create policy organization_isolation on campaign_settings
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
alter table campaigns enable row level security;
alter table campaigns force row level security;
create policy organization_isolation on campaigns
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
alter table campaign_items enable row level security;
alter table campaign_items force row level security;
create policy organization_isolation on campaign_items
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
alter table campaign_touches enable row level security;
alter table campaign_touches force row level security;
create policy organization_isolation on campaign_touches
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);

grant select, insert, update, delete on campaign_settings, campaigns, campaign_items, campaign_touches to ozavo_app, ozavo_system;
