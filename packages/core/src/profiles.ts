/**
 * Perfis da organização além de dono, administrador e operador (RF-11), e o que cada um pode.
 * Módulo puro (sem banco): o servidor decide com ele e a tela esconde com ele.
 *
 * A regra é negar por padrão: um perfil só passa numa rota que declara uma capacidade que ele tem.
 * Dono, administrador e operador não são regidos por esta matriz: continuam com as regras de cada
 * rota (`configure`, `platform`).
 */
export const STAFF_ROLES = ["owner", "admin", "operator"] as const;
export const PROFILE_ROLES = ["manager", "attendant", "finance", "auditor", "commercial"] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];
export type ProfileRole = (typeof PROFILE_ROLES)[number];

export const CAPABILITIES = [
  "self",
  "notifications",
  "funnel.read",
  "funnel.work",
  "funnel.import",
  "followups.work",
  "approvals.decide",
  "knowledge.read",
  "knowledge.write",
  "billing.read",
  "audit.read",
  "sales.simulate",
  "visits.work",
  "handoff.work",
] as const;
export type Capability = (typeof CAPABILITIES)[number];

export const PROFILE_CAPABILITIES: Readonly<Record<ProfileRole, readonly Capability[]>> = {
  // `visits.work`: visitas e follow-up (RF-03). O gestor aprova os playbooks de recuperação (RF-11).
  manager: ["self", "notifications", "funnel.read", "funnel.work", "funnel.import", "followups.work", "approvals.decide", "knowledge.read", "knowledge.write", "visits.work", "handoff.work"],
  // `handoff.work`: fila de atendimento humano de texto (RF-04); só quem atende e o gestor entram.
  // RF-11: "atendimento gerencia oportunidades e visitas" — opera visitas, não as configura.
  attendant: ["self", "notifications", "funnel.read", "funnel.work", "followups.work", "visits.work", "handoff.work"],
  // `billing.read` do financeiro ainda depende de a organização habilitar (`FINANCE_PROFILE_SETTING`).
  finance: ["self", "billing.read"],
  auditor: ["self", "audit.read"],
  // Parceiro comercial: só o que serve para vender (o simulador de venda). Sem custo nosso, motor de
  // voz, agentes, linha nem nomes de outras pessoas: tudo isso está em rotas que ele não declara.
  commercial: ["self", "sales.simulate"],
};

/** Configuração por organização que libera os dados de cobrança ao perfil financeiro. Ausente vale desligado. */
export const FINANCE_PROFILE_SETTING = "profile.finance_enabled";

export const isStaffRole = (role: string): role is StaffRole => (STAFF_ROLES as readonly string[]).includes(role);

/** Se o papel passa pela porta de perfil. Equipe sempre passa (a rota decide o resto); papel desconhecido nunca. */
export function roleAllows(role: string, capability: Capability | undefined): boolean {
  if (isStaffRole(role)) return true;
  if (capability === undefined || !Object.hasOwn(PROFILE_CAPABILITIES, role)) return false;
  return PROFILE_CAPABILITIES[role as ProfileRole].includes(capability);
}
