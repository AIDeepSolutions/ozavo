import { type OrgQuery } from "@ozavo/core";
import { CONFIG_ROLES, type Session } from "./context";

/** Quem pode devolver a conversa de outra pessoa: dono, administrador e gestor. Quem atende devolve a própria. */
export const canForceRelease = (session: Session): boolean => CONFIG_ROLES.includes(session.role) || session.role === "manager";

/** A linha do tempo de uma conversa: o que aconteceu com ela e quem fez (nunca o texto das mensagens). */
export async function handoffHistory(q: OrgQuery, ids: string[]): Promise<Array<{ handoffId: string; kind: string; at: Date; actorName: string | null }>> {
  if (ids.length === 0) return [];
  return q.many(
    `select e.payload ->> 'handoffId' as "handoffId", e.kind, e.at, u.name as "actorName"
       from organization_events e left join users u on u.id = e.actor_user_id
      where e.kind in ('human_handoff_requested', 'human_handoff_assumed', 'human_handoff_released') and e.payload ->> 'handoffId' = any($1::text[])
      order by e.at, e.id`,
    [ids],
  );
}
