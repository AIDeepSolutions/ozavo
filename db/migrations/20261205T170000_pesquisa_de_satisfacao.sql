-- Retenção durante o ano (RF-07), modo teste: pesquisa de satisfação configurável por empresa para
-- responsáveis elegíveis (famílias matriculadas do funil), feedback explícito ligado ao contato e
-- tarefa humana quando o responsável diz que pretende sair ou está insatisfeito.
-- Nada aqui envia, liga, notifica nem calcula risco: o convite é um item de fila SIMULADA e a
-- resposta é registrada à mão (cerca `retention-send-nothing`). Sem pontuação preditiva, sem dado
-- de criança, sem situação socioeconômica: o sinal vem só do que o responsável respondeu.
-- Aditiva: o código anterior ignora estas tabelas.
-- Volta (migration nova, depois de reverter o código; nunca editar esta): ver entregas/t831/voltas/.

-- Desligado por padrão: sem linha, ou com `enabled` falso, nenhuma pesquisa anda.
create table survey_settings (
  organization_id uuid primary key references organizations(id),
  enabled boolean not null default false,
  -- Nota (escala 1 a 5) na pergunta de satisfação até a qual a resposta vira insatisfação.
  dissatisfaction_max integer not null default 2 check (dissatisfaction_max between 1 and 4),
  updated_at timestamptz not null,
  updated_by uuid,
  foreign key (organization_id, updated_by) references users(organization_id, id) on delete set null (updated_by)
);

-- A pesquisa: perguntas simples (escala 1-5, sim/não, texto livre) validadas no core.
create table surveys (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  name text not null check (length(trim(name)) between 1 and 120),
  questions jsonb not null,
  status text not null check (status in ('draft', 'active', 'closed')),
  created_by uuid,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  launched_at timestamptz,
  unique (organization_id, id),
  foreign key (organization_id, created_by) references users(organization_id, id) on delete set null (created_by)
);

-- Um convite por responsável na pesquisa: `queued` (na fila simulada), `answered`, `skipped` (com o
-- motivo da exclusão) ou `cancelled`.
create table survey_invites (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  survey_id uuid not null,
  contact_id uuid not null,
  status text not null check (status in ('queued', 'answered', 'skipped', 'cancelled')),
  skip_reason text check (skip_reason in ('opt_out', 'do_not_call', 'paused', 'frequency_limit', 'other_campaign', 'open_invite')),
  created_at timestamptz not null,
  updated_at timestamptz not null,
  unique (organization_id, id),
  unique (organization_id, survey_id, contact_id),
  check (status <> 'skipped' or skip_reason is not null),
  foreign key (organization_id, survey_id) references surveys(organization_id, id) on delete cascade,
  foreign key (organization_id, contact_id) references funnel_contacts(organization_id, id) on delete cascade
);
-- Um convite na fila por responsável na empresa (não pergunta duas coisas ao mesmo tempo).
create unique index survey_invites_open_idx on survey_invites(organization_id, contact_id) where status = 'queued';

-- Feedback explícito ligado ao contato: vindo de uma pesquisa respondida ou registrado à mão.
-- `signal` só existe quando o responsável disse (intenção de saída) ou deu nota baixa (insatisfação).
create table contact_feedback (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  contact_id uuid not null,
  survey_id uuid,
  invite_id uuid,
  source text not null check (source in ('survey', 'manual')),
  answers jsonb not null default '[]',
  comment text check (length(comment) <= 2000),
  signal text check (signal in ('leaving_intent', 'dissatisfaction')),
  recorded_by uuid,
  created_at timestamptz not null,
  unique (organization_id, id),
  check ((source = 'survey') = (invite_id is not null)),
  foreign key (organization_id, contact_id) references funnel_contacts(organization_id, id) on delete cascade,
  foreign key (organization_id, survey_id) references surveys(organization_id, id) on delete cascade,
  foreign key (organization_id, invite_id) references survey_invites(organization_id, id) on delete cascade,
  foreign key (organization_id, recorded_by) references users(organization_id, id) on delete set null (recorded_by)
);
create index contact_feedback_contact_idx on contact_feedback(organization_id, contact_id, created_at);

-- Tarefa humana: o sinal vira um item para a escola agir, com motivo, nota e o comentário do responsável. Nada é enviado.
create table retention_tasks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  contact_id uuid not null,
  feedback_id uuid not null,
  kind text not null check (kind in ('leaving_intent', 'dissatisfaction')),
  reason text not null check (reason in ('stated_leaving', 'low_rating', 'manual')),
  -- Só fatos: a frase que a escola lê é montada na tela, no idioma dela. `summary` é o que o responsável escreveu.
  rating smallint check (rating between 1 and 5),
  question_id text,
  summary text check (summary is null or length(summary) between 1 and 500),
  status text not null check (status in ('open', 'done')),
  created_at timestamptz not null,
  closed_at timestamptz,
  closed_by uuid,
  unique (organization_id, id),
  unique (organization_id, feedback_id),
  check ((status = 'done') = (closed_at is not null)),
  foreign key (organization_id, contact_id) references funnel_contacts(organization_id, id) on delete cascade,
  foreign key (organization_id, feedback_id) references contact_feedback(organization_id, id) on delete cascade,
  foreign key (organization_id, closed_by) references users(organization_id, id) on delete set null (closed_by)
);
create index retention_tasks_open_idx on retention_tasks(organization_id, created_at) where status = 'open';

alter table survey_settings enable row level security;
alter table survey_settings force row level security;
create policy organization_isolation on survey_settings
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
alter table surveys enable row level security;
alter table surveys force row level security;
create policy organization_isolation on surveys
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
alter table survey_invites enable row level security;
alter table survey_invites force row level security;
create policy organization_isolation on survey_invites
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
alter table contact_feedback enable row level security;
alter table contact_feedback force row level security;
create policy organization_isolation on contact_feedback
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
alter table retention_tasks enable row level security;
alter table retention_tasks force row level security;
create policy organization_isolation on retention_tasks
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);

grant select, insert, update, delete on survey_settings, surveys, survey_invites, contact_feedback, retention_tasks to ozavo_app, ozavo_system;
