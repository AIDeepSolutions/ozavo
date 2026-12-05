import { z } from "zod";
import { agendaBusy, agendaFailureDiagnostic, agendaNotWired, agendaUnavailable } from "../agenda-speech";
import { checkWriteAuthorization } from "../authorization";
import { AgendaLockBusy } from "../connectors/agenda";
import { defineTool } from "../define-tool";
import { agendaAvailability, agendaOf, settingsAgendaDeps, type ToolDeps } from "../deps";

export function createAgendaRemarcar(deps: ToolDeps = {}) {
  return defineTool({
    name: "agenda_remarcar",
    ...agendaAvailability(deps),
    description:
      "Troca o horário de um compromisso que já existe na agenda, depois que a pessoa confirmou o novo dia e a nova hora em voz alta. Use o identificador ATUAL do compromisso: o que agenda_marcar devolveu ou o que o operador informou e, se ele já foi remarcado nesta ligação, o que a última agenda_remarcar devolveu (remarcar pode trocar o identificador, e o anterior deixa de valer). Chame só depois de ler o novo dia e a nova hora e ouvir o sim dela: sem `confirmed: true` nada é alterado. NÃO use para marcar um compromisso novo (use agenda_marcar) nem para desmarcar. NÃO remarque para um horário que já passou.",
    inputSchema: z.object({
      appointment_id: z
        .string()
        .min(1)
        .describe("O identificador atual do compromisso que vai ser remarcado: o de agenda_marcar ou das instruções do agente; depois de uma remarcação nesta ligação, o que agenda_remarcar devolveu."),
      starts_at: z.iso
        .datetime({ offset: true })
        .describe("O novo horário, em ISO 8601 com fuso, exatamente como veio de agenda_horarios_livres."),
      confirmed: z
        .boolean()
        .describe("Só `true` depois de ler o novo dia e a nova hora em voz alta e a pessoa confirmar. Sem isso, nada é alterado."),
    }),
    async run(input, ctx) {
      if (input.confirmed !== true) {
        return {
          ok: false,
          noEffect: true,
          message:
            "Nada foi remarcado: falta a confirmação da pessoa. Leia em voz alta o novo dia e a nova hora, pergunte se pode trocar " +
            "e, só depois do sim dela, chame de novo com confirmed=true.",
        };
      }

      const client = await agendaOf(deps, ctx.q);
      if (!client) return { ok: false, noEffect: true, message: agendaNotWired("o horário não foi remarcado") };

      if (new Date(input.starts_at).getTime() <= ctx.clock.now().getTime()) {
        return {
          ok: false,
          noEffect: true,
          message:
            "Esse horário já passou, e nada foi remarcado. Confira o dia e a hora com a pessoa e consulte de novo os horários livres.",
        };
      }

      if (client.timezone) ctx.conversation?.rememberTimezone(client.timezone);

      const authorization = checkWriteAuthorization(ctx.conversation, { verb: "remarcar", startsAt: input.starts_at, appointmentId: input.appointment_id, now: ctx.clock.now() });
      if (!authorization.ok) return { ok: false, noEffect: true, message: authorization.message ?? "Nada foi remarcado: falta a autorização da pessoa." };

      ctx.say("Um instante, estou remarcando.");
      try {
        const appointment = await client.reschedule({
          appointmentId: input.appointment_id,
          startsAt: input.starts_at,
          callId: ctx.callId,
        });
        // O Cal.com troca o id ao remarcar: o novo passa a ser de quem está na ligação (senão cancelar logo depois seria recusado)
        // e o anterior sai da lista, porque na agenda ele não existe mais.
        const changed = appointment.id !== input.appointment_id;
        ctx.conversation?.replaceAppointment(input.appointment_id, appointment.id);
        return {
          ok: true,
          message:
            "Horário remarcado. Confirme com a pessoa o novo dia e a nova hora e diga que o compromisso anterior foi trocado." +
            (changed
              ? ` O identificador do compromisso mudou: agora é "${appointment.id}". Para cancelar ou remarcar de novo, use este; o anterior não vale mais.`
              : ""),
          data: { appointmentId: appointment.id, startsAt: appointment.startsAt, ...(changed && { previousAppointmentId: input.appointment_id }) },
        };
      } catch (error) {
        if (error instanceof AgendaLockBusy) return { ok: false, message: agendaBusy("remarcado"), diagnostic: agendaFailureDiagnostic(error) };
        return { ok: false, message: agendaUnavailable("o horário não foi remarcado"), diagnostic: agendaFailureDiagnostic(error) };
      }
    },
  });
}

export default createAgendaRemarcar(settingsAgendaDeps());
