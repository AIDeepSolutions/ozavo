import type { AuditDictionary } from "../pt-BR/audit";

const audit: AuditDictionary = {
  title: "Event trail",
  lead: "The latest events of this organization, read only.",
  empty: "No events recorded.",
  when: "When",
  source: "Source",
  kind: "Event",
  actor: "Who",
  system: "system",
  sources: {
    organization: "Organization",
    funnel: "Funnel",
    call: "Call",
  },
};

export default audit;
