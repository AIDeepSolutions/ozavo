import { PLAN_CATALOG, RECOVERY_ADDON, schoolPlanCatalog, getMessageUsage, getPeriodUsage, getPlanSubscription, getSeatUsage, isPlatformOrganization, localDay, planSubscriptionInput, setPlanSubscription } from "@ozavo/core";
import { handle } from "../../../../../server/context";

/**
 * O plano da organização (`null` sem plano) e o catálogo, para a tela mostrar preço e franquia.
 * `platform` diz se quem pede pode gravar: organização da plataforma e papel de plataforma `admin`
 * (MT-15). A tela de uma empresa cliente, ou de quem não tem o papel, fica só de leitura.
 */
export const GET = handle({ capability: "billing.read" }, async ({ q, session, deps }) => ({
  subscription: await getPlanSubscription(q),
  catalog: PLAN_CATALOG,
  school: { catalog: await schoolPlanCatalog(deps.db), recoveryAddon: RECOVERY_ADDON },
  seats: await getSeatUsage(q, deps.clock.now()),
  consumedSeconds: (await getPeriodUsage(q, deps.clock.now()))?.consumedSeconds ?? 0,
  messageUsage: await getMessageUsage(q, deps.clock.now()),
  platform: session.platformRole === "admin" && (await isPlatformOrganization(q)),
}));

/** Só a plataforma: o plano de uma empresa cliente chega pelo provisionamento (`/tenants/provision`). */
export const PUT = handle({ body: planSubscriptionInput, platform: true }, async ({ q, body, deps, session }) => {
  const now = deps.clock.now();
  const { day } = await localDay(q, now);
  return { subscription: await setPlanSubscription(q, body, now, day, session.userId), catalog: PLAN_CATALOG, platform: true };
});
