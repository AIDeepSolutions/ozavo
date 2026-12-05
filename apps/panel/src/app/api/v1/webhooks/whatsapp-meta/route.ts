import { decryptSecret, enqueueTask, recordOrgEvent, toE164, withOrg, withSystem } from "@ozavo/core";
import { parseMetaWebhook, verifyMetaSignature } from "@ozavo/tools/meta-whatsapp";
import { failure, serverDeps } from "../../../../../server/context";

/** Segredo de uma conta que a chave atual não decifra não pode derrubar o webhook das outras empresas. */
function readable(value: string, key: Buffer): string | null {
  try {
    return decryptSecret(value, key);
  } catch (error) {
    if (error instanceof Error) return null;
    throw error;
  }
}

async function reportUnreadable(deps: ReturnType<typeof serverDeps>, organizationId: string): Promise<void> {
  await withOrg(deps.db, organizationId, (q) => recordOrgEvent(q, "whatsapp_meta_message_failed", { reason: "account_secret_unreadable" }, deps.clock.now()));
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");
  if (mode !== "subscribe" || token === null || challenge === null) return new Response("Forbidden", { status: 403 });
  const deps = serverDeps();
  const matched = await withSystem(deps.db, async (q) => {
    const accounts = await q.many<{ organization_id: string; verify_token_enc: string }>("select organization_id, verify_token_enc from whatsapp_meta_accounts");
    const broken: string[] = [];
    let found = false;
    for (const account of accounts) {
      const verify = readable(account.verify_token_enc, deps.secretKey);
      if (verify === null) broken.push(account.organization_id);
      else if (token === verify) found = true;
    }
    return { found, broken };
  });
  for (const organizationId of matched.broken) await reportUnreadable(deps, organizationId);
  if (!matched.found) return new Response("Forbidden", { status: 403 });
  return new Response(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
}

export async function POST(request: Request): Promise<Response> {
  const deps = serverDeps();
  const raw = await request.text();
  const signature = request.headers.get("x-hub-signature-256");
  try {
    const parsed = parseMetaWebhook(raw);
    const accounts = await withSystem(deps.db, (q) => q.many<{ organization_id: string; phone_number_id: string; app_secret_enc: string }>("select organization_id, phone_number_id, app_secret_enc from whatsapp_meta_accounts where enabled"));
    let signed = false;
    // O mesmo aplicativo Meta pode servir contas de várias organizações: processa todas as compatíveis antes de responder.
    for (const account of accounts) {
      const appSecret = readable(account.app_secret_enc, deps.secretKey);
      if (appSecret === null) { await reportUnreadable(deps, account.organization_id); continue; }
      if (!verifyMetaSignature(raw, signature, appSecret)) continue;
      signed = true;
      await withOrg(deps.db, account.organization_id, async (q) => {
        for (const message of parsed.messages.filter((candidate) => candidate.phoneNumberId === account.phone_number_id)) {
          const phone = toE164(message.phone);
          if (!phone) continue;
          const inserted = await q.exec(
            `insert into whatsapp_meta_messages (organization_id, message_id, phone_e164, direction, body, status, at) values ($1, $2, $3, 'inbound', $4, 'received', $5) on conflict (message_id) do nothing`,
            [q.organizationId, message.messageId, phone, message.text, message.at],
          );
          if (inserted !== 1) continue;
          await q.exec("insert into whatsapp_meta_conversations (organization_id, phone_e164, last_inbound_at) values ($1, $2, $3) on conflict (organization_id, phone_e164) do update set last_inbound_at = excluded.last_inbound_at", [q.organizationId, phone, message.at]);
          await enqueueTask(q, { kind: "whatsapp_text_reply", payload: { messageId: message.messageId, phone, text: message.text, receivedAt: message.at.toISOString() } });
          await recordOrgEvent(q, "whatsapp_meta_message_received", { messageId: message.messageId, phone, textLength: message.text.length }, message.at);
        }
        for (const status of parsed.statuses.filter((candidate) => candidate.phoneNumberId === account.phone_number_id)) {
          await q.exec("update whatsapp_meta_messages set status = $2 where message_id = $1", [status.messageId, status.status]);
        }
      });
    }
    return signed ? Response.json({ ok: true }) : new Response("Forbidden", { status: 403 });
  } catch (error) {
    return failure(error);
  }
}
