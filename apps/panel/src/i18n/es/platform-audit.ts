import type ptBR from "../pt-BR/platform-audit";

const platformAudit: typeof ptBR = {
  title: "Registro de la plataforma",
  lead: "Cada acción de un administrador de la plataforma: quién la hizo, qué, en qué empresa y cuándo. La empresa afectada guarda el mismo registro en su historial. Solo el dueño o un administrador de la plataforma ve esta pantalla.",
  filter: "Empresa",
  allTenants: "Todas las empresas",
  empty: "Ninguna acción registrada.",
  when: "Cuándo",
  who: "Quién",
  what: "Qué",
  where: "Empresa",
  platformItself: "La propia plataforma",
  removedUser: "Persona que dejó el equipo",
  limitNote: "Muestra las 200 acciones más recientes.",
  kinds: {
    tenant_provisioned: "Creó la empresa",
    tenant_status_changed: "Cambió la situación a {status}",
    tenant_owner_invite_renewed: "Renovó la invitación de dueño",
    tenant_plan_changed: "Cambió el plan de la empresa",
    tenant_rcd_changed: "Cambió la identidad RCD",
    plan_changed: "Cambió el plan de la plataforma",
    operation_settings_changed: "Cambió los límites de operación",
    real_send_changed: "Cambió el envío real",
    collection_real_changed: "Cambió la llave Recupera real",
    collection_charge_created: "Generó un cobro de Recupera (sandbox)",
    collection_charge_reconciled: "Concilió un pago de Recupera (sandbox)",
    survey_lifecycle_changed: "Cambió el ciclo de vida de la encuesta",
    asaas_config_changed: "Cambió la configuración de Asaas",
    asaas_events_retried: "Reenvió los eventos de Asaas",
    other: "Registro {kind}",
  },
  status: { active: "activa", suspended: "suspendida", cancelled: "cancelada" },
};

export default platformAudit;
