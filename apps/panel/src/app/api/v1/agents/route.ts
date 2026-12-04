import { handle } from "../../../../server/context";
import { AGENT_COLUMNS, AGENT_DEFAULTS, agentCreate, requireActiveOwner } from "../../../../server/shapes";
import { insertAgent } from "./store";

export const GET = handle({ capability: "knowledge.read" }, ({ q }) => q.many(`select ${AGENT_COLUMNS} from agents order by created_at`));

export const POST = handle({ body: agentCreate, configure: true }, async ({ q, body }) => {
  await requireActiveOwner(q, body.followUpOwnerUserId);
  return insertAgent(q, { ...AGENT_DEFAULTS, ...body });
});
