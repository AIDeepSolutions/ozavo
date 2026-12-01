-- MT-15: papel de plataforma separado do papel na organização. Até aqui, ser dono ou administrador
-- da organização da plataforma bastava para abrir a área de plataforma (empresas, planos, limites,
-- Asaas, trilha). Agora a rota exige `users.platform_role`:
--   admin   : lê e escreve na área de plataforma;
--   support : só lê (as rotas GET, incluindo a trilha `/platform/audit`);
--   null    : não entra, mesmo sendo dono da organização da plataforma.
-- O papel só vale para quem é da organização da plataforma: a rota confere as duas coisas.
alter table users add column platform_role text check (platform_role in ('admin', 'support'));

-- Transição sem trancar ninguém para fora: quem hoje entra na área (dono ou administrador ativo da
-- organização da plataforma) continua entrando, como admin.
update users u
   set platform_role = 'admin'
  from organizations o
 where o.id = u.organization_id
   and o.platform
   and u.role in ('owner', 'admin')
   and u.disabled_at is null;

-- Como `organizations.platform`: o papel de aplicação não concede nem troca papel de plataforma,
-- nem com um erro de código numa rota de equipe. Só o papel de sistema (o `create-owner`, ou o
-- operador da instalação pelo banco). Tirar (pôr `null`) o painel pode: revogar não abre porta.
-- Gatilho, e não GRANT por coluna, para que uma coluna nova em `users` não precise lembrar de um GRANT.
--
-- O mesmo gatilho zera o papel quando a pessoa vira operador ou é desativada, venha a mudança de
-- onde vier (tela de equipe, outra rota, banco): rebaixar ou desativar corta a área de plataforma,
-- e reativar não a devolve. Conceder de novo é decisão do sistema. Fica no banco, e não na rota,
-- para que uma rota nova que mude `role` ou `disabled_at` não precise lembrar da regra.
create function users_platform_role_guard() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE'
     and (new.role = 'operator' and old.role is distinct from 'operator'
          or new.disabled_at is not null and old.disabled_at is null) then
    new.platform_role := null;
  end if;
  if current_user = 'ozavo_app' and new.platform_role is not null
     and (tg_op = 'INSERT' or new.platform_role is distinct from old.platform_role) then
    raise exception 'users.platform_role is set only by the system role'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end
$$;

create trigger users_platform_role_guard
  before insert or update of platform_role, role, disabled_at on users
  for each row execute function users_platform_role_guard();
