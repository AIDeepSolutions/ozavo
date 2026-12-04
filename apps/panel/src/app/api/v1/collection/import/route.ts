import { confirmCollectionImport, previewCollectionImport } from "@ozavo/core";
import { z } from "zod";
import { collectionHandle } from "../../../../../server/collection";

const input = z.object({ csv: z.string().max(2_000_000), confirm: z.boolean().default(false) }).strict();
export const POST = collectionHandle({ body: input }, async ({ q, body, session, deps }) => {
  const now = deps.clock.now();
  return body.confirm ? confirmCollectionImport(q, body.csv, session.userId, now) : { rows: await previewCollectionImport(q, body.csv, now) };
});
