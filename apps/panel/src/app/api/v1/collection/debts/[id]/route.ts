import { collectionActionSchema, recordCollectionAction } from "@ozavo/core";
import { collectionHandle } from "../../../../../../server/collection";

export const POST = collectionHandle({ body: collectionActionSchema }, async ({ q, params, body, session, deps }) => {
  await recordCollectionAction(q, params.id!, body, session.userId, deps.clock.now());
  return null;
});
