-- Perfis da escola (RF-11) e limites dos planos Essencial, Crescimento e Performance (RF-13).
-- Só acrescenta: nenhum papel, plano ou linha existente muda. As colunas novas nascem nulas, e
-- nulo quer dizer "sem este limite": quem já tem plano continua exatamente como estava.

alter table users drop constraint users_role_check;
alter table users add constraint users_role_check
  check (role in ('owner', 'admin', 'operator', 'manager', 'attendant', 'finance', 'auditor'));

alter table invites drop constraint invites_role_check;
alter table invites add constraint invites_role_check
  check (role in ('owner', 'admin', 'operator', 'manager', 'attendant', 'finance', 'auditor'));

alter table plan_subscriptions drop constraint plan_subscriptions_plan_check;
alter table plan_subscriptions add constraint plan_subscriptions_plan_check
  check (plan in ('starter', 'pro', 'growth', 'scale', 'custom', 'essencial', 'crescimento', 'performance'));

alter table plan_subscriptions
  add column included_text_credits integer check (included_text_credits >= 0),
  add column included_sends integer check (included_sends >= 0),
  add column max_users integer check (max_users >= 1);

-- Papel de plataforma (MT-15): antes só o rebaixamento a operador o zerava. Um perfil novo nunca o
-- carrega, e sair de dono ou administrador para qualquer outro papel corta a área de plataforma.
create or replace function users_platform_role_guard() returns trigger
language plpgsql as $$
begin
  if new.role in ('manager', 'attendant', 'finance', 'auditor') then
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
