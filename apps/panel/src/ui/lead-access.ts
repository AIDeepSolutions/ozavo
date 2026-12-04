import type { Role } from "./types";

/**
 * Quem vê a captura de leads (RF-02): dono, administrador e gestor da escola (RF-11). Quem opera
 * (liga, configura, reprocessa, fecha item da fila simulada): só dono e administrador. Lista de
 * inclusão: papel novo fica de fora até alguém decidir. Único lugar que decide, para menu, tela e rotas.
 */
export const canSeeLeads = (role: Role | undefined): boolean => role === "owner" || role === "admin" || role === "manager";
export const canOperateLeads = (role: Role | undefined): boolean => role === "owner" || role === "admin";
