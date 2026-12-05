import type { Role } from "./types";

/**
 * Quem usa as campanhas (RF-06). Ver: dono, administrador e gestor da escola. Operar (configurar,
 * criar, prévia, agendar, pausar, opt-out, simular retorno): dono e administrador. Aprovar: dono,
 * administrador e gestor ("gestor da escola ... aprova campanhas", RF-11). Lista de inclusão: papel
 * novo fica de fora até alguém decidir. Único lugar que decide, para menu, tela e rotas.
 */
export const canSeeCampaigns = (role: Role | undefined): boolean => role === "owner" || role === "admin" || role === "manager";
export const canOperateCampaigns = (role: Role | undefined): boolean => role === "owner" || role === "admin";
export const canApproveCampaigns = (role: Role | undefined): boolean => role === "owner" || role === "admin" || role === "manager";
