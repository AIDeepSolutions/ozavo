import type { Role } from "./types";

/**
 * Quem vê e opera a cobrança: dono e administrador. É o único lugar que decide, para o menu, a tela
 * e as rotas. O perfil financeiro, quando existir, entra aqui.
 */
export const canUseCollection = (role: Role | undefined): boolean => role === "owner" || role === "admin";
