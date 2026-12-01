const callCost = {
  totalUnknown: "Não informado: faltam parcelas ou cotação",
  notInformed: "Não informado",
  fixedFinal: "Telefonia fixa: mensalidade rateada no mês",
  fixedProvisional: "Telefonia fixa: mensalidade rateada (provisório no mês)",
  title: "Custo desta chamada",
  total: "Total",
  stt: "Transcrição (Deepgram)",
  llm: "IA (modelo de linguagem)",
  tts: "Voz ({n} caracteres)",
  realtime: "Voz direta (IA e voz juntas)",
  post_call: "IA depois da chamada (resumo e desfecho)",
  unsplit: "Custo não separado (chamada anterior à separação)",
  telephony: "Telefonia variável ({time} cobrados, {rule})",
  telephonyMissing: "Telefonia variável não calculada.",
  rate: "Cotação do dólar usada: R$ {rate}",
  noRate: "Cotação do dólar não informada: os valores aparecem só em dólar.",
  note: "Valores de tabela, não de fatura. A mensalidade é dividida pelas chamadas telefônicas atendidas e encerradas do número no mês UTC, pela configuração atual. No mês em andamento, muda a cada chamada. A mensalidade não é somada de novo no FinOps. É o nosso custo operacional, não o preço ao cliente.",
  ruleMinute: "minuto cheio",
  ruleSecond: "por segundo",
  rule30: "30+6",
  rule66: "6+6",
  usd: "US$ {value}",
};

export type CallCostDictionary = typeof callCost;
export default callCost;
