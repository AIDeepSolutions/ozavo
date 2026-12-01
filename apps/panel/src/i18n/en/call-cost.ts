import type { CallCostDictionary } from "../pt-BR/call-cost";

const callCost: CallCostDictionary = {
  title: "Cost of this call",
  total: "Total",
  stt: "Transcription (Deepgram)",
  llm: "AI (language model)",
  tts: "Voice ({n} characters)",
  realtime: "Direct voice (AI and voice together)",
  post_call: "AI after the call (summary and outcome)",
  unsplit: "Cost not split (call from before the split)",
  telephony: "Telephony ({time} billed, {rule})",
  telephonyMissing: "Telephony: not provided. Enter the line's rate under Line.",
  rate: "Dollar rate used: R$ {rate}",
  noRate: "Dollar rate not provided: amounts show in dollars only.",
  note: "List prices, not invoice amounts. This is our operating cost, not the price to the customer.",
  ruleMinute: "full minute",
  ruleSecond: "per second",
  rule30: "30+6",
  rule66: "6+6",
  usd: "US$ {value}",
};

export default callCost;
