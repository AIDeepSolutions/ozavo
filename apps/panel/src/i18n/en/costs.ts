import type { CostsDictionary } from "../pt-BR/costs";

const costs: CostsDictionary = {
  title: "Costs",
  lead: "How much the agents spent with the voice providers.",
  period: "Period",
  lastDays: "Last {n} days",
  total: "Total in the period",
  estimate: "The amounts are an estimate, computed from each provider's public price on the date shown. The amount that counts is the one on the provider's invoice.",
  empty: "No cost recorded in this period. It shows up here when a call on a paid voice engine ends.",
  byDay: "By day",
  byAgent: "By agent",
  byEngine: "By voice engine",
  calls: "Calls: {n}",
  minutes: "{n} min",
  priceChecked: "Price checked on {date}",
  priceSource: "Price source",
  byComponent: "By component",
  telephonyTitle: "Telephony (in reais, for the calls of the period)",
  telephonyMissing: "Not provided: no call in the period has a telephony rate.",
  telephonyUnrated: "{n} calls without a recorded variable cost were excluded.",
  stt: "Transcription",
  llm: "AI",
  tts: "Voice",
  realtime: "Direct voice",
  post_call: "AI after the call",
  unsplit: "Not split (before the split)",
  deletedAgent: "Deleted agent",
};

export default costs;
