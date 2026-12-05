import { encryptSecret, recordOrgEvent } from "@ozavo/core";
import { z } from "zod";
import { handle } from "../../../../../server/context";

const bodySchema = z.object({
  businessAccountId: z.string().trim().min(1).max(200),
  phoneNumberId: z.string().trim().min(1).max(200),
  displayLabel: z.string().trim().max(40).optional(),
  accessToken: z.string().trim().min(1).max(500),
  verifyToken: z.string().trim().min(1).max(500),
  appSecret: z.string().trim().min(1).max(500),
  messageCostMicrocents: z.number().int().nonnegative().max(10_000_000_000).default(0),
  costCeilingMicrocents: z.number().int().nonnegative().max(10_000_000_000).default(0),
  replyTemplateName: z.string().trim().min(1).max(200).optional(),
  replyTemplateLanguage: z.string().trim().min(2).max(40).optional(),
  enabled: z.boolean().default(false),
});

export const GET = handle({}, async ({ q }) => {
  const row = await q.one<{ business_account_id: string; phone_number_id: string; display_label: string | null; enabled: boolean; message_cost_microcents: string; cost_ceiling_microcents: string; reply_template_name: string | null; reply_template_language: string | null; access_token_enc: string; verify_token_enc: string; app_secret_enc: string }>(
    "select business_account_id, phone_number_id, display_label, enabled, message_cost_microcents, cost_ceiling_microcents, reply_template_name, reply_template_language, access_token_enc, verify_token_enc, app_secret_enc from whatsapp_meta_accounts limit 1",
  );
  return row ? { businessAccountId: row.business_account_id, phoneNumberId: row.phone_number_id, displayLabel: row.display_label, enabled: row.enabled, messageCostMicrocents: Number(row.message_cost_microcents), costCeilingMicrocents: Number(row.cost_ceiling_microcents), replyTemplateName: row.reply_template_name, replyTemplateLanguage: row.reply_template_language, accessToken: { configured: row.access_token_enc !== "" }, verifyToken: { configured: row.verify_token_enc !== "" }, appSecret: { configured: row.app_secret_enc !== "" } } : { businessAccountId: null, phoneNumberId: null, displayLabel: null, enabled: false, messageCostMicrocents: 0, costCeilingMicrocents: 0, replyTemplateName: null, replyTemplateLanguage: null, accessToken: { configured: false }, verifyToken: { configured: false }, appSecret: { configured: false } };
});

export const PUT = handle({ body: bodySchema, configure: true }, async ({ q, body, deps, session }) => {
  const previous = await q.one<{ id: string }>("select id from whatsapp_meta_accounts limit 1");
  const row = await q.one<{ id: string }>(
    `insert into whatsapp_meta_accounts (id, organization_id, business_account_id, phone_number_id, display_label, access_token_enc, verify_token_enc, app_secret_enc, enabled, message_cost_microcents, cost_ceiling_microcents, reply_template_name, reply_template_language, created_at, updated_at)
     values (coalesce($1, gen_random_uuid()), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14)
     on conflict (organization_id) do update set business_account_id = excluded.business_account_id, phone_number_id = excluded.phone_number_id,
       display_label = excluded.display_label, access_token_enc = excluded.access_token_enc, verify_token_enc = excluded.verify_token_enc,
       app_secret_enc = excluded.app_secret_enc, enabled = excluded.enabled, message_cost_microcents = excluded.message_cost_microcents, cost_ceiling_microcents = excluded.cost_ceiling_microcents, reply_template_name = excluded.reply_template_name, reply_template_language = excluded.reply_template_language, updated_at = excluded.updated_at
     returning id`,
    [previous?.id ?? null, q.organizationId, body.businessAccountId, body.phoneNumberId, body.displayLabel ?? null, encryptSecret(body.accessToken, deps.secretKey), encryptSecret(body.verifyToken, deps.secretKey), encryptSecret(body.appSecret, deps.secretKey), body.enabled, body.messageCostMicrocents, body.costCeilingMicrocents, body.replyTemplateName ?? null, body.replyTemplateLanguage ?? null, deps.clock.now()],
  );
  await recordOrgEvent(q, "whatsapp_meta_configuration_changed", { enabled: body.enabled, accountId: row?.id }, deps.clock.now(), session.userId);
  return { enabled: body.enabled, configured: true };
});
