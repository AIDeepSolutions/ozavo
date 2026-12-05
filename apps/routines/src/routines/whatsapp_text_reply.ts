import { answerTextMessage, checkSendAllowed, humanHandoffOpen, notifyPanel, recordHandoffSuppressed, recordOrgEvent, requestHandoff, withOrg } from "@ozavo/core";
import { loadWhatsAppConnector, sendWhatsApp } from "@ozavo/tools";
import { z } from "zod";
import type { Routine, RoutineDeps } from "../types";

const payloadSchema = z.object({ messageId: z.string().min(1), phone: z.string().min(1), text: z.string().min(1), receivedAt: z.string().datetime() });

/** Quem escreveu não vê o painel: dentro da janela, ele recebe uma frase curta e a equipe fica avisada. Passa pelo portão de novo. */
async function apologize(organizationId: string, input: z.infer<typeof payloadSchema>, deps: RoutineDeps, connector: Awaited<ReturnType<typeof loadWhatsAppConnector>>): Promise<void> {
  if (connector === null) return;
  try {
    const permit = await withOrg(deps.db, organizationId, async (q) => {
      const gate = await checkSendAllowed(q, input.phone, "whatsapp", deps.clock, { inboundResponse: true });
      return gate.allowed ? gate.permit : null;
    });
    if (permit === null) return;
    await sendWhatsApp(connector, { to: input.phone, text: FAILURE_REPLY, idempotencyKey: `${input.messageId}:falha` }, permit, deps);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    await withOrg(deps.db, organizationId, (q) => recordOrgEvent(q, "whatsapp_meta_message_failed", { messageId: input.messageId, reason: `fallback: ${reason}` }, deps.clock.now()));
  }
}

export const FAILURE_REPLY = "Tive um problema para responder agora. Uma pessoa da equipe vai retornar em breve.";

const routine: Routine = {
  kind: "whatsapp_text_reply",
  async run(task, deps: RoutineDeps) {
    const input = payloadSchema.parse(task.payload);
    const prepared = await withOrg(deps.db, task.organizationId, async (q) => {
      // Uma pessoa está atendendo (ou na fila para atender): o agente não responde nem avisa o painel de falha.
      if (await humanHandoffOpen(q, input.phone)) {
        await recordHandoffSuppressed(q, "text_reply", deps.clock.now(), { messageId: input.messageId });
        return { suppressed: true } as const;
      }
      const account = await q.one<{ enabled: boolean; message_cost_microcents: string; cost_ceiling_microcents: string; reply_template_name: string | null; reply_template_language: string | null }>("select enabled, message_cost_microcents, cost_ceiling_microcents, reply_template_name, reply_template_language from whatsapp_meta_accounts limit 1");
      if (!account?.enabled) return { refusal: "WhatsApp oficial está desligado nesta organização; nada foi enviado." } as const;
      const conversation = await q.one<{ last_inbound_at: Date }>("select last_inbound_at from whatsapp_meta_conversations where phone_e164 = $1", [input.phone]);
      const now = deps.clock.now();
      const withinWindow = conversation !== null && now.getTime() >= conversation.last_inbound_at.getTime() && now.getTime() - conversation.last_inbound_at.getTime() <= 24 * 60 * 60 * 1000;
      const template = account.reply_template_name !== null && account.reply_template_language !== null
        ? { name: account.reply_template_name, language: account.reply_template_language }
        : null;
      if (!withinWindow && template === null) return { refusal: "A janela de atendimento de 24 horas expirou; configure um template aprovado pela Meta." } as const;
      // Resposta a quem escreveu dentro das 24 h não depende do horário de contato; fora da janela o template segue a regra de saída.
      const gate = await checkSendAllowed(q, input.phone, "whatsapp", deps.clock, { inboundResponse: withinWindow });
      if (!gate.allowed) return { refusal: gate.message } as const;
      const cost = Number(account.message_cost_microcents);
      const ceiling = Number(account.cost_ceiling_microcents);
      const spent = await q.one<{ microcents: string }>("select coalesce(sum(cost_microcents), 0)::text as microcents from usage_ledger where component = 'whatsapp_meta'");
      if (ceiling > 0 && Number(spent?.microcents ?? 0) + cost > ceiling) return { refusal: "O teto de custo do WhatsApp oficial foi atingido; nada foi enviado." } as const;
      const answer = withinWindow ? await answerTextMessage(q, input.text) : null;
      const connector = await loadWhatsAppConnector(q, deps.secretKey);
      if (!connector) return { refusal: "WhatsApp oficial não está configurado nesta organização; nada foi enviado." } as const;
      return { permit: gate.permit, connector, answer, template: withinWindow ? null : template, cost, withinWindow } as const;
    });
    if ("suppressed" in prepared) return;
    if ("refusal" in prepared) {
      await withOrg(deps.db, task.organizationId, async (q) => {
        await notifyPanel(q, `Não consegui responder esta mensagem pelo WhatsApp: ${prepared.refusal}`, deps.clock.now());
        await recordOrgEvent(q, "whatsapp_meta_message_failed", { messageId: input.messageId, reason: prepared.refusal }, deps.clock.now());
      });
      return;
    }
    try {
      const sent = await sendWhatsApp(prepared.connector, { to: input.phone, text: prepared.answer?.text ?? "", template: prepared.template ?? undefined, idempotencyKey: input.messageId }, prepared.permit, deps);
      if (sent.messageId === null) throw new Error("WhatsApp oficial não devolveu o identificador da mensagem enviada");
      const messageId = sent.messageId;
      await withOrg(deps.db, task.organizationId, async (q) => {
        await q.exec("insert into whatsapp_meta_messages (organization_id, message_id, phone_e164, direction, body, status, at) values ($1, $2, $3, 'outbound', $4, 'sent', $5) on conflict (message_id) do nothing", [q.organizationId, messageId, input.phone, prepared.answer?.text ?? `[template:${prepared.template?.name ?? "unknown"}]`, deps.clock.now()]);
        await q.exec("insert into usage_ledger (organization_id, call_id, engine, cost_cents, cost_microcents, at, component) values ($1, null, 'whatsapp-meta', ($2::bigint / 1000000)::int, $2, $3, 'whatsapp_meta')", [q.organizationId, prepared.cost, deps.clock.now()]);
        // O agente respondeu sem base: a conversa passa para uma pessoa, com o motivo e a pergunta como resumo.
        if (prepared.answer !== null && !prepared.answer.grounded) {
          await requestHandoff(q, { phone: input.phone, requestedBy: "agent", reason: "O agente não encontrou a resposta na base de conhecimento.", summary: `A pessoa perguntou: "${input.text.slice(0, 600)}". O agente respondeu que vai encaminhar para a equipe.` }, deps.clock.now());
        }
        await recordOrgEvent(q, "whatsapp_meta_message_sent", { messageId, inReplyTo: input.messageId, grounded: prepared.answer?.grounded ?? false, template: prepared.template !== null }, deps.clock.now());
      });
    } catch (error) {
      await withOrg(deps.db, task.organizationId, async (q) => {
        const reason = error instanceof Error ? error.message : String(error);
        await notifyPanel(q, `Não consegui responder esta mensagem pelo WhatsApp: ${reason}`, deps.clock.now());
        await recordOrgEvent(q, "whatsapp_meta_message_failed", { messageId: input.messageId, reason }, deps.clock.now());
      });
      if (prepared.withinWindow) await apologize(task.organizationId, input, deps, prepared.connector);
      throw error;
    }
  },
};

export default routine;
