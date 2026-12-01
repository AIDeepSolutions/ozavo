import { getOperationSettings, operationSettingsInput, recordOrgEvent, saveOperationSettings } from "@ozavo/core";
import { handle } from "../../../../../server/context";

/** Os limites de operação: teto do provedor de síntese, cadência reduzida, custo de telefonia e cotação. */
export const GET = handle({}, ({ q }) => getOperationSettings(q));

/**
 * Só a plataforma: o teto da conta de síntese e a cadência reduzida protegem a instalação inteira.
 * A troca fica na trilha da plataforma (`operation_settings_changed`), com quem trocou e os valores.
 */
export const PUT = handle({ body: operationSettingsInput, platform: true }, async ({ q, body, deps, session }) => {
  const saved = await saveOperationSettings(q, body, deps.clock.now());
  await recordOrgEvent(q, "operation_settings_changed", { ...saved }, deps.clock.now(), session.userId);
  return saved;
});
