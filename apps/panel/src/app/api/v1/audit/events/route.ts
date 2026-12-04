import { handle } from "../../../../../server/context";

/**
 * Trilha só de leitura da organização, para o auditor (RF-11): o que aconteceu, quando e quem fez.
 * Nunca sai daqui o corpo do evento, telefone, nome de contato nem texto de conversa.
 */
export const GET = handle({ configure: true, capability: "audit.read" }, ({ q }) =>
  q.many(
    `select * from (
       select 'organization' as source, e.kind, e.at, u.name as actor, null::uuid as "recordId"
         from organization_events e left join users u on u.id = e.actor_user_id
       union all
       select 'funnel', coalesce(f.from_stage, '-') || ' > ' || f.to_stage, f.at, u.name, f.opportunity_id
         from funnel_stage_events f left join users u on u.id = f.actor_user_id
       union all
       select 'call', c.kind, c.at, null, c.call_id from call_events c
     ) events order by at desc limit 200`,
  ),
);
