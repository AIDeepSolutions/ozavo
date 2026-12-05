import { collectionOverview, collectionRulesSchema, recordCollectionDiscard, saveCollectionSettings } from "@ozavo/core";
import { z } from "zod";
import { collectionHandle } from "../../../../server/collection";
import { canOperateCollection } from "../../../../ui/collection-access";

// Quem só vê (o financeiro, RF-11) não liga nem manda mensagem: recebe os débitos sem telefone,
// link de pagamento e flag de não-ligar (minimização, RF-15). Dono e administrador recebem tudo.
export const GET = collectionHandle({ view: true }, async ({ q, session, deps }) => {
  const overview = await collectionOverview(q, deps.clock.now());
  if (canOperateCollection(session.role)) return overview;
  return { ...overview, debts: overview.debts.map(({ phone: _phone, link: _link, excluded: _excluded, chargeUrl: _chargeUrl, ...debt }) => debt) };
});

const settings = z.object({ enabled: z.boolean(), accept: z.boolean().optional(), disclaimerVersion: z.string().max(100).optional(), rules: collectionRulesSchema.optional() }).strict();
// Desligar apaga os débitos (com histórico e tarefas); o que saiu fica no registro de privacidade.
export const PUT = collectionHandle({ body: settings }, async ({ q, body, session, deps }) => {
  const now = deps.clock.now();
  const saved = await saveCollectionSettings(q, body, session.userId, now);
  if (saved.discardedDebts > 0) await recordCollectionDiscard(q, saved.discardedDebts, session.userId, now);
  return saved;
});
