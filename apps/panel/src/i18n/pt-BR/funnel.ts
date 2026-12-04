const funnel = {
  title: "Funil de oportunidades", lead: "Acompanhe contatos e resultados confirmados pela equipe.",
  from: "Criadas desde", until: "Criadas até", source: "Origem (exata)", export: "Exportar CSV", contacts: "Contatos únicos", enrolled: "Matrículas confirmadas", losses: "Motivos de perda",
  cohort: "Coorte por data de criação. Contagem atual por etapa; alcançaram conta cada oportunidade uma vez por etapa. Conversão: alcançaram esta etapa ÷ alcançaram a anterior. Importações em etapas avançadas podem não ter histórico anterior.",
  count: "Nesta etapa", reached: "Alcançaram", conversion: "Conversão", importTitle: "Importar contatos", csv: "Conteúdo CSV", preview: "Validar prévia", confirm: "Confirmar importação das linhas elegíveis", unit: "Unidade", period: "Período / série", format: "Baixar modelo CSV", importHint: "Até 1.500 linhas. Etapas usam os identificadores do modelo; ultimo_contato usa ISO 8601. Só importe dados de responsáveis com base de contato declarada. Matrículas devem ter confirmação da escola. A importação não envia mensagens nem faz ligações.",
  line: "Linha", status: "Validação", name: "Responsável", stage: "Etapa", reason: "Motivo / justificativa", change: "Alterar etapa", history: "Histórico", reverse: "Reverter última alteração", imported: "Lote confirmado", empty: "Nenhuma oportunidade neste filtro.",
  stages: { new: "Novo", contacted: "Em contato", qualified: "Qualificado", scheduled: "Visita agendada", visited: "Visita realizada", negotiating: "Em negociação", enrolled: "Matriculado", no_response: "Sem resposta", no_show: "Visita não realizada", lost: "Perdido", ineligible: "Não elegível", opt_out: "Opt-out" },
  statuses: { ready: "Elegível", invalid: "Inválida: confira os campos", duplicate_file: "Duplicada no arquivo", duplicate_base: "Já existe na base", opt_out: "Opt-out: proteção será preservada", do_not_call: "Lista de não ligar" },
};
export default funnel;
