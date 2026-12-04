const audit = {
  title: "Trilha de eventos",
  lead: "Os últimos eventos desta organização, só para leitura.",
  empty: "Nenhum evento registrado.",
  when: "Quando",
  source: "Origem",
  kind: "Evento",
  actor: "Quem",
  system: "sistema",
  sources: {
    organization: "Organização",
    funnel: "Funil",
    call: "Chamada",
  },
};

export default audit;
export type AuditDictionary = typeof audit;
