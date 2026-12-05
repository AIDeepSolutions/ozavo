import { humanHandoffOpen } from "./human-handoff";
import { toE164 } from "./phone";
import { realSendEnabled } from "./real-send";
import type { Clock, OrgQuery } from "./types";

/**
 * Portão "pode enviar?" de toda mensagem ativa (hoje, o WhatsApp). Mora no core porque a mesma
 * regra vale para qualquer canal novo: quem pediu para sair não recebe, número na lista de não
 * ligar não recebe, e contato não recebe fora do horário local da organização (RF-15).
 *
 * O envio exige o passe (`SendPermit`) que só este arquivo emite: sem passar por aqui não há como
 * chamar `sendWhatsApp`, e a cerca `whatsapp-send-requires-gate` cobra o resto.
 */
export type SendChannel = "whatsapp";
export type SendRefusalCode = "real_send_disabled" | "opted_out" | "do_not_call" | "outside_window" | "invalid_phone" | "human_attending";

export interface SendPermit {
  /** Organização cujo portão emitiu o passe: o conector que envia tem de ser dela. */
  readonly organizationId: string;
  readonly to: string;
  readonly channel: SendChannel;
  /** `team`: número de alguém da equipe (aviso interno); `contact`: qualquer outro. */
  readonly audience: "team" | "contact";
}
export type SendDecision = { allowed: true; permit: SendPermit } | { allowed: false; code: SendRefusalCode; message: string };

/**
 * Passes emitidos por este processo e ainda não usados. Objeto montado à mão não está aqui e não
 * envia. O passe é de uso único: o envio o tira daqui, então ele não vale para repetir a mensagem
 * nem para um segundo destino, e uma repetição legítima volta ao portão (opt-out novo vale).
 */
const issued = new WeakSet<SendPermit>();

/** Padrão das colunas de `outbound_policy`, para a organização que nunca salvou a política. */
const DEFAULT_WINDOW = { window_start: "09:00:00", window_end: "20:00:00", timezone: "America/Sao_Paulo" };

const minutesOf = (time: string): number => {
  const [hours = "0", minutes = "0"] = time.split(":");
  return Number(hours) * 60 + Number(minutes);
};

/** Minutos desde a meia-noite no fuso dado. Nunca o fuso da máquina. */
export function localMinutes(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", hour: "2-digit", minute: "2-digit" }).formatToParts(at);
  const part = (type: string): number => Number(parts.find((candidate) => candidate.type === type)?.value ?? 0);
  return part("hour") * 60 + part("minute");
}

/** `at` cai na janela `start`–`end` (HH:MM[:SS]) do fuso? Janela que atravessa a meia-noite vale nas duas pontas. */
export function isWithinLocalWindow(at: Date, start: string, end: string, timeZone: string): boolean {
  const minute = localMinutes(at, timeZone);
  const from = minutesOf(start);
  const to = minutesOf(end);
  return from <= to ? minute >= from && minute < to : minute >= from || minute < to;
}

/** Telefone só com o DDI e os dois últimos dígitos, para log e motivo gravado. */
export function maskPhone(e164: string): string {
  return e164.length <= 6 ? "***" : `${e164.slice(0, 3)}***${e164.slice(-2)}`;
}

const refuse = (code: SendRefusalCode, message: string): SendDecision => ({ allowed: false, code, message });

/**
 * Decide se uma mensagem ativa pode sair para `phone` agora. Opt-out e lista de não ligar valem
 * para todo número, até o da equipe: quem pediu para não receber não recebe. A janela de horário
 * vale só para contato; aviso interno para a equipe (aprovação, chamada encerrada, follow-up)
 * sai a qualquer hora, porque é a equipe que pediu para ser avisada.
 *
 * O motivo nunca leva o telefone inteiro nem o texto da mensagem.
 */
export async function checkSendAllowed(q: OrgQuery, phone: string, channel: SendChannel, clock: Clock, options: { inboundResponse?: boolean; /** Fila simulada que não envia nada: avalia as demais regras sem exigir a chave de envio real. */ simulated?: boolean } = {}): Promise<SendDecision> {
  // Chave "envio real" da escola (padrão desligada): sem ela, nenhum canal envia, em qualquer fluxo que passe por aqui.
  if (!options.simulated && !(await realSendEnabled(q))) return refuse("real_send_disabled", "Real sending is turned off for this organization; nothing was sent.");
  const to = toE164(phone);
  if (to === null) return refuse("invalid_phone", "The destination is not a valid phone number; nothing was sent.");
  const masked = maskPhone(to);

  // Atendimento humano em curso (RF-04): nada automático sai, nem resposta de agente nem aviso de campanha.
  if (await humanHandoffOpen(q, to)) return refuse("human_attending", `${masked} is being attended by a person; automatic messages are suspended and nothing was sent.`);

  const optedOut = await q.one("select 1 as hit from funnel_contacts where organization_id = $1 and phone_e164 = $2 and opted_out", [q.organizationId, to]);
  if (optedOut) return refuse("opted_out", `${masked} opted out of messages; nothing was sent.`);

  const blocked = await q.one("select 1 as hit from do_not_call where organization_id = $1 and e164 = $2", [q.organizationId, to]);
  if (blocked) return refuse("do_not_call", `${masked} is on the do-not-contact list; nothing was sent.`);

  const users = await q.many<{ whatsapp_e164: string }>(
    "select whatsapp_e164 from users where organization_id = $1 and whatsapp_e164 is not null and disabled_at is null",
    [q.organizationId],
  );
  const audience = users.some((user) => toE164(user.whatsapp_e164) === to) ? "team" : "contact";

  if (audience === "contact" && !options.inboundResponse) {
    const policy = (await q.one<{ window_start: string; window_end: string; timezone: string }>(
      "select window_start::text, window_end::text, timezone from outbound_policy where organization_id = $1",
      [q.organizationId],
    )) ?? DEFAULT_WINDOW;
    if (!isWithinLocalWindow(clock.now(), policy.window_start, policy.window_end, policy.timezone)) {
      return refuse("outside_window", `Messages to contacts are allowed from ${policy.window_start.slice(0, 5)} to ${policy.window_end.slice(0, 5)} (${policy.timezone}); nothing was sent.`);
    }
  }

  const permit: SendPermit = Object.freeze({ organizationId: q.organizationId, to, channel, audience });
  issued.add(permit);
  return { allowed: true, permit };
}

function verifyPermit(permit: SendPermit, channel: SendChannel, organizationId: string, phone: string | null): void {
  if (!issued.has(permit)) throw new Error("Send refused: the permit was not issued by checkSendAllowed, or was already used");
  if (permit.channel !== channel) throw new Error("Send refused: the permit is for another channel or destination");
  if (permit.organizationId !== organizationId) throw new Error("Send refused: the permit is for another organization");
  if (phone !== null && permit.to !== toE164(phone)) throw new Error("Send refused: the permit is for another channel or destination");
}

/** Confere, sem gastar, que o passe é deste portão, do canal, da organização e do destino da mensagem. */
export function assertSendPermit(permit: SendPermit, channel: SendChannel, phone: string, organizationId: string): void {
  verifyPermit(permit, channel, organizationId, phone);
}

/**
 * Confere e gasta o passe, no ponto em que a mensagem sai de fato. `phone` é omitido só onde o
 * destino já virou o endereço canônico do conector (`chatId` do WAHA), conferido antes por `assertSendPermit`.
 */
export function consumeSendPermit(permit: SendPermit, channel: SendChannel, organizationId: string, phone: string | null = null): void {
  verifyPermit(permit, channel, organizationId, phone);
  issued.delete(permit);
}
