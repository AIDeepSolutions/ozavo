-- Fila de atendimento humano para conversas de texto (RF-04). Quando o agente de texto não deve
-- ou não consegue seguir, a conversa entra na fila com o motivo e um resumo; enquanto ela está
-- aberta (esperando ou em atendimento), nada automático sai para aquele telefone.
-- Aditiva: o código anterior ignora esta tabela.
-- Volta (migration nova, depois de reverter o código; nunca editar esta): ver entregas/t948/volta.sql.
create table human_handoffs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations (id),
  phone_e164 text not null,
  channel text not null default 'whatsapp' check (channel in ('whatsapp')),
  status text not null default 'waiting' check (status in ('waiting', 'attending', 'closed')),
  -- Quem pediu: o agente de texto, quem escreveu ou alguém da equipe pelo painel.
  requested_by text not null check (requested_by in ('agent', 'contact', 'staff')),
  reason text not null check (char_length(reason) between 1 and 300),
  summary text not null check (char_length(summary) between 1 and 1000),
  assigned_user_id uuid references users (id),
  created_at timestamptz not null,
  assumed_at timestamptz,
  closed_at timestamptz,
  closed_by uuid references users (id),
  closing_note text check (closing_note is null or char_length(closing_note) <= 500),
  updated_at timestamptz not null,
  unique (organization_id, id),
  -- Esperando não tem responsável; em atendimento tem; devolvida pode ter ou não (dispensada sem ninguém assumir).
  check ((status = 'waiting' and assigned_user_id is null) or (status = 'attending' and assigned_user_id is not null) or status = 'closed'),
  check ((status = 'closed') = (closed_at is not null))
);
-- No máximo uma conversa aberta por telefone: pedir de novo reaproveita a que já existe.
create unique index human_handoffs_open_phone_idx on human_handoffs (organization_id, phone_e164) where status <> 'closed';
create index human_handoffs_org_status_idx on human_handoffs (organization_id, status, created_at);
alter table human_handoffs enable row level security;
alter table human_handoffs force row level security;
create policy organization_isolation on human_handoffs
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
grant select, insert, update, delete on human_handoffs to ozavo_app, ozavo_system;
