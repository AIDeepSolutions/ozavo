import type { CostsDictionary } from "../pt-BR/costs";

const costs: CostsDictionary = {
  title: "Costos",
  lead: "Cuánto gastaron los agentes con los proveedores de voz.",
  period: "Período",
  lastDays: "Últimos {n} días",
  total: "Total en el período",
  estimate: "Los valores son una estimación, calculada con el precio público de cada proveedor en la fecha indicada. El valor que vale es el de la factura del proveedor.",
  empty: "Ningún costo registrado en este período. Aparece aquí cuando termina una llamada con motor de voz pago.",
  byDay: "Por día",
  byAgent: "Por agente",
  byEngine: "Por motor de voz",
  calls: "Llamadas: {n}",
  minutes: "{n} min",
  priceChecked: "Precio revisado el {date}",
  priceSource: "Fuente del precio",
  byComponent: "Por componente",
  telephonyTitle: "Telefonía (en reales, de las llamadas del período)",
  telephonyMissing: "No informada: ninguna llamada del período tiene tarifa de telefonía.",
  telephonyUnrated: "{n} llamadas sin costo variable registrado quedaron fuera.",
  stt: "Transcripción",
  llm: "IA",
  tts: "Voz",
  realtime: "Voz directa",
  post_call: "IA después de la llamada",
  unsplit: "No separado (antes de la separación)",
  deletedAgent: "Agente borrado",
};

export default costs;
