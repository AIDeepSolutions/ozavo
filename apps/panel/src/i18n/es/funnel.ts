import type ptBR from "../pt-BR/funnel";
const funnel: typeof ptBR = {
  title: "Embudo de oportunidades", lead: "Acompañe contactos y resultados confirmados por el equipo.",
  from: "Creadas desde", until: "Creadas hasta", source: "Origen (exacto)", campaign: "Campaña (exacta)", unitFilter: "Unidad (exacta)", export: "Exportar CSV", contacts: "Contactos únicos", enrolled: "Matrículas confirmadas", losses: "Motivos de pérdida",
  cohort: "Cohorte por fecha de creación. Recuento actual por etapa; alcanzaron cuenta cada oportunidad una vez por etapa. Conversión: alcanzaron esta etapa ÷ alcanzaron la anterior. Importaciones avanzadas pueden no tener historial previo.",
  count: "En esta etapa", reached: "Alcanzaron", conversion: "Conversión", importTitle: "Importar contactos", csv: "Contenido CSV", preview: "Validar vista previa", confirm: "Confirmar filas elegibles", unit: "Unidad", period: "Período / grado", format: "Descargar modelo CSV", importHint: "Hasta 1.500 filas. Use identificadores del modelo e ISO 8601 para ultimo_contato. Importe solo contactos adultos con base de contacto declarada. Matrículas requieren confirmación de la escuela. Importar no envía mensajes ni hace llamadas.",
  line: "Fila", status: "Validación", name: "Responsable", stage: "Etapa", reason: "Motivo / justificación", change: "Cambiar etapa", history: "Historial", reverse: "Revertir último cambio", imported: "Lote confirmado", empty: "Ninguna oportunidad coincide con los filtros.",
  stages: { new: "Nuevo", contacted: "En contacto", qualified: "Cualificado", scheduled: "Visita programada", visited: "Visita realizada", negotiating: "En negociación", enrolled: "Matriculado", no_response: "Sin respuesta", no_show: "Visita no realizada", lost: "Perdido", ineligible: "No elegible", opt_out: "Opt-out" },
  statuses: { ready: "Elegible", invalid: "Inválida: revise los campos", duplicate_file: "Duplicada en archivo", duplicate_base: "Ya existe en la base", opt_out: "Opt-out: protección conservada", do_not_call: "Lista de no llamar" },
};
export default funnel;
