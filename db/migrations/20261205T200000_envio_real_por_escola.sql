-- Chave explícita por organização para sair do modo de teste.
-- Desligada por padrão: nenhuma integração de envio ou ligação pode operar sem o portão.
-- Double opt-in da captura de leads (t829 M1): a captura espera a confirmação do próprio contato
-- (token de uso único, guardado só como hash) antes de virar contato ativo.
-- Volta: alter table lead_captures drop column confirmation_token_hash, drop column confirmed_at, drop column confirmed_via;
--        delete from lead_captures where status = 'awaiting_confirmation';
--        alter table lead_captures drop constraint lead_captures_status_check;
--        alter table lead_captures add constraint lead_captures_status_check check (status in ('pending', 'processed', 'failed'));
--        drop table real_send_settings;
create table real_send_settings (
  organization_id uuid primary key references organizations(id),
  enabled boolean not null default false,
  updated_at timestamptz not null,
  updated_by uuid,
  foreign key (organization_id, updated_by) references users(organization_id, id) on delete set null (updated_by)
);
alter table real_send_settings enable row level security;
alter table real_send_settings force row level security;
create policy organization_isolation on real_send_settings
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
grant select, insert, update, delete on real_send_settings to ozavo_app, ozavo_system;

alter table lead_captures drop constraint lead_captures_status_check;
alter table lead_captures add constraint lead_captures_status_check check (status in ('pending', 'awaiting_confirmation', 'processed', 'failed'));
alter table lead_captures
  add column confirmation_token_hash text,
  add column confirmed_at timestamptz,
  add column confirmed_via text check (confirmed_via in ('contact', 'integrator'));
create unique index lead_captures_confirmation_token_idx on lead_captures(confirmation_token_hash) where confirmation_token_hash is not null;
