import type ptBR from "../pt-BR/visits";

const visits: typeof ptBR = {
  title: "Visitas", lead: "Visitas agendadas, asistencia y matrícula informadas por la escuela, y el seguimiento que se haría.",
  disclaimer: "Modo de prueba con datos ficticios: ningún mensaje, llamada o correo sale de aquí. La cola de abajo muestra qué se enviaría, cuándo y por qué.",
  noAccess: "Solo el dueño, el administrador, el gestor o la atención usa las visitas.",
  offTitle: "Módulo apagado en esta empresa", offHint: "Enciéndalo para registrar visitas y ver la cola simulada. Solo el dueño o el administrador lo enciende.",
  enable: "Encender visitas (modo de prueba)", disable: "Apagar visitas",
  settingsTitle: "Recordatorio", reminderHours: "Enviar el recordatorio cuántas horas antes de la visita", save: "Guardar",
  newTitle: "Registrar visita agendada", newHint: "Nombre del responsable adulto y teléfono. Nada sobre el alumno. Si el teléfono tiene una oportunidad abierta en el embudo, la visita se vincula a ella.",
  guardianName: "Responsable", phone: "Teléfono", startsAt: "Día y hora", appointmentRef: "ID en la agenda (opcional)", create: "Registrar",
  listTitle: "Visitas", empty: "Ninguna visita registrada.", funnelLinked: "vinculada al embudo",
  report: "Informar", reschedule: "Nuevo horario", rescheduleButton: "Reprogramar",
  statuses: { scheduled: "Agendada", confirmed: "Confirmada por el responsable", attended: "Asistió", no_show: "No asistió", enrolled: "Se matriculó", declined: "Rechazó", negotiating: "Negociación con el equipo", human_task: "Tarea para el equipo", closed: "Cerrada", canceled: "Cancelada" },
  queueTitle: "Cola simulada", queueHint: "Nada aquí se envía. Cuando llega la hora, el ítem pasa a \"se enviaría\".", queueEmpty: "Nada en la cola.",
  when: "Cuándo", kind: "Qué", reason: "Por qué", state: "Situación", text: "Texto que se enviaría",
  kinds: { confirmation: "Confirmación de la visita", reminder: "Recordatorio", no_show_invite: "Invitación a un nuevo horario", post_visit_objection: "Pregunta posvisita", human_task: "Tarea para el equipo" },
  reasons: { scheduled: "Visita agendada", rescheduled: "Visita reprogramada", reminder_window: "Horas antes de la visita, como se configuró", no_show: "Inasistencia confirmada por la escuela", attended: "Asistió y aún no se matriculó", negotiating: "Pidió negociar: sigue con una persona", human_task: "Necesita una persona" },
  states: { pending: "Esperando la hora", simulated: "Se enviaría (simulado)", blocked: "Bloqueado: pidió no ser contactado", canceled: "Cancelado: la visita cambió antes" },
  messages: {
    confirmation: "Hola, {name}. Su visita a la escuela está agendada para {date}. ¿Puede confirmar si vendrá? Si lo necesita, elegimos otro horario.",
    reminder: "Hola, {name}. Le recordamos su visita a la escuela el {date}. ¿Podemos contar con usted? Si lo necesita, elegimos otro horario.",
    no_show_invite: "Hola, {name}. Lo extrañamos en la visita del {date}. ¿Quiere elegir un nuevo horario?",
    post_visit_objection: "Hola, {name}. Gracias por la visita. ¿Quedó alguna duda o algo que impida la matrícula? Podemos ayudar con el próximo paso.",
    human_task: "Interno, no se envía al responsable: alguien del equipo debe asumir esta visita.",
  },
  errors: {
    module_disabled: "El módulo está apagado en esta empresa.", invalid_transition: "Esa situación no vale a partir de la actual.",
    visit_not_started: "Asistencia y matrícula solo después del horario de la visita.", starts_in_the_past: "El nuevo horario ya pasó.",
    idempotency_conflict: "Esta clave de pedido ya se usó para otro pedido.", guardian_required: "Informe el responsable y el teléfono.",
    opportunity_not_found: "Oportunidad no encontrada.", opportunity_phone_mismatch: "El teléfono no es el de la oportunidad.", not_found: "Visita no encontrada.",
  },
};
export default visits;
