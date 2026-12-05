import type { Me } from "./types";

/** As telas de cada perfil da escola; a primeira é a de entrada. A API confere tudo de novo. */
export const PROFILE_NAV: Record<string, readonly string[]> = {
  manager: ["funnel", "leads", "campaigns", "followUps", "approvals", "knowledge"],
  attendant: ["funnel", "followUps"],
  finance: ["finops"],
  auditor: ["audit"],
  commercial: ["platformSimulator"],
};

/**
 * Se um perfil da escola vê o item do menu. O simulador só aparece quando o servidor libera
 * (`me.salesSimulator`): um comercial fora da plataforma e da demo receberia 404 na página.
 */
export function profileSeesItem(me: Pick<Me, "role" | "salesSimulator">, key: string): boolean {
  if (!(PROFILE_NAV[me.role] ?? []).includes(key)) return false;
  return key !== "platformSimulator" || me.salesSimulator === true;
}
