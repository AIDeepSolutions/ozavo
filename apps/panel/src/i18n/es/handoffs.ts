import type { HandoffsDictionary } from "../pt-BR/handoffs";

const handoffs: HandoffsDictionary = {
  title: "Atención humana",
  lead: "Conversaciones de texto que el agente pasó a una persona. Mientras una conversación está aquí, esperando o en atención, nada automático sale a ese teléfono: ni respuesta del agente ni campaña. Al devolverla, la automatización vuelve.",
  views: { open: "Abiertas", mine: "Conmigo", closed: "Devueltas" },
  empty: { open: "Ninguna conversación espera a una persona.", mine: "No estás atendiendo ninguna conversación.", closed: "Aún no hay conversaciones devueltas." },
  emptyBody: "Cuando el agente de texto no sepa responder, la conversación aparece aquí con el motivo y un resumen.",
  status: { waiting: "Esperando", attending: "En atención", closed: "Devuelta" },
  requestedBy: { agent: "Pedido del agente", contact: "Pedido de quien escribió", staff: "Pedido del equipo" },
  reason: "Motivo",
  summary: "Resumen",
  phone: "Teléfono",
  attendant: "Atiende",
  since: "En la cola desde",
  assume: "Asumir la conversación",
  release: "Devolver al agente",
  releaseNote: "Nota al devolver (opcional)",
  releaseNoteHint: "Una frase para el equipo. Ejemplo: Matrícula acordada para el lunes.",
  confirmRelease: "Devolver y retomar la automatización",
  keepIt: "Volver",
  automationOff: "Automatización suspendida para este teléfono.",
  automationOn: "Automatización retomada.",
  notYours: "Esta conversación está con otra persona. Solo ella o un gestor puede devolverla.",
  closedBy: "Devuelta por {name} el {when}",
  history: "Historial",
  event: { human_handoff_requested: "Entró en la cola", human_handoff_assumed: "Asumida", human_handoff_released: "Devuelta al agente" },
  anonymous: "el sistema",
};

export default handoffs;
