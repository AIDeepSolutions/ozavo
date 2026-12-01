import type { CallCostDictionary } from "../pt-BR/call-cost";

const callCost: CallCostDictionary = {
  title: "Costo de esta llamada",
  total: "Total",
  stt: "Transcripción (Deepgram)",
  llm: "IA (modelo de lenguaje)",
  tts: "Voz ({n} caracteres)",
  realtime: "Voz directa (IA y voz juntas)",
  post_call: "IA después de la llamada (resumen y resultado)",
  unsplit: "Costo no separado (llamada anterior a la separación)",
  telephony: "Telefonía ({time} cobrados, {rule})",
  telephonyMissing: "Telefonía: no informada. Informe la tarifa de la línea en Línea.",
  rate: "Cotización del dólar usada: R$ {rate}",
  noRate: "Cotización del dólar no informada: los valores aparecen solo en dólares.",
  note: "Valores de tabla, no de factura. Es nuestro costo operativo, no el precio al cliente.",
  ruleMinute: "minuto completo",
  ruleSecond: "por segundo",
  rule30: "30+6",
  rule66: "6+6",
  usd: "US$ {value}",
};

export default callCost;
