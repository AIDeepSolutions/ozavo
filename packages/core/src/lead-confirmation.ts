import { enqueueTask } from "./queue";
import type { OrgQuery } from "./types";

/**
 * Pedido de confirmação do double opt-in (t829 M1): enfileira o aviso de WhatsApp que leva o link
 * ao próprio contato. É o único envio do módulo de captura e mora aqui, fora dele, de propósito: a
 * cerca `leads-send-nothing` continua proibindo envio no resto. O aviso sai pela rotina
 * `deliver_notification`, isto é, pelo portão de envio (chave da escola, opt-out, lista de não ligar,
 * janela). Recusado o portão, o contato não confirma e a captura nunca vira contato ativo.
 */
export async function requestLeadConfirmation(q: OrgQuery, phone: string, link: string, at: Date): Promise<void> {
  const note = await q.one<{ id: string }>(
    "insert into notifications (organization_id, call_id, channel, target, body, created_at) values ($1, null, 'whatsapp', $2, $3, $4) returning id",
    [q.organizationId, phone, `Para receber o retorno da escola, confirme que este é o seu contato: ${link}`, at]);
  if (note) await enqueueTask(q, { kind: "deliver_notification", payload: { notificationId: note.id }, runAt: at });
}
