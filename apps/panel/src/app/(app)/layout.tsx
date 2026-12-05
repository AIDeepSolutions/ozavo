import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { isPlatformOrganization, withOrg } from "@ozavo/core";
import type { ReactNode } from "react";
import { THEME_COOKIE } from "../../i18n/locales";
import { SESSION_COOKIE, financeProfileEnabled, findSession, serverDeps } from "../../server/context";
import { salesSimulatorAccess } from "../../server/sales-simulator-access";
import { LiveProvider } from "../../ui/live";
import { Shell } from "../../ui/shell";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const jar = await cookies();
  const session = await findSession(serverDeps(), jar.get(SESSION_COOKIE)?.value);
  if (!session) redirect("/login");
  // Só decide o que a lateral oferece; cada rota da área de plataforma confere de novo. Sem papel
  // de plataforma (MT-15), a área não aparece nem para o dono da organização da plataforma.
  const platformOrganization = await withOrg(serverDeps().db, session.organizationId, isPlatformOrganization);
  const platform = session.platformRole !== null && platformOrganization;
  // Só o financeiro depende da habilitação; a rota de cobrança confere de novo em `handle`.
  const financeEnabled = session.role === "finance" ? await withOrg(serverDeps().db, session.organizationId, financeProfileEnabled) : undefined;
  const theme = jar.get(THEME_COOKIE)?.value;
  return (
    <LiveProvider>
      <Shell me={{ name: session.name, email: session.email, role: session.role, platform, salesSimulator: salesSimulatorAccess(session.organizationId, platformOrganization) !== null, financeEnabled, support: session.support ? { organizationName: session.support.organizationName, expiresAt: session.support.expiresAt.toISOString() } : undefined }} theme={theme === "light" || theme === "dark" ? theme : undefined}>
        {children}
      </Shell>
    </LiveProvider>
  );
}
