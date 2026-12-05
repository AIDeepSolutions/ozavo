import type { Role } from "./types";

/**
 * Quem vê e opera visitas e follow-up (RF-03, modo teste): dono, administrador, gestor (RF-11: o
 * gestor aprova os playbooks de recuperação) e atendimento (RF-11: "atendimento gerencia
 * oportunidades e visitas"). Lista de inclusão: todo outro papel fica de fora. Ligar,
 * desligar e mudar o horário do lembrete é só de dono e administrador (`canConfigureVisits`). É o
 * único lugar que decide, para o menu, a tela e as rotas.
 */
const OPERATE: readonly Role[] = ["owner", "admin", "manager", "attendant"];
const CONFIGURE: readonly Role[] = ["owner", "admin"];
export const canUseVisits = (role: Role | undefined): boolean => role !== undefined && OPERATE.includes(role);
export const canConfigureVisits = (role: Role | undefined): boolean => role !== undefined && CONFIGURE.includes(role);
