import type { Role } from "./types";

/**
 * Quem usa a pesquisa de satisfação e as tarefas de retenção (RF-07). Ver e tratar a tarefa humana:
 * dono, administrador e gestor da escola (RF-11). Operar (configurar, criar, lançar, encerrar, registrar
 * resposta e feedback): dono e administrador. Lista de inclusão: papel novo fica de fora até alguém
 * decidir. Único lugar que decide, para as rotas.
 */
export const canSeeSurveys = (role: Role | undefined): boolean => role === "owner" || role === "admin" || role === "manager";
export const canOperateSurveys = (role: Role | undefined): boolean => role === "owner" || role === "admin";
export const canHandleRetentionTasks = (role: Role | undefined): boolean => role === "owner" || role === "admin" || role === "manager";
