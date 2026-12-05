import type { Me, Role } from "./types";

/**
 * Quem vê e quem opera a cobrança. É o único lugar que decide, para o menu, a tela e as rotas.
 * Negar por padrão: só os papéis listados passam; papel novo fica de fora até entrar aqui.
 *
 * Ver (RF-11): dono, administrador e o financeiro. O financeiro ainda depende de a organização
 * habilitar o perfil (`profile.finance_enabled`): o servidor confere em `handle`, e a tela pelo
 * `me.financeEnabled` que o servidor calcula.
 * Operar (ligar, regras, importar, prévia que abre tarefas e registros): só dono e administrador.
 */
const VIEWERS: readonly Role[] = ["owner", "admin", "finance"];
const OPERATORS: readonly Role[] = ["owner", "admin"];

export const canViewCollection = (role: Role | undefined): boolean => role !== undefined && VIEWERS.includes(role);
export const canOperateCollection = (role: Role | undefined): boolean => role !== undefined && OPERATORS.includes(role);

/** Para o menu e a tela: o financeiro só vê com o perfil habilitado na organização. */
export function seesCollection(me: Pick<Me, "role" | "financeEnabled"> | null | undefined): boolean {
  if (!me || !canViewCollection(me.role)) return false;
  return me.role !== "finance" || me.financeEnabled === true;
}
