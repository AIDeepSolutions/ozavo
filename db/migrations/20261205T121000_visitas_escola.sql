-- Visitas e follow-up (RF-03), em modo teste: lembrete e confirmação ao responsável, presença e
-- matrícula informadas pela escola, recuperação de falta e pós-visita. Tudo o que seria mandado vira
-- item de uma fila SIMULADA (`school_visit_messages`): nada aqui enfileira tarefa, notifica, liga ou
-- envia (cerca `visits-send-nothing`).
-- Aditiva: o código anterior ignora estas tabelas e o escopo novo de chave.
-- Volta (migration nova, depois de reverter o código; nunca editar esta): ver o RELATORIO do t828.

-- Desligado por padrão: sem linha, ou com `enabled` falso, o módulo não faz nada.
create table visit_settings (
  organization_id uuid primary key references organizations(id),
  enabled boolean not null default false,
  -- Quantas horas antes da visita o lembrete entra na fila.
  reminder_hours integer not null default 24 check (reminder_hours between 1 and 168),
  updated_at timestamptz not null,
  updated_by uuid,
  foreign key (organization_id, updated_by) references users(organization_id, id) on delete set null (updated_by)
);

-- A visita marcada, como a escola a informa. Único lugar com dado pessoal do módulo (nome do
-- responsável adulto e telefone; nada do aluno). O apagamento do titular remove a linha, e o
-- histórico e a fila dela saem pela cascata.
create table school_visits (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  -- Ligada a uma oportunidade do funil, quando há: a etapa acompanha a visita e o contato não se duplica.
  opportunity_id uuid,
  guardian_name text not null check (length(trim(guardian_name)) between 1 and 200),
  phone_e164 text not null check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  starts_at timestamptz not null,
  -- O ID do compromisso na agenda (o que `agenda_marcar` devolveu), quando houver.
  appointment_ref text check (length(appointment_ref) between 1 and 200),
  status text not null default 'scheduled'
    check (status in ('scheduled','confirmed','attended','no_show','enrolled','declined','negotiating','human_task','closed','canceled')),
  -- Idempotency-Key do pedido que criou a visita.
  request_key text check (length(request_key) between 1 and 200),
  created_at timestamptz not null,
  updated_at timestamptz not null,
  unique (organization_id, id),
  unique (organization_id, request_key),
  foreign key (organization_id, opportunity_id) references funnel_opportunities(organization_id, id) on delete set null (opportunity_id)
);
create index school_visits_phone_idx on school_visits(organization_id, phone_e164);
create index school_visits_starts_idx on school_visits(organization_id, starts_at);

-- Histórico das mudanças de situação, sem texto livre. A chave de idempotência mora aqui: o mesmo
-- pedido repetido devolve o mesmo resultado e não muda nada.
create table school_visit_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  visit_id uuid not null,
  from_status text,
  to_status text not null,
  starts_at timestamptz,
  at timestamptz not null,
  actor_user_id uuid,
  reported_by_key_id uuid,
  request_key text check (length(request_key) between 1 and 200),
  unique (organization_id, id),
  unique (organization_id, request_key),
  foreign key (organization_id, visit_id) references school_visits(organization_id, id) on delete cascade,
  foreign key (organization_id, actor_user_id) references users(organization_id, id) on delete set null (actor_user_id),
  foreign key (organization_id, reported_by_key_id) references api_keys(organization_id, id) on delete set null (reported_by_key_id)
);
create index school_visit_events_visit_idx on school_visit_events(organization_id, visit_id, at);

-- A fila simulada: o que seria mandado ao responsável (ou a tarefa humana), quando e por quê. Nenhuma
-- rotina lê esta tabela. Item `pending` vira `simulated` quando a hora chega (seria enviado naquela
-- hora), `blocked` se o responsável pediu para não ser contatado, e `canceled` se a visita mudou antes.
create table school_visit_messages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  visit_id uuid not null,
  kind text not null check (kind in ('confirmation','reminder','no_show_invite','post_visit_objection','human_task')),
  reason text not null check (reason in ('scheduled','rescheduled','reminder_window','no_show','attended','negotiating','human_task')),
  due_at timestamptz not null,
  -- O horário da visita que o texto citaria, como era quando o item entrou (remarcar não o reescreve).
  visit_starts_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','simulated','blocked','canceled')),
  created_at timestamptz not null,
  settled_at timestamptz,
  unique (organization_id, id),
  check ((status = 'pending') = (settled_at is null)),
  foreign key (organization_id, visit_id) references school_visits(organization_id, id) on delete cascade
);
create unique index school_visit_messages_pending_idx on school_visit_messages(organization_id, visit_id, kind) where status = 'pending';
create index school_visit_messages_due_idx on school_visit_messages(organization_id, due_at) where status = 'pending';

alter table visit_settings enable row level security;
alter table visit_settings force row level security;
create policy organization_isolation on visit_settings
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
alter table school_visits enable row level security;
alter table school_visits force row level security;
create policy organization_isolation on school_visits
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
alter table school_visit_events enable row level security;
alter table school_visit_events force row level security;
create policy organization_isolation on school_visit_events
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
alter table school_visit_messages enable row level security;
alter table school_visit_messages force row level security;
create policy organization_isolation on school_visit_messages
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);

grant select, insert, update, delete on visit_settings, school_visits, school_visit_messages to ozavo_app, ozavo_system;
-- Histórico é auditoria: não se reescreve. A cascata do apagamento roda como dona da tabela.
grant select, insert on school_visit_events to ozavo_app, ozavo_system;

-- Escopo novo das chaves de API: a escola informa visita, presença e matrícula por sistema de fora.
alter table api_keys drop constraint api_keys_scopes_check;
alter table api_keys add constraint api_keys_scopes_check
  check (cardinality(scopes) >= 1 and scopes <@ array['calls:outbound', 'tenants:provision', 'hooks:inbound', 'visits:report']::text[]);
