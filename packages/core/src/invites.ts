import { hashToken } from "./password";
import { PROFILE_ROLES, STAFF_ROLES } from "./profiles";
import type { Db } from "./types";
import { withSystem } from "./with-org";

export const TEAM_ROLES = [...STAFF_ROLES, ...PROFILE_ROLES] as const;
export type TeamRole = (typeof TEAM_ROLES)[number];

/**
 * Quem gere quem na equipe: a única fonte dessa regra. Dono gere todos; administrador gere
 * os demais papéis (menos dono); operador e os perfis da escola não gerem ninguém. "Gerir" vale para convidar, alterar,
 * desativar e remover, e também para manter vivo um convite já criado.
 */
export function canManageRole(actor: TeamRole, target: TeamRole): boolean {
  return actor === "owner" || (actor === "admin" && target !== "owner");
}

export interface InviteSummary {
  organizationId: string;
  organizationName: string;
  email: string;
  name: string;
  role: TeamRole;
}

export type AcceptInviteResult = { ok: true; userId: string; organizationId: string } | { ok: false; reason: "invalid" | "email_taken" };

// Quem aceita um convite ainda não tem sessão: a organização só se descobre pelo token. Por isso
// estas duas funções atravessam organizações (papel de sistema) e moram aqui, com teste, em vez
// de espalhadas no painel. A busca é sempre pelo resumo do token; o token em claro só existe no link.
//
// Um convite só vale enquanto quem o criou está ativo na equipe. Sem isso, a pessoa cria um
// convite para si mesma, é desativada e volta pelo link. O painel já revoga os convites ao
// desativar ou remover alguém; a condição aqui é a defesa que vale mesmo se um caminho novo
// esquecer de revogar. Criador removido deixa `created_by` nulo, e nulo também não vale.
//
// E só vale enquanto o papel ATUAL do criador ainda gere o papel do convite: um dono que convidou
// outro dono e foi rebaixado não deixa para trás um convite que hoje não poderia emitir.
// A expressão abaixo é `canManageRole` escrita em SQL; o teste dos nove pares de papel compara as
// duas, para que nunca divirjam.
//
// O convite de dono que o provisionamento pela API emite (`provisioned`) não tem criador: vale só
// enquanto a organização não tem nenhum dono ativo. Aceito o primeiro, os outros param de valer.
const CREATOR_STILL_MANAGES = `(exists (select from users c
   where c.organization_id = i.organization_id and c.id = i.created_by and c.disabled_at is null
     and (c.role = 'owner' or (c.role = 'admin' and i.role <> 'owner')))
  or i.platform_issued
  or (i.provisioned and i.role = 'owner' and not exists (select from users d
   where d.organization_id = i.organization_id and d.role = 'owner' and d.disabled_at is null)))`;

/** Por quantos dias o convite de dono do provisionamento vale. */
export const PROVISIONED_INVITE_DAYS = 7;

/**
 * O convite que este token abre, ou `null`. Inexistente, vencido, já aceito, revogado e de
 * criador que saiu da equipe dão a mesma resposta: quem tenta adivinhar um token não aprende
 * nada sobre o que existe.
 */
export function findInviteByToken(db: Db, token: string, now: Date): Promise<InviteSummary | null> {
  return withSystem(db, (q) =>
    q.one<InviteSummary>(
      `select i.organization_id as "organizationId", o.name as "organizationName", i.email::text as email, i.name, i.role
         from invites i join organizations o on o.id = i.organization_id
        where i.token_hash = $1 and i.accepted_at is null and i.revoked_at is null and i.expires_at > $2 and ${CREATOR_STILL_MANAGES}`,
      [hashToken(token), now],
    ),
  );
}

class EmailTaken extends Error {}

/**
 * Cria a conta da pessoa convidada, na organização e com o papel do convite, e gasta o convite,
 * tudo numa transação. De dois aceites simultâneos do mesmo token só um vence: marcar o convite
 * como aceito é uma atualização condicional, e a segunda já não encontra convite pendente.
 */
export async function acceptInvite(db: Db, token: string, account: { name: string; passwordHash: string }, now: Date): Promise<AcceptInviteResult> {
  try {
    return await withSystem(db, async (q) => {
      const invite = await q.one<{ id: string; organizationId: string; email: string; role: string }>(
        `update invites i set accepted_at = $2
          where token_hash = $1 and accepted_at is null and revoked_at is null and expires_at > $2 and ${CREATOR_STILL_MANAGES}
          returning id, organization_id as "organizationId", email::text as email, role`,
        [hashToken(token), now],
      );
      if (!invite) return { ok: false, reason: "invalid" };

      const user = await q.one<{ id: string }>(
        `insert into users (organization_id, email, name, password_hash, role) values ($1, $2, $3, $4, $5)
         on conflict (email) do nothing returning id`,
        [invite.organizationId, invite.email, account.name, account.passwordHash, invite.role],
      );
      // O e-mail é único na instalação. Lançar desfaz a marca de aceito: o convite continua valendo
      // para quando o conflito for resolvido.
      if (!user) throw new EmailTaken();
      await q.exec("update invites set accepted_user_id = $2 where id = $1", [invite.id, user.id]);
      return { ok: true, userId: user.id, organizationId: invite.organizationId };
    });
  } catch (error) {
    if (error instanceof EmailTaken) return { ok: false, reason: "email_taken" };
    throw error;
  }
}
