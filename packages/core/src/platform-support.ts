import { randomBytes } from "node:crypto";
import { recordOrgEvent } from "./events";
import { hashToken } from "./password";
import { assertPlatform } from "./platform-tenants";
import { returnFollowUpsToTeam } from "./follow-ups";
import { hasFreeSeat } from "./plans";
import { TEAM_ROLES, type TeamRole } from "./invites";
import { roleAllows } from "./profiles";
import type { Db, OrgEventKind, OrgQuery } from "./types";
import { withSystem } from "./with-org";

/**
 * A plataforma cuida da equipe de uma empresa cliente e entra nela em modo suporte (t954).
 *
 * Duas regras valem para tudo aqui:
 *  - quem pede é conferido de novo, na mesma transação, como membro da organização da plataforma
 *    (`assertPlatform`) e, para escrever, com papel de plataforma `admin`;
 *  - nunca sai senha, resumo de senha nem resumo de token. O link de convite aparece uma vez, na
 *    resposta de quem o criou.
 *
 * A trilha é dos dois lados, como nas outras ações da plataforma: na empresa o autor vai no corpo
 * (`byUserId`, `byOrganizationId`), porque a chave estrangeira não aceita usuário de outra
 * organização; na plataforma o autor fica em `actor_user_id`.
 */

/** Quanto tempo vale uma sessão de suporte. Sem renovação: acabou, entra de novo com novo motivo. */
export const SUPPORT_SESSION_MINUTES = 60;
export const SUPPORT_REASON_MIN_LENGTH = 10;
export const SUPPORT_REASON_MAX_LENGTH = 500;
const INVITE_DAYS = 7;

export class PlatformAdminOnlyError extends Error {
  readonly code = "platform_admin_only";
  constructor() {
    super("Only a platform admin can change a company's team or enter it in support mode.");
  }
}

async function assertPlatformAdmin(q: OrgQuery, platformId: string, actorUserId: string): Promise<void> {
  await assertPlatform(q, platformId);
  const admin = await q.one(
    "select 1 as hit from users where organization_id = $1 and id = $2 and platform_role = 'admin' and disabled_at is null and not support_standin",
    [platformId, actorUserId],
  );
  if (!admin) throw new PlatformAdminOnlyError();
}

async function assertTenant(q: OrgQuery, tenantId: string): Promise<{ name: string } | null> {
  return q.one<{ name: string }>("select name from organizations where id = $1 and not platform", [tenantId]);
}

async function logBoth(q: OrgQuery, platformId: string, actorUserId: string, tenantId: string, kind: OrgEventKind, payload: object, now: Date): Promise<void> {
  await recordOrgEvent({ ...q, organizationId: tenantId }, kind, { ...payload, byOrganizationId: platformId, byUserId: actorUserId }, now);
  await recordOrgEvent({ ...q, organizationId: platformId }, kind, { ...payload, tenantId }, now, actorUserId);
}

export interface TenantUser {
  id: string;
  name: string;
  email: string;
  role: TeamRole;
  active: boolean;
  createdAt: Date;
}

export interface TenantInvite {
  id: string;
  name: string;
  email: string;
  role: TeamRole;
  expiresAt: Date;
  expired: boolean;
}

export interface TenantTeam {
  users: TenantUser[];
  /** Convites em aberto (não aceitos, não revogados), vencidos inclusive: a tela oferece renovar. */
  invites: TenantInvite[];
}

/** A equipe da empresa. As colunas são nomeadas uma a uma: senha e token nunca saem. */
export function listTenantTeam(db: Db, platformId: string, tenantId: string, now: Date): Promise<TenantTeam | null> {
  return withSystem(db, async (q) => {
    await assertPlatform(q, platformId);
    if (!(await assertTenant(q, tenantId))) return null;
    const users = await q.many<TenantUser & { [key: string]: unknown }>(
      `select id, name, email::text as email, role, disabled_at is null as active, created_at as "createdAt"
         from users where organization_id = $1 and not support_standin order by disabled_at is not null, created_at`,
      [tenantId],
    );
    const invites = await q.many<Omit<TenantInvite, "expired"> & { [key: string]: unknown }>(
      `select id, name, email::text as email, role, expires_at as "expiresAt"
         from invites where organization_id = $1 and accepted_at is null and revoked_at is null order by created_at desc`,
      [tenantId],
    );
    return { users, invites: invites.map((invite) => ({ ...invite, expired: invite.expiresAt.getTime() <= now.getTime() })) };
  });
}

