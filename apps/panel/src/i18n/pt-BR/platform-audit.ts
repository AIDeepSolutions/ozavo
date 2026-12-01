const platformAudit = {
  title: "Trilha da plataforma",
  lead: "Cada ação de administrador da plataforma: quem fez, o quê, em qual empresa e quando. A empresa afetada guarda o mesmo registro no histórico dela. Só dono ou administrador da plataforma vê esta tela.",
  filter: "Empresa",
  allTenants: "Todas as empresas",
  empty: "Nenhuma ação registrada.",
  when: "Quando",
  who: "Quem",
  what: "O quê",
  where: "Empresa",
  platformItself: "A própria plataforma",
  removedUser: "Pessoa que saiu da equipe",
  limitNote: "Mostra as 200 ações mais recentes.",
  kinds: {
    tenant_provisioned: "Criou a empresa",
    tenant_status_changed: "Mudou a situação para {status}",
    tenant_owner_invite_renewed: "Renovou o convite de dono",
    tenant_plan_changed: "Trocou o plano da empresa",
    tenant_rcd_changed: "Alterou a identidade RCD",
    plan_changed: "Trocou o plano da plataforma",
    operation_settings_changed: "Alterou os limites de operação",
    asaas_config_changed: "Alterou a configuração do Asaas",
    asaas_events_retried: "Reenviou os eventos do Asaas",
    other: "Registro {kind}",
  },
  status: { active: "ativa", suspended: "suspensa", cancelled: "cancelada" },
};

export default platformAudit;
