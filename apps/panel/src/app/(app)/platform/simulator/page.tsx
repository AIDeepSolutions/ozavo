import { isPlatformOrganization, isStaffRole, withOrg } from "@ozavo/core";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { SESSION_COOKIE, findSession, serverDeps } from "../../../../server/context";
import { salesSimulatorAccess } from "../../../../server/sales-simulator-access";
import PlatformSimulator from "./simulator";

export default async function PlatformSimulatorPage() {
  const deps = serverDeps();
  const session = await findSession(deps, (await cookies()).get(SESSION_COOKIE)?.value);
  if (!session) redirect("/login");
  if (!isStaffRole(session.role)) notFound();
  const platform = await withOrg(deps.db, session.organizationId, isPlatformOrganization);
  if (salesSimulatorAccess(session.organizationId, platform) === null) notFound();
  return <PlatformSimulator />;
}
