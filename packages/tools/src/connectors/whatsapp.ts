import { assertSendPermit, consumeSendPermit, decryptSecret, type OrgQuery, type SendPermit } from "@ozavo/core";
import { z } from "zod";
import { safeFetch, type SafeFetchOptions, type SafeResponse } from "../net/safe-fetch";
import { connectorBody, connectorHeaders } from "./http-request";
import { readSetting } from "../settings";
import { sendViaDeskcomm } from "./deskcomm";
import { sendViaWaha, wahaFromEnv, wahaSessionName, type WahaOptions } from "./waha";
import { sendViaMeta, type MetaWhatsAppConnector } from "./meta-whatsapp";

export const WHATSAPP_CONNECTOR_KEY = "whatsapp.connector";

// Como fica em `settings`: `token` cifrado com `encryptSecret`, o resto em claro. O tipo `waha` (o
// número conectado por QR Code) não tem `url` nem `token`: o endereço e a chave são da instalação,
// e um `url` gravado ali é descartado na leitura.
const stored = z.discriminatedUnion("type", [
  z.object({ type: z.enum(["deskcomm", "webhook"]), url: z.url(), token: z.string().min(1) }),
  z.object({ type: z.literal("waha") }),
]);

/** Conector que é um endereço do operador. */
export interface HttpConnector {
  /** Organização dona do conector: o passe do envio tem de ser dela. */
  organizationId: string;
  type: "deskcomm" | "webhook";
  url: string;
  /** Já decifrado. */
  token: string;
}
export type WhatsAppConnector = HttpConnector | { type: "waha"; /** Nome da sessão no WAHA. */ session: string } | MetaWhatsAppConnector;

/** O que o envio recebe de fora; em teste, tudo falso. */
export interface WhatsAppDeps extends SafeFetchOptions {
  /** Acesso ao WAHA da instalação. Padrão: a chave do ambiente do processo. */
  waha?: WahaOptions;
}

export interface WhatsAppMessage {
  to: string;
  text: string;
  callId?: string | null;
  /** Chave de repetição segura (`Idempotency-Key`) nos conectores HTTP. */
  idempotencyKey?: string;
  template?: { name: string; language: string };
}

export interface WhatsAppSendResult { addressVerified: boolean; messageId: string | null }

export async function hasWhatsAppConnector(q: OrgQuery): Promise<boolean> {
  return (await readSetting(q, WHATSAPP_CONNECTOR_KEY)) !== null;
}

/** O conector da organização, ou `null` se nenhum foi configurado. Configuração malformada é erro. */
export async function loadWhatsAppConnector(q: OrgQuery, secretKey: Buffer): Promise<WhatsAppConnector | null> {
  const meta = await q.one<{ id: string; business_account_id: string; phone_number_id: string; access_token_enc: string; app_secret_enc: string; enabled: boolean; message_cost_microcents: string; cost_ceiling_microcents: string }>(
    "select id, business_account_id, phone_number_id, access_token_enc, app_secret_enc, enabled, message_cost_microcents, cost_ceiling_microcents from whatsapp_meta_accounts limit 1",
  );
  if (meta?.enabled) return { type: "meta", organizationId: q.organizationId, phoneNumberId: meta.phone_number_id, businessAccountId: meta.business_account_id, accessToken: decryptSecret(meta.access_token_enc, secretKey), appSecret: decryptSecret(meta.app_secret_enc, secretKey), enabled: true, messageCostMicrocents: Number(meta.message_cost_microcents), costCeilingMicrocents: Number(meta.cost_ceiling_microcents) };
  const value = await readSetting(q, WHATSAPP_CONNECTOR_KEY);
  if (value === null) return null;
  const parsed = stored.safeParse(value);
  if (!parsed.success) throw new Error(`Setting ${WHATSAPP_CONNECTOR_KEY} is malformed: expected { type: 'deskcomm' | 'webhook', url, token } or { type: 'waha' }`);
  if (parsed.data.type === "waha") return { type: "waha", session: wahaSessionName(q.organizationId) };
  return { ...parsed.data, organizationId: q.organizationId, token: decryptSecret(parsed.data.token, secretKey) };
}

/**
 * Envia a mensagem pelo conector. Lança erro se o destino recusar: quem chama decide o que dizer.
 * `addressVerified: false` só acontece no número conectado por QR Code, quando o WhatsApp não pôde
 * confirmar o endereço do número antes do envio.
 *
 * `permit` vem de `checkSendAllowed` (opt-out, lista de não ligar, horário local) para este mesmo
 * destino: é o único caminho de envio de WhatsApp, e sem o passe nada sai.
 */
export async function sendWhatsApp(connector: WhatsAppConnector, message: WhatsAppMessage, permit: SendPermit, net: WhatsAppDeps = {}): Promise<WhatsAppSendResult> {
  if (connector.type === "waha") return { ...(await sendViaWaha(net.waha ?? wahaFromEnv(), connector.session, message, permit)), messageId: null };
  if (connector.type === "meta") {
    const messageId = await sendViaMeta(connector, message, permit, net);
    return { addressVerified: true, messageId };
  }
  assertSendPermit(permit, "whatsapp", message.to, connector.organizationId);
  const response = connector.type === "deskcomm" ? await sendViaDeskcomm(connector, message, permit, net) : await sendViaWebhook(connector, message, permit, net);
  if (!response.ok) throw new Error(`WhatsApp connector (${connector.type}) answered HTTP ${response.status}`);
  return { addressVerified: true, messageId: null };
}

async function sendViaWebhook(connector: HttpConnector, message: WhatsAppMessage, permit: SendPermit, net: SafeFetchOptions): Promise<SafeResponse> {
  consumeSendPermit(permit, "whatsapp", connector.organizationId, message.to);
  const body = connectorBody(message);
  return safeFetch(connector.url, { method: "POST", headers: connectorHeaders(connector.token, message), body }, net);
}