export type TenantUserResult<T> = { ok: true; value: T } | { ok: false; reason: "not_found" | "email_taken" | "user_limit" | "last_owner" | "invalid_role" | "standin" };

function newInviteToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Revoga o convite pendente do e-mail e emite outro; devolve o token (só aqui). */
async function issuePlatformInvite(q: OrgQuery, tenantId: string, person: { name: string; email: string; role: TeamRole }, now: Date): Promise<{ id: string; token: string; expiresAt: Date }> {
  await q.exec("update invites set revoked_at = $3 where organization_id = $1 and email = $2 and accepted_at is null and revoked_at is null", [tenantId, person.email, now]);
  const token = newInviteToken();
  const expiresAt = new Date(now.getTime() + INVITE_DAYS * 86_400_000);
  const row = await q.one<{ id: string }>(
    `insert into invites (organization_id, email, name, role, token_hash, expires_at, platform_issued, created_at)
     values ($1, $2, $3, $4, $5, $6, true, $7) returning id`,
    [tenantId, person.email, person.name, person.role, hashToken(token), expiresAt, now],
  );
  if (!row) throw new Error("invite insert returned nothing");
  return { id: row.id, token, expiresAt };
}

/** Convida uma pessoa para a empresa, com qualquer papel. Nenhum e-mail sai: o link volta na resposta. */
export function inviteTenantUser(
  db: Db,
  platformId: string,
  actorUserId: string,
  tenantId: string,
  person: { name: string; email: string; role: string },
  now: Date,
): Promise<TenantUserResult<{ id: string; token: string; expiresAt: Date }>> {
  return withSystem(db, async (q) => {
    await assertPlatformAdmin(q, platformId, actorUserId);
    if (!(await assertTenant(q, tenantId))) return { ok: false, reason: "not_found" };
    if (!(TEAM_ROLES as readonly string[]).includes(person.role)) return { ok: false, reason: "invalid_role" };
    if (await q.one("select 1 as hit from users where email = $1", [person.email])) return { ok: false, reason: "email_taken" };
    if (!(await hasFreeSeat({ ...q, organizationId: tenantId }, now, person.email))) return { ok: false, reason: "user_limit" };
    const role = person.role as TeamRole;
    const invite = await issuePlatformInvite(q, tenantId, { ...person, role }, now);
    await logBoth(q, platformId, actorUserId, tenantId, "tenant_user_invited", { email: person.email, role, expiresAt: invite.expiresAt.toISOString() }, now);
    return { ok: true, value: invite };
  });
}

/** Convite novo para o mesmo e-mail, nome e papel; o anterior deixa de valer. */
export function renewTenantInvite(db: Db, platformId: string, actorUserId: string, tenantId: string, inviteId: string, now: Date): Promise<TenantUserResult<{ id: string; token: string; expiresAt: Date; email: string }>> {
  return withSystem(db, async (q) => {
    await assertPlatformAdmin(q, platformId, actorUserId);
    const last = await q.one<{ name: string; email: string; role: TeamRole }>(
      "select name, email::text as email, role from invites where organization_id = $1 and id = $2 and accepted_at is null and revoked_at is null for update",
      [tenantId, inviteId],
    );
    if (!last || !(await assertTenant(q, tenantId))) return { ok: false, reason: "not_found" };
    const invite = await issuePlatformInvite(q, tenantId, last, now);
    await logBoth(q, platformId, actorUserId, tenantId, "tenant_user_invite_renewed", { email: last.email, role: last.role, expiresAt: invite.expiresAt.toISOString() }, now);
    return { ok: true, value: { ...invite, email: last.email } };
  });
}

/**
 * Muda o papel e/ou desativa ou reativa uma pessoa da empresa. Sempre sobra um dono ativo; desativar
 * derruba as sessões dela e devolve as pendências à equipe, como a tela da própria empresa.
 */
