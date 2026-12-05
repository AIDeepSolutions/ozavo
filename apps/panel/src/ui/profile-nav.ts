import { seesCollection } from "./collection-access";
import type { Me } from "./types";

/** As telas de cada perfil da escola; a primeira é a de entrada. A API confere tudo de novo. */
export const PROFILE_NAV: Record<string, readonly string[]> = {
  manager: ["funnel", "leads", "campaigns", "visits", "surveys", "followUps", "handoffs", "approvals", "knowledge"],
  attendant: ["funnel", "visits", "followUps", "handoffs"],
  finance: ["finops", "collection"],
  auditor: ["audit"],
  commercial: ["platformSimulator"],
};

/**
 * Se um perfil da escola vê o item do menu. O simulador só aparece quando o servidor libera
 * (`me.salesSimulator`): um comercial fora da plataforma e da demo receberia 404 na página. Pelo
 * mesmo motivo o financeiro só vê as telas dele (FinOps e cobrança) com `me.financeEnabled`: sem
 * o perfil habilitado na organização, as rotas das duas respondem 403 `profile_disabled`.
 */
export function profileSeesItem(me: Pick<Me, "role" | "salesSimulator" | "financeEnabled">, key: string): boolean {
  if (!(PROFILE_NAV[me.role] ?? []).includes(key)) return false;
  if (me.role === "finance" && me.financeEnabled !== true) return false;
  // A cobrança do financeiro só com o perfil habilitado: sem isso a rota responde 403.
  if (key === "collection") return seesCollection(me);
  return key !== "platformSimulator" || me.salesSimulator === true;
}
