import { generateCollectionCharge } from "@ozavo/core";
import { collectionHandle } from "../../../../../../../server/collection";

// Gera a cobrança do débito no sandbox do Asaas. Recusa sem a chave "Recupera real" e o gate jurídico.
export const POST = collectionHandle({}, async ({ q, params, session, deps }) =>
  generateCollectionCharge({ db: deps.db, secretKey: deps.secretKey, fetch: deps.fetch, now: () => deps.clock.now() }, q.organizationId, params.id!, session.userId));
