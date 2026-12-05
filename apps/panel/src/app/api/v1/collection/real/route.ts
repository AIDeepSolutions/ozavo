import { collectionRealInput, collectionRealSettings, saveCollectionRealSettings } from "@ozavo/core";
import { collectionHandle } from "../../../../../server/collection";

// Recupera real (sandbox): só dono e administrador. O padrão é desligado, e ligar exige o gate jurídico.
export const GET = collectionHandle({}, async ({ q, deps }) => ({ ...(await collectionRealSettings(q)), webhookUrl: `${deps.publicUrl}/api/v1/webhooks/asaas-recupera/${q.organizationId}` }));

// O token do webhook volta em claro uma única vez, quando nasce ou é trocado; a chave do Asaas nunca volta.
export const PUT = collectionHandle({ body: collectionRealInput }, ({ q, body, session, deps }) => saveCollectionRealSettings(q, body, deps.secretKey, session.userId, deps.clock.now()));