export function updateTenantUser(
  db: Db,
  platformId: string,
  actorUserId: string,
  tenantId: string,
  userId: string,
  change: { role?: string; disabled?: boolean },
  now: Date,
): Promise<TenantUserResult<TenantUser>> {
  return withSystem(db, async (q) => {
    await assertPlatformAdmin(q, platformId, actorUserId);
    if (!(await assertTenant(q, tenantId))) return { ok: false, reason: "not_found" };
    if (change.role !== undefined && !(TEAM_ROLES as readonly string[]).includes(change.role)) return { ok: false, reason: "invalid_role" };
    // Os donos ativos são travados junto, sempre na mesma ordem (a regra do último dono precisa deles).
    const locked = await q.many<{ id: string; role: TeamRole; disabled: boolean; standin: boolean }>(
      `select id, role, disabled_at is not null as disabled, support_standin as standin from users
        where organization_id = $1 and (id = $2 or (role = 'owner' and disabled_at is null)) order by id for update`,
      [tenantId, userId],
    );
    const member = locked.find((row) => row.id === userId);
    if (!member) return { ok: false, reason: "not_found" };
    if (member.standin) return { ok: false, reason: "standin" };
    const role = (change.role as TeamRole | undefined) ?? member.role;
    const disabled = change.disabled ?? member.disabled;
    if (member.role === "owner" && !member.disabled && (role !== "owner" || disabled) && !locked.some((row) => row.id !== userId && row.role === "owner" && !row.disabled)) {
      return { ok: false, reason: "last_owner" };
    }
    if (member.disabled && !disabled && !(await hasFreeSeat({ ...q, organizationId: tenantId }, now))) return { ok: false, reason: "user_limit" };
    if (role === member.role && disabled === member.disabled) return { ok: true, value: await readUser(q, tenantId, userId) };

    await q.exec("update users set role = $3, disabled_at = case when $4 then coalesce(disabled_at, $5) else null end where organization_id = $1 and id = $2", [tenantId, userId, role, disabled, now]);
    const scoped = { ...q, organizationId: tenantId };
    if (disabled) {
      await q.exec("delete from sessions where organization_id = $1 and user_id = $2", [tenantId, userId]);
      await q.exec("update invites set revoked_at = $3 where organization_id = $1 and created_by = $2 and accepted_at is null and revoked_at is null", [tenantId, userId, now]);
      await returnFollowUpsToTeam(scoped, userId, now);
      await q.exec("update agents set follow_up_owner_user_id = null where organization_id = $1 and follow_up_owner_user_id = $2", [tenantId, userId]);
    } else if (role !== member.role) {
      // Papel novo: caem os convites da pessoa que ela não poderia mais emitir (só dono e administrador convidam).
      const kept = role === "owner" ? TEAM_ROLES : role === "admin" ? TEAM_ROLES.filter((r) => r !== "owner") : [];
      await q.exec("update invites set revoked_at = $3 where organization_id = $1 and created_by = $2 and accepted_at is null and revoked_at is null and role <> all($4::text[])", [tenantId, userId, now, kept]);
      if (!roleAllows(role, "followups.work")) {
        await returnFollowUpsToTeam(scoped, userId, now);
        await q.exec("update agents set follow_up_owner_user_id = null where organization_id = $1 and follow_up_owner_user_id = $2", [tenantId, userId]);
      }
    }
    await logBoth(q, platformId, actorUserId, tenantId, "tenant_user_changed", { userId, role, previousRole: member.role, disabled, previousDisabled: member.disabled }, now);
    return { ok: true, value: await readUser(q, tenantId, userId) };
  });
}

async function readUser(q: OrgQuery, tenantId: string, userId: string): Promise<TenantUser> {
  const row = await q.one<TenantUser & { [key: string]: unknown }>(
    `select id, name, email::text as email, role, disabled_at is null as active, created_at as "createdAt" from users where organization_id = $1 and id = $2`,
    [tenantId, userId],
  );
  if (!row) throw new Error("user vanished inside its own transaction");
  return row;
}

export type StartSupportResult =
  | { ok: true; token: string; expiresAt: Date; tenantName: string; sessionId: string }
  | { ok: false; reason: "not_found" | "reason_required" };

