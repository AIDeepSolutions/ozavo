-- t954 (G2): a plataforma cadastra usuários da empresa e entra nela em modo suporte, com auditoria.
-- Só aditiva: três colunas em `sessions`, uma em `users`, uma em `invites`. A volta fica em
-- entregas/t954/rollback.sql (a doutrina não tem migration de volta; ela foi ensaiada).

-- O usuário "de suporte" de cada empresa: existe só para a sessão de suporte ter um dono dentro da
-- organização (as chaves estrangeiras compostas de eventos, convites e rotinas exigem um usuário
-- dela). Nasce desativado e com senha que nunca confere: ninguém entra por ele no login. Quem agiu
-- de verdade fica na sessão (`support_actor_user_id`) e em cada evento.
alter table users add column support_standin boolean not null default false;
create unique index users_one_support_standin_idx on users (organization_id) where support_standin;
alter table users add constraint users_support_standin_disabled check (not support_standin or disabled_at is not null);

-- A sessão de suporte: a organização e o usuário da linha são os da EMPRESA (o stand-in); o ator é
-- o usuário da plataforma. Apagar o ator derruba a sessão.
alter table sessions add column support_platform_org_id uuid references organizations (id);
alter table sessions add column support_actor_user_id uuid;
alter table sessions add column support_reason text;
alter table sessions add constraint sessions_support_actor_fk
  foreign key (support_platform_org_id, support_actor_user_id) references users (organization_id, id) on delete cascade;
alter table sessions add constraint sessions_support_complete
  check ((support_actor_user_id is null and support_platform_org_id is null and support_reason is null)
      or (support_actor_user_id is not null and support_platform_org_id is not null and length(btrim(support_reason)) >= 10));
create index sessions_support_actor_idx on sessions (support_actor_user_id) where support_actor_user_id is not null;

-- O convite que a plataforma emite para qualquer papel da empresa. Não tem criador na empresa; vale
-- enquanto não vencer nem for revogado, e quem o emitiu fica no evento da plataforma.
alter table invites add column platform_issued boolean not null default false;
alter table invites add constraint invites_platform_issued_no_creator check (not platform_issued or created_by is null);
