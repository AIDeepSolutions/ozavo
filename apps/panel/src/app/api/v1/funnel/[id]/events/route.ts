import { handle } from "../../../../../../server/context";
export const GET = handle({ capability: "funnel.read" }, ({ q, params }) => q.many(`select e.id,e.at,e.from_stage as "fromStage",e.to_stage as "toStage",u.name as actor,e.reason,e.reversal_of as "reversalOf" from funnel_stage_events e join users u on u.id=e.actor_user_id where e.opportunity_id=$1 order by e.event_no desc`, [params.id]));
