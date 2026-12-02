import { LEGAL_BASIS_SETTING, legalBasisSchema, recordOrgEvent } from "@ozavo/core";
import { z } from "zod";
import { handle } from "../../../../../server/context";

export const PUT = handle({ configure: true, body: z.object({ declaration: legalBasisSchema }).strict() }, async ({ q, body, session, deps }) => {
  const now = deps.clock.now();
  await q.exec(`insert into settings (organization_id, key, value, secret, updated_at) values ($1, $2, $3, false, $4)
    on conflict (organization_id, key) do update set value = excluded.value, updated_at = excluded.updated_at`,
  [q.organizationId, LEGAL_BASIS_SETTING, JSON.stringify(body.declaration), now]);
  // Só o fato é imutável; a declaração não é copiada para um histórico que não permite exclusão.
  await recordOrgEvent(q, "legal_basis_declared", { declared: body.declaration.length > 0 }, now, session.userId);
  return { declaration: body.declaration };
});
