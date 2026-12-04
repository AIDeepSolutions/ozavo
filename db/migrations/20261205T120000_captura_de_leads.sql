-- Captura digital de leads (RF-02), modo teste: formulário público por escola e entrada por API
-- (`/api/v1/hooks/lead`) criam o contato do funil (`funnel_contacts`, um por telefone na empresa) e a
-- oportunidade dele. A resposta rápida é só um item na fila SIMULADA (`lead_responses`): nada aqui
-- enfileira tarefa, notifica, liga ou envia (cerca `leads-send-nothing`).
-- Aditiva: o código anterior ignora estas tabelas e a função.
-- Volta (migration nova, depois de reverter o código; nunca editar esta):
--   drop function erase_funnel_contact(text); drop table lead_responses; drop table lead_captures;
--   drop table lead_capture_settings;

-- Desligado por padrão: sem linha, ou com `enabled` falso, o formulário não existe e a API recusa.
create table lead_capture_settings (
  organization_id uuid primary key references organizations(id),
  enabled boolean not null default false,
  -- Endereço público do formulário (`/forms/<slug>`). Não é segredo: vai no link da campanha.
  form_slug text unique check (form_slug ~ '^[A-Za-z0-9_-]{16,64}$'),
  school_name text not null default '' check (length(school_name) <= 200),
  units text[] not null default '{}',
  grades text[] not null default '{}',
  interests text[] not null default '{}',
  -- Versão e texto do aviso de privacidade que o adulto autoriza no formulário.
  notice_version text not null default '' check (length(notice_version) <= 40),
  notice_text text not null default '' check (length(notice_text) <= 4000),
  response_priority text not null default 'normal' check (response_priority in ('high', 'normal', 'low')),
  -- Janela diária da resposta, no fuso da política de saída. Fora dela, o item vence na próxima abertura.
  response_window_start time not null default '08:00',
  response_window_end time not null default '18:00',
  updated_at timestamptz not null,
  updated_by uuid,
  check (response_window_start < response_window_end),
  check (not enabled or (form_slug is not null and length(notice_version) > 0)),
  foreign key (organization_id, updated_by) references users(organization_id, id) on delete set null (updated_by)
);

-- Cada chegada (formulário ou API). `payload` guarda a entrada validada só enquanto ela não foi
-- processada (reprocessar precisa dela) e vira nulo no sucesso: o dado do adulto mora no contato.
create table lead_captures (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  channel text not null check (channel in ('form', 'api')),
  request_key text check (length(request_key) between 1 and 200),
  status text not null check (status in ('pending', 'processed', 'failed')),
  error text check (length(error) <= 80),
  attempts integer not null default 0,
  payload jsonb,
  phone_e164 text not null check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  source text not null check (length(source) between 1 and 200),
  campaign text,
  utm jsonb not null default '{}',
  contact_basis text not null check (length(trim(contact_basis)) > 0),
  consent_version text,
  outcome text check (outcome in ('new_contact', 'existing_contact', 'excluded')),
  contact_id uuid,
  opportunity_id uuid,
  received_at timestamptz not null,
  processed_at timestamptz,
  unique (organization_id, id),
  unique (organization_id, channel, request_key),
  check (status <> 'processed' or (payload is null and outcome is not null)),
  check (status = 'processed' or payload is not null),
  foreign key (organization_id, contact_id) references funnel_contacts(organization_id, id) on delete cascade,
  foreign key (organization_id, opportunity_id) references funnel_opportunities(organization_id, id) on delete cascade
);
create index lead_captures_recent_idx on lead_captures(organization_id, received_at);
create index lead_captures_phone_idx on lead_captures(organization_id, phone_e164);
create index lead_captures_failed_idx on lead_captures(organization_id) where status = 'failed';

-- A fila simulada da resposta rápida: um item aberto por contato, no máximo. Nada a consome.
create table lead_responses (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  contact_id uuid not null,
  capture_id uuid not null,
  channel text not null default 'simulated' check (channel = 'simulated'),
  priority text not null check (priority in ('high', 'normal', 'low')),
  due_at timestamptz not null,
  created_at timestamptz not null,
  closed_at timestamptz,
  closed_by uuid,
  unique (organization_id, id),
  foreign key (organization_id, contact_id) references funnel_contacts(organization_id, id) on delete cascade,
  foreign key (organization_id, capture_id) references lead_captures(organization_id, id) on delete cascade,
  foreign key (organization_id, closed_by) references users(organization_id, id) on delete set null (closed_by)
);
create unique index lead_responses_open_idx on lead_responses(organization_id, contact_id) where closed_at is null;

alter table lead_capture_settings enable row level security;
alter table lead_capture_settings force row level security;
create policy organization_isolation on lead_capture_settings
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
alter table lead_captures enable row level security;
alter table lead_captures force row level security;
create policy organization_isolation on lead_captures
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
alter table lead_responses enable row level security;
alter table lead_responses force row level security;
create policy organization_isolation on lead_responses
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);

grant select, insert, update, delete on lead_capture_settings, lead_captures, lead_responses to ozavo_app, ozavo_system;

-- Apagamento do titular no funil: o contato do telefone sai com as oportunidades, o histórico de
-- etapas delas e (pela cascata) as capturas e respostas. O histórico de etapas é só de acréscimo para
-- os papéis da aplicação; esta função é o único caminho que o remove, e só na organização da
-- transação (`app.organization_id`), conferida aqui porque o dono do schema pode não passar pelo RLS.
create function erase_funnel_contact(p_phone text) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  org uuid := nullif(current_setting('app.organization_id', true), '')::uuid;
  removed integer;
begin
  if org is null then
    raise exception 'erase_funnel_contact runs inside withOrg';
  end if;
  delete from funnel_stage_events e using funnel_opportunities o, funnel_contacts c
   where e.organization_id = org and o.organization_id = org and c.organization_id = org
     and e.opportunity_id = o.id and o.contact_id = c.id and c.phone_e164 = p_phone;
  delete from funnel_opportunities o using funnel_contacts c
   where o.organization_id = org and c.organization_id = org and o.contact_id = c.id and c.phone_e164 = p_phone;
  delete from funnel_contacts where organization_id = org and phone_e164 = p_phone;
  get diagnostics removed = row_count;
  return removed;
end;
$$;
revoke all on function erase_funnel_contact(text) from public;
grant execute on function erase_funnel_contact(text) to ozavo_app, ozavo_system;
