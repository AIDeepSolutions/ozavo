-- Perfil comercial (pedido do parceiro de 04/12): quem só vende usa o simulador de venda e nada
-- mais. Só acrescenta um papel aceito: nenhum usuário, convite ou plano existente muda.

alter table users drop constraint users_role_check;
alter table users add constraint users_role_check
  check (role in ('owner', 'admin', 'operator', 'manager', 'attendant', 'finance', 'auditor', 'commercial'));

alter table invites drop constraint invites_role_check;
alter table invites add constraint invites_role_check
  check (role in ('owner', 'admin', 'operator', 'manager', 'attendant', 'finance', 'auditor', 'commercial'));

-- O comercial também nunca carrega papel de plataforma: ele não vê nosso custo nem a margem.
create or replace function users_platform_role_guard() returns trigger
language plpgsql as $$
begin
  if new.role in ('manager', 'attendant', 'finance', 'auditor', 'commercial') then
    new.platform_role := null;
  end if;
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
