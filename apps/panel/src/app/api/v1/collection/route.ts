import { collectionOverview, collectionRulesSchema, saveCollectionSettings } from "@ozavo/core";
import { z } from "zod";
import { collectionHandle } from "../../../../server/collection";

export const GET = collectionHandle({ view: true }, ({ q, deps }) => collectionOverview(q, deps.clock.now()));

const settings = z.object({ enabled: z.boolean(), accept: z.boolean().optional(), disclaimerVersion: z.string().max(100).optional(), rules: collectionRulesSchema.optional() }).strict();
export const PUT = collectionHandle({ body: settings }, ({ q, body, session, deps }) => saveCollectionSettings(q, body, session.userId, deps.clock.now()));
