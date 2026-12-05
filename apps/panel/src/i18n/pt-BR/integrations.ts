const integrations = { title: "Exceções de integração", lead: "Falhas que precisam de revisão, com motivo e tentativas.", empty: "Nenhuma exceção aberta.", reason: "Motivo", attempts: "Tentativas", checked: "conferidos", divergences: "divergências", reprocess: "Reprocessar", discard: "Descartar", discardReason: "Motivo do descarte", reports: "Reconciliações recentes", queued: "Na fila para reprocessar", open: "Aberta", discarded: "Descartada", disabled: "A integração está desligada para esta escola." };
export default integrations;
export type IntegrationsDictionary = typeof integrations;
