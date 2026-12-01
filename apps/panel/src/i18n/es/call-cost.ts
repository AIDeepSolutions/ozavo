import type { CallCostDictionary } from "../pt-BR/call-cost";

const callCost: CallCostDictionary = {
  totalUnknown: "No informado: faltan costos o tipo de cambio",
  notInformed: "No informado",
  fixedFinal: "Telefonía fija: mensualidad prorrateada del mes",
  fixedProvisional: "Telefonía fija: mensualidad prorrateada (provisional)",
  title: "Costo de esta llamada",
  total: "Total",
  stt: "Transcripción (Deepgram)",
  llm: "IA (modelo de lenguaje)",
  tts: "Voz ({n} caracteres)",
  realtime: "Voz directa (IA y voz juntas)",
  post_call: "IA después de la llamada (resumen y resultado)",
  unsplit: "Costo no separado (llamada anterior a la separación)",
  telephony: "Telefonía variable ({time} cobrados, {rule})",
  telephonyMissing: "Telefonía variable no calculada.",
  rate: "Cotización del dólar usada: R$ {rate}",
  noRate: "Cotización del dólar no informada: los valores aparecen solo en dólares.",
  note: "Precios de lista, no facturas. Mensualidad dividida entre llamadas telefónicas atendidas y terminadas del número en el mes UTC, con la configuración actual. Cambia con cada llamada durante el mes. No se suma otra vez la mensualidad en FinOps. Es nuestro costo operativo, no el precio al cliente.",
  ruleMinute: "minuto completo",
  ruleSecond: "por segundo",
  rule30: "30+6",
  rule66: "6+6",
  usd: "US$ {value}",
};

export default callCost;