/**
 * Abre a sessão de suporte: uma sessão da EMPRESA (escopo de uma organização só), de papel
 * administrador, que vale `SUPPORT_SESSION_MINUTES`. O motivo é obrigatório e vai para os dois lados
 * da trilha. Só `admin` da plataforma; quem só lê (`support`) não entra.
 */
export function startSupportSession(db: Db, platformId: string, actorUserId: string, tenantId: string, reason: string, now: Date): Promise<StartSupportResult> {
  const text = reason.trim();
  return withSystem(db, async (q) => {
    await assertPlatformAdmin(q, platformId, actorUserId);
    if (text.length < SUPPORT_REASON_MIN_LENGTH || text.length > SUPPORT_REASON_MAX_LENGTH) return { ok: false, reason: "reason_required" };
    const tenant = await assertTenant(q, tenantId);
    if (!tenant) return { ok: false, reason: "not_found" };
    const standin = await q.one<{ id: string }>(
      `insert into users (organization_id, email, name, password_hash, role, disabled_at, support_standin)
       values ($1, $2, 'Suporte da plataforma', '!', 'admin', $3, true)
       on conflict (organization_id) where support_standin do update set name = users.name, role = 'admin', disabled_at = coalesce(users.disabled_at, $3) returning id`,
      [tenantId, `suporte+${tenantId}@support.invalid`, now],
    );
    if (!standin) throw new Error("support stand-in missing");
    // Uma sessão de suporte por pessoa e empresa: a anterior acaba aqui.
    await q.exec("delete from sessions where organization_id = $1 and support_actor_user_id = $2", [tenantId, actorUserId]);
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(now.getTime() + SUPPORT_SESSION_MINUTES * 60_000);
    const session = await q.one<{ id: string }>(
      `insert into sessions (organization_id, user_id, token_hash, expires_at, support_platform_org_id, support_actor_user_id, support_reason)
       values ($1, $2, $3, $4, $5, $6, $7) returning id`,
      [tenantId, standin.id, hashToken(token), expiresAt, platformId, actorUserId, text],
    );
    await logBoth(q, platformId, actorUserId, tenantId, "support_session_started", { reason: text, expiresAt: expiresAt.toISOString() }, now);
    return { ok: true, token, expiresAt, tenantName: tenant.name, sessionId: session?.id ?? "" };
  });
}

/** O que a sessão de suporte carrega (`Session.support` no painel). */
export interface SupportContext {
  actorUserId: string;
  actorName: string;
  platformOrganizationId: string;
  reason: string;
  expiresAt: Date;
  organizationName: string;
}

/** Encerra a sessão de suporte (sair) e registra o fim. Devolve `false` se ela já não existia. */
export function endSupportSession(db: Db, support: SupportContext, tenantId: string, sessionId: string, now: Date): Promise<boolean> {
  return withSystem(db, async (q) => {
    const gone = await q.exec("delete from sessions where id = $1 and organization_id = $2 and support_actor_user_id = $3", [sessionId, tenantId, support.actorUserId]);
    if (gone === 0) return false;
    await logBoth(q, support.platformOrganizationId, support.actorUserId, tenantId, "support_session_ended", { reason: support.reason, how: "manual" }, now);
    return true;
  });
}

/**
 * Registra, ANTES de a ação rodar, que a sessão de suporte vai mudar algo: se o registro falhar, a
 * ação não acontece. Só o método e o caminho (sem corpo, que pode ter segredo).
 */
export function recordSupportAction(db: Db, support: SupportContext, tenantId: string, action: { method: string; path: string }, now: Date): Promise<void> {
  return withSystem(db, async (q) => {
    await logBoth(q, support.platformOrganizationId, support.actorUserId, tenantId, "support_action", { method: action.method, path: action.path, reason: support.reason }, now);
  });
}

/** Uma ação que o modo suporte recusou (dado pessoal ou envio real): também fica registrada. */
export function recordSupportRefusal(db: Db, support: SupportContext, tenantId: string, refusal: { method: string; path: string; why: "personal_data" | "real_send" | "protected_config" }, now: Date): Promise<void> {
  return withSystem(db, async (q) => {
    await logBoth(q, support.platformOrganizationId, support.actorUserId, tenantId, "support_action_refused", { ...refusal, reason: support.reason }, now);
  });
}
