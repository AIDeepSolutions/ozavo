import type ptBR from "../pt-BR/platform-audit";

const platformAudit: typeof ptBR = {
  title: "Platform audit trail",
  lead: "Every action taken by a platform administrator: who did it, what, on which company and when. The affected company keeps the same record in its own history. Only platform owners or admins see this screen.",
  filter: "Company",
  allTenants: "All companies",
  empty: "No actions recorded.",
  when: "When",
  who: "Who",
  what: "What",
  where: "Company",
  platformItself: "The platform itself",
  removedUser: "Person who left the team",
  limitNote: "Shows the 200 most recent actions.",
  kinds: {
    tenant_provisioned: "Created the company",
    tenant_status_changed: "Changed the status to {status}",
    tenant_owner_invite_renewed: "Renewed the owner invite",
    tenant_plan_changed: "Changed the company plan",
    tenant_rcd_changed: "Changed the RCD identity",
    plan_changed: "Changed the platform plan",
    operation_settings_changed: "Changed the operation limits",
    real_send_changed: "Changed real sending",
    collection_real_changed: "Changed the Recovery real-mode key",
    collection_charge_created: "Created a Recovery charge (sandbox)",
    collection_charge_reconciled: "Reconciled a Recovery payment (sandbox)",
    survey_lifecycle_changed: "Changed the survey lifecycle",
    asaas_config_changed: "Changed the Asaas settings",
    asaas_events_retried: "Retried the Asaas events",
    other: "Record {kind}",
  },
  status: { active: "active", suspended: "suspended", cancelled: "cancelled" },
};

export default platformAudit;
