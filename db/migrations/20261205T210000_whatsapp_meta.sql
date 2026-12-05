-- WhatsApp oficial da Meta: uma conta por organização. Os três segredos são cifrados pela
-- aplicação antes de chegar aqui; esta tabela nunca devolve segredo ao painel.
create table whatsapp_meta_accounts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations (id),
  business_account_id text not null check (char_length(business_account_id) between 1 and 200),
  phone_number_id text not null check (char_length(phone_number_id) between 1 and 200),
  display_label text,
  access_token_enc text not null,
  verify_token_enc text not null,
  app_secret_enc text not null,
  enabled boolean not null default false,
  message_cost_microcents bigint not null default 0 check (message_cost_microcents >= 0),
  cost_ceiling_microcents bigint not null default 0 check (cost_ceiling_microcents >= 0),
  reply_template_name text check (reply_template_name is null or char_length(reply_template_name) between 1 and 200),
  reply_template_language text check (reply_template_language is null or char_length(reply_template_language) between 2 and 40),
  created_at timestamptz not null,
  updated_at timestamptz not null,
  unique (organization_id, id),
  unique (organization_id),
  unique (phone_number_id)
);
create index whatsapp_meta_accounts_org_idx on whatsapp_meta_accounts (organization_id);
alter table whatsapp_meta_accounts enable row level security;
alter table whatsapp_meta_accounts force row level security;
create policy organization_isolation on whatsapp_meta_accounts
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
grant select, insert, update, delete on whatsapp_meta_accounts to ozavo_app, ozavo_system;

-- A janela de 24 horas é medida a partir da última mensagem recebida de cada contato.
create table whatsapp_meta_conversations (
  organization_id uuid not null references organizations (id),
  phone_e164 text not null,
  last_inbound_at timestamptz not null,
  primary key (organization_id, phone_e164)
);
alter table whatsapp_meta_conversations enable row level security;
alter table whatsapp_meta_conversations force row level security;
create policy organization_isolation on whatsapp_meta_conversations
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
grant select, insert, update, delete on whatsapp_meta_conversations to ozavo_app, ozavo_system;

create table whatsapp_meta_messages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations (id),
  message_id text not null,
  phone_e164 text not null,
  direction text not null check (direction in ('inbound', 'outbound')),
  body text not null,
  status text not null check (status in ('received', 'sent', 'delivered', 'read', 'failed')),
  at timestamptz not null,
  unique (organization_id, id),
  unique (message_id)
);
create index whatsapp_meta_messages_org_at_idx on whatsapp_meta_messages (organization_id, at desc);
alter table whatsapp_meta_messages enable row level security;
alter table whatsapp_meta_messages force row level security;
create policy organization_isolation on whatsapp_meta_messages
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
grant select, insert, update, delete on whatsapp_meta_messages to ozavo_app, ozavo_system;

-- Mensagens não têm chamada de origem, mas entram no mesmo extrato de provedor. O vínculo com
-- calls fica anulável apenas para componentes de canal assíncrono.
alter table usage_ledger alter column call_id drop not null;
alter table usage_ledger drop constraint if exists usage_ledger_component_check;
alter table usage_ledger add constraint usage_ledger_component_check check (component in ('stt', 'llm', 'tts', 'realtime', 'post_call', 'whatsapp_meta'));
