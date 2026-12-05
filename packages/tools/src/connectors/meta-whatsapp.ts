import { createHmac, timingSafeEqual } from "node:crypto";
import { assertSendPermit, consumeSendPermit, type SendPermit } from "@ozavo/core";
import { z } from "zod";
import { safeFetch, type SafeFetchOptions } from "../net/safe-fetch";

export const META_GRAPH_VERSION = "v21.0";

export interface MetaWhatsAppConnector {
  type: "meta";
  organizationId: string;
  phoneNumberId: string;
  businessAccountId: string;
  accessToken: string;
  appSecret: string;
  enabled: boolean;
  messageCostMicrocents?: number;
  costCeilingMicrocents?: number;
  apiVersion?: string;
}

export interface MetaTextMessage {
  to: string;
  text?: string;
  template?: { name: string; language: string };
  idempotencyKey?: string;
}

const outgoing = z.object({ messages: z.array(z.object({ id: z.string().min(1) })).min(1) });
const incoming = z.object({
  object: z.literal("whatsapp_business_account"),
  entry: z.array(z.object({
    id: z.string().min(1),
    changes: z.array(z.object({
      field: z.literal("messages"),
      value: z.object({
        metadata: z.object({ phone_number_id: z.string().min(1) }),
        contacts: z.array(z.object({ wa_id: z.string().min(1) })).optional(),
        messages: z.array(z.object({ id: z.string().min(1), from: z.string().min(1), timestamp: z.string().min(1), type: z.string(), text: z.object({ body: z.string() }).optional() })).optional(),
        statuses: z.array(z.object({ id: z.string().min(1), status: z.enum(["sent", "delivered", "read", "failed"]), timestamp: z.string().optional() })).optional(),
      }),
    })),
  })),
});

export interface MetaInboundMessage { messageId: string; phone: string; text: string; at: Date; phoneNumberId: string }
export interface MetaStatus { messageId: string; status: "sent" | "delivered" | "read" | "failed"; at: Date | null; phoneNumberId: string }

export function metaSignature(body: string, appSecret: string): string {
  return `sha256=${createHmac("sha256", appSecret).update(body).digest("hex")}`;
}

export function verifyMetaSignature(body: string, signature: string | null, appSecret: string): boolean {
  if (signature === null || !/^sha256=[0-9a-f]{64}$/.test(signature)) return false;
  const expected = Buffer.from(metaSignature(body, appSecret));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function parseMetaWebhook(body: string): { messages: MetaInboundMessage[]; statuses: MetaStatus[] } {
  const parsed = incoming.parse(JSON.parse(body));
  const messages: MetaInboundMessage[] = [];
  const statuses: MetaStatus[] = [];
  for (const entry of parsed.entry) for (const change of entry.changes) {
    const value = change.value;
    const phoneNumberId = value.metadata.phone_number_id;
    for (const message of value.messages ?? []) if (message.type === "text" && message.text !== undefined) {
      const seconds = Number(message.timestamp);
      if (!Number.isFinite(seconds)) throw new Error("Meta webhook message timestamp is invalid");
      messages.push({ messageId: message.id, phone: `+${message.from}`, text: message.text.body, at: new Date(seconds * 1000), phoneNumberId });
    }
    for (const status of value.statuses ?? []) statuses.push({ messageId: status.id, status: status.status, at: status.timestamp ? new Date(Number(status.timestamp) * 1000) : null, phoneNumberId });
  }
  return { messages, statuses };
}

export async function sendViaMeta(connector: MetaWhatsAppConnector, message: MetaTextMessage, permit: SendPermit, net: SafeFetchOptions = {}): Promise<string> {
  if (!connector.enabled) throw new Error("WhatsApp oficial da Meta está desligado nesta organização; nada foi enviado.");
  assertSendPermit(permit, "whatsapp", message.to, connector.organizationId);
  const url = `https://graph.facebook.com/${connector.apiVersion ?? META_GRAPH_VERSION}/${encodeURIComponent(connector.phoneNumberId)}/messages`;
  const content = message.template
    ? { type: "template", template: { name: message.template.name, language: { code: message.template.language } } }
    : { type: "text", text: { preview_url: false, body: message.text ?? "" } };
  const response = await safeFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${connector.accessToken}`, ...(message.idempotencyKey ? { "Idempotency-Key": message.idempotencyKey } : {}) },
    body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: message.to.replace(/^\+/, ""), ...content }),
  }, net);
  if (!response.ok) throw new Error(`Meta WhatsApp answered HTTP ${response.status}`);
  const parsed = outgoing.parse(JSON.parse(response.body));
  consumeSendPermit(permit, "whatsapp", connector.organizationId, message.to);
  const messageId = parsed.messages[0]?.id;
  if (!messageId) throw new Error("Meta WhatsApp returned no message id");
  return messageId;
}
