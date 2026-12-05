import { collectionOverview, collectionRulesSchema, saveCollectionSettings } from "@ozavo/core";
import { z } from "zod";
import { collectionHandle } from "../../../../server/collection";
import { canOperateCollection } from "../../../../ui/collection-access";

// Quem só vê (o financeiro, RF-11) não liga nem manda mensagem: recebe os débitos sem telefone,
// link de pagamento e flag de não-ligar (minimização, RF-15). Dono e administrador recebem tudo.
export const GET = collectionHandle({ view: true }, async ({ q, session, deps }) => {
  const overview = await collectionOverview(q, deps.clock.now());
  if (canOperateCollection(session.role)) return overview;
  return { ...overview, debts: overview.debts.map(({ phone: _phone, link: _link, excluded: _excluded, ...debt }) => debt) };
});

const settings = z.object({ enabled: z.boolean(), accept: z.boolean().optional(), disclaimerVersion: z.string().max(100).optional(), rules: collectionRulesSchema.optional() }).strict();
export const PUT = collectionHandle({ body: settings }, ({ q, body, session, deps }) => saveCollectionSettings(q, body, session.userId, deps.clock.now()));
