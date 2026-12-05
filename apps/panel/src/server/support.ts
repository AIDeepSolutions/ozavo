import type { ServerDeps } from "./context";

/** Guarda a sessão da plataforma enquanto a de suporte está em uso: é para onde "sair" volta. */
export const RETURN_COOKIE = "oz_platform_return";

/** Mesmo formato do cookie de sessão, com o prazo da sessão de suporte (`seconds`; 0 apaga). */
export function supportCookie(name: string, token: string, deps: ServerDeps, seconds: number): string {
  const secure = deps.publicUrl.startsWith("https:") ? "; Secure" : "";
  return `${name}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token === "" ? 0 : seconds}${secure}`;
}
