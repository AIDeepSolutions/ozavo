const callCost = {
  title: "Custo desta chamada",
  total: "Total",
  stt: "Transcrição (Deepgram)",
  llm: "IA (modelo de linguagem)",
  tts: "Voz ({n} caracteres)",
  realtime: "Voz direta (IA e voz juntas)",
  post_call: "IA depois da chamada (resumo e desfecho)",
  unsplit: "Custo não separado (chamada anterior à separação)",
  telephony: "Telefonia ({time} cobrados, {rule})",
  telephonyMissing: "Telefonia: não informada. Informe a tarifa da linha em Linha.",
  rate: "Cotação do dólar usada: R$ {rate}",
  noRate: "Cotação do dólar não informada: os valores aparecem só em dólar.",
  note: "Valores de tabela, não de fatura. É o nosso custo operacional, não o preço ao cliente.",
  ruleMinute: "minuto cheio",
  ruleSecond: "por segundo",
  rule30: "30+6",
  rule66: "6+6",
  usd: "US$ {value}",
};

export type CallCostDictionary = typeof callCost;
export default callCost;
