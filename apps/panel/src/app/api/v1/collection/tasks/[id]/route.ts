import { closeCollectionTask } from "@ozavo/core";
import { z } from "zod";
import { collectionHandle } from "../../../../../../server/collection";

export const POST = collectionHandle({ body: z.object({ release: z.boolean().default(false) }).strict() }, async ({ q, params, body, session, deps }) => {
  await closeCollectionTask(q, params.id!, body.release, session.userId, deps.clock.now());
  return null;
});
