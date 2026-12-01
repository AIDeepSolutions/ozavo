import type { CallCostDictionary } from "../pt-BR/call-cost";

const callCost: CallCostDictionary = {
  totalUnknown: "Not informed: missing costs or exchange rate",
  notInformed: "Not informed",
  fixedFinal: "Fixed telephony: monthly fee allocation",
  fixedProvisional: "Fixed telephony: allocated monthly fee (provisional)",
  title: "Cost of this call",
  total: "Total",
  stt: "Transcription (Deepgram)",
  llm: "AI (language model)",
  tts: "Voice ({n} characters)",
  realtime: "Direct voice (AI and voice together)",
  post_call: "AI after the call (summary and outcome)",
  unsplit: "Cost not split (call from before the split)",
  telephony: "Variable telephony ({time} billed, {rule})",
  telephonyMissing: "Variable telephony not calculated.",
  rate: "Dollar rate used: R$ {rate}",
  noRate: "Dollar rate not provided: amounts show in dollars only.",
  note: "List prices, not invoices. Monthly fee divided among answered, ended phone calls on this number in the UTC month, using current settings. Changes with each call during the month. The monthly fee is not added again in FinOps. This is our operating cost, not the customer price.",
  ruleMinute: "full minute",
  ruleSecond: "per second",
  rule30: "30+6",
  rule66: "6+6",
  usd: "US$ {value}",
};

export default callCost;
