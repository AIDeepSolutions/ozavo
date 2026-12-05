import { randomUUID } from "node:crypto";
import { PLAN_CATALOG, PROFILE_ROLES, RECOVERY_ADDON, SCHOOL_PLAN_CATALOG, getPlanSubscription, localDay, setPlanSubscription, withOrg, withSystem } from "@ozavo/core";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NOW, call, createOrganization, createUser, insert, openSession, startPanel } from "../../../../test/kit";
import type { Role } from "../../../server/context";
import { GET as listAudit } from "./audit/events/route";
import { PATCH as patchMe, GET as getMe } from "./auth/me/route";
import { POST as acceptInvite } from "./invites/[token]/accept/route";
import { GET as getPlan, PUT as putPlan } from "./finops/plan/route";
import { PUT as putSetting } from "./settings/[key]/route";
import { GET as listTeam } from "./team/route";
import { POST as createInvite } from "./team/invites/route";
import { PATCH as patchUser } from "./team/users/[id]/route";

const panel = startPanel();

type Handler = (request: Request, context: { params: Promise<Record<string, string> | undefined> }) => Promise<Response>;
const API = import.meta.dirname;
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
/** Rotas sem sessão de pessoa: login, convite, saúde, agente de atualização, chave de API e webhook. */
const SESSIONLESS = ["auth/login", "invites/[token]", "invites/[token]/accept", "system/health", "system/agent", "tenants/provision", "webhooks/asaas", "webhooks/whatsapp-meta", "webhooks/asaas-recupera/[org]", "hooks/[slug]", "connectors/google/callback", "forms/[slug]", "forms/confirm/[token]"];

/** A matriz (perfil × rota). O que não está aqui é recusado a todos os perfis, inclusive rota nova. */
const MANAGER_AND_ATTENDANT = ["manager", "attendant"] as const;
const ALL = PROFILE_ROLES;
const GRANTS: Record<string, readonly string[]> = {
  "GET auth/me": ALL, "PATCH auth/me": ALL, "POST auth/logout": ALL, "POST auth/password": ALL,
  "GET notifications": MANAGER_AND_ATTENDANT, "POST notifications/[id]/read": MANAGER_AND_ATTENDANT,
  "GET funnel": MANAGER_AND_ATTENDANT, "GET funnel/[id]/events": MANAGER_AND_ATTENDANT, "POST funnel/[id]/stage": MANAGER_AND_ATTENDANT,
  "POST funnel/import": ["manager"],
  // Visitas (t828): gestor e atendimento operam; ligar e configurar (PUT) é só da equipe dona/admin.
  "GET visits": MANAGER_AND_ATTENDANT, "POST visits": MANAGER_AND_ATTENDANT, "POST visits/[id]": MANAGER_AND_ATTENDANT,
  "GET follow-ups": MANAGER_AND_ATTENDANT, "GET follow-ups/owners": MANAGER_AND_ATTENDANT, "PATCH follow-ups/[id]": MANAGER_AND_ATTENDANT, "POST follow-ups/[id]/close": MANAGER_AND_ATTENDANT,
  "GET handoffs": MANAGER_AND_ATTENDANT, "POST handoffs": MANAGER_AND_ATTENDANT, "POST handoffs/[id]/assume": MANAGER_AND_ATTENDANT, "POST handoffs/[id]/release": MANAGER_AND_ATTENDANT,
  "GET approvals": ["manager"], "POST approvals/[id]/decide": ["manager"],
  "GET knowledge": ["manager"], "POST knowledge": ["manager"], "GET knowledge/usage": ["manager"], "POST knowledge/search": ["manager"],
  "GET knowledge/[id]": ["manager"], "PATCH knowledge/[id]": ["manager"], "DELETE knowledge/[id]": ["manager"],
  "POST knowledge/[id]/reindex": ["manager"], "POST knowledge/[id]/replace": ["manager"],
  "GET agents": ["manager"], "GET agents/[id]": ["manager"], "GET agents/[id]/knowledge": ["manager"], "PUT agents/[id]/knowledge": ["manager"],
  "GET leads": ["manager"],
  "GET campaigns": ["manager"], "GET campaigns/[id]": ["manager"], "POST campaigns/[id]/approve": ["manager"],
  "GET surveys": ["manager"], "GET surveys/[id]": ["manager"], "POST surveys/tasks/[id]/close": ["manager"],
  "GET finops/plan": ["finance"],
  "GET collection": ["finance"], "GET collection/indicators": ["finance"],
  "GET audit/events": ["auditor"],
  "POST platform/simulator": ["commercial"],
};

const routeNames = (readdirSync(API, { recursive: true }) as string[])
  .map((file) => file.split(path.sep).join("/"))
  .filter((file) => file.endsWith("/route.ts"))
  .map((file) => file.slice(0, -"/route.ts".length))
  .filter((name) => !SESSIONLESS.includes(name))
  .sort();

let org: string;
let otherOrg: string;
const cookies = {} as Record<Role, { id: string; cookie: string }>;

beforeAll(async () => {
  org = await createOrganization(panel.app, "school A");
  otherOrg = await createOrganization(panel.app, "school B");
  for (const role of ["owner", "admin", "operator", ...PROFILE_ROLES] as const) cookies[role] = await createUser(panel.app, org, role);
});
afterAll(() => panel.close());

const ID = "00000000-0000-4000-8000-000000000000";
const params = { id: ID, key: "engine.default", engine: "simulated" };

describe("matrix: school profile x every authenticated route", () => {
  it("allows only what is listed, and denies everything else with 403", async () => {
    const seen = new Set<string>();
    const wrong: string[] = [];
    for (const name of routeNames) {
      const source = readFileSync(path.join(API, name, "route.ts"), "utf8");
      const module = (await import(/* @vite-ignore */ `./${name}/route`)) as Record<string, Handler | undefined>;
      for (const method of METHODS) {
        const handler = module[method];
        if (!handler) continue;
        expect(source).toContain(method);
        const route = `${method} ${name}`;
        seen.add(route);
        for (const role of PROFILE_ROLES) {
          const allowed = GRANTS[route]?.includes(role) ?? false;
          // Rota permitida que mudaria o estado do próprio usuário de teste (sair, senha) só é conferida pela recusa.
          if (allowed && (route === "POST auth/logout" || route === "POST auth/password")) continue;
          const response = await handler(
            new Request(`https://panel.test/api/v1/${name}`, {
              method,
              headers: { cookie: cookies[role].cookie, ...(method !== "GET" && { "content-type": "application/json" }) },
              ...(method !== "GET" && { body: "{}" }),
            }),
            { params: Promise.resolve(params) },
          );
          const code = response.headers.get("content-type")?.includes("json") ? ((await response.json()) as { error?: { code: string } }).error?.code : undefined;
          if (!response.bodyUsed) await response.body?.cancel();
          // O financeiro ainda não habilitado é recusado com código próprio: passou pela matriz.
          const denied = response.status === 403 && code !== "profile_disabled";
          if (denied === allowed) wrong.push(`${role} ${route} -> ${response.status} ${code ?? ""}`);
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(Object.keys(GRANTS).filter((route) => !seen.has(route))).toEqual([]);
  });

  it("keeps platform routes and team management closed to the profiles", async () => {
    for (const role of PROFILE_ROLES) {
      const as = { cookie: cookies[role].cookie };
      expect((await call(listTeam, as)).status).toBe(403);
      expect((await call(putPlan, { ...as, method: "PUT", body: { plan: "performance", overageRule: "pause_outbound", overagePriceCentsPerMinute: 0 } })).status).toBe(403);
      expect((await call(getMe, as)).status).toBe(200);
      expect((await call(patchMe, { ...as, method: "PATCH", body: { name: `Pessoa ${role}` } })).status).toBe(200);
    }
  });

  it("never lets a profile keep a platform role", async () => {
    const person = await createUser(panel.app, org, "admin");
    await withSystem(panel.app, (q) => q.exec("update users set platform_role = 'admin' where id = $1", [person.id]));
    await withSystem(panel.app, (q) => q.exec("update users set role = 'auditor' where id = $1", [person.id]));
    await withSystem(panel.app, (q) => q.exec("update users set platform_role = 'admin' where id = $1", [person.id]));
    const row = await withSystem(panel.app, (q) => q.one<{ role: string | null }>("select platform_role as role from users where id = $1", [person.id]));
    expect(row?.role).toBeNull();
    await withSystem(panel.app, (q) => q.exec("update users set disabled_at = $2 where id = $1", [person.id, NOW]));
  });
});

describe("finance profile", () => {
  it("sees billing only after the organization enables it", async () => {
    const as = { cookie: cookies.finance.cookie };
    expect((await call(getPlan, as)).code).toBe("profile_disabled");
    const toggle = { method: "PUT", params: { key: "profile.finance_enabled" }, body: { value: true } };
    expect((await call(putSetting, { ...toggle, cookie: cookies.finance.cookie })).status).toBe(403);
    expect((await call(putSetting, { ...toggle, cookie: cookies.owner.cookie })).status).toBe(200);
    expect((await call(getPlan, as)).status).toBe(200);
  });
});

describe("auditor trail", () => {
  it("shows only this organization, without payload", async () => {
    for (const [id, kind] of [[org, "plan_changed"], [otherOrg, "plan_usage_alert"]] as const) {
      await withOrg(panel.app, id, (q) => q.exec("insert into organization_events (organization_id, at, kind, payload) values ($1, $2, $3, $4)", [id, NOW, kind, JSON.stringify({ secretMarker: "do-not-show" })]));
    }
    const result = await call(listAudit, { cookie: cookies.auditor.cookie });
    expect(result.status).toBe(200);
    expect(result.text).toContain("plan_changed");
    expect(result.text).not.toContain("plan_usage_alert");
    expect(result.text).not.toContain("do-not-show");
    expect((await call(listAudit, { cookie: cookies.operator.cookie })).status).toBe(403);
  });
});

describe("school plans (RF-13)", () => {
  const input = (plan: "essencial" | "crescimento" | "performance" | "starter") => ({ plan, overageRule: "pause_outbound" as const, overagePriceCentsPerMinute: 0 });
  const contract = async (id: string, plan: "essencial" | "crescimento" | "performance" | "starter") =>
    withOrg(panel.app, id, async (q) => setPlanSubscription(q, input(plan), NOW, (await localDay(q, NOW)).day));

  it("carries the numbers of the specification", () => {
    expect(SCHOOL_PLAN_CATALOG).toEqual({
      essencial: { monthlyPriceCents: null, includedTextCredits: 250, includedMinutes: 0, includedSends: 750, maxUsers: 2 },
      crescimento: { monthlyPriceCents: null, includedTextCredits: 500, includedMinutes: 400, includedSends: 2_000, maxUsers: 3 },
      performance: { monthlyPriceCents: null, includedTextCredits: 900, includedMinutes: 750, includedSends: 4_000, maxUsers: 5 },
    });
    expect(RECOVERY_ADDON).toEqual({ includedTextCredits: 200, includedMinutes: 150, includedSends: 750 });
    expect(Object.keys(PLAN_CATALOG)).toEqual(["starter", "pro", "growth", "scale"]);
  });

  it("saves the limits, and leaving a school plan clears them", async () => {
    const id = await createOrganization(panel.app, "school plans");
    await contract(id, "crescimento");
    expect(await withOrg(panel.app, id, getPlanSubscription)).toMatchObject({ plan: "crescimento", monthlyPriceCents: 0, includedMinutes: 400, includedTextCredits: 500, includedSends: 2000, maxUsers: 3 });
    await contract(id, "starter");
    expect(await withOrg(panel.app, id, getPlanSubscription)).toMatchObject({ plan: "starter", includedTextCredits: null, includedSends: null, maxUsers: null });
  });

  it("limits users on invite and on re-enable, only in school plans", async () => {
    const id = await createOrganization(panel.app, "school seats");
    const owner = await createUser(panel.app, id, "owner");
    // E-mail único por rodada: o convite fixo colidia num banco já usado por outra rodada (t825, t837).
    const run = randomUUID();
    const invite = (name: string, role: Role = "attendant") => call(createInvite, { cookie: owner.cookie, method: "POST", body: { email: `${name}-${run}@example.test`, name: "Pessoa", role } });
    // Plano anterior (sem limite de usuários) não trava.
    await contract(id, "starter");
    const old = await createOrganization(panel.app, "no limit");
    const oldOwner = await createUser(panel.app, old, "owner");
    for (let i = 0; i < 4; i++) {
      expect((await call(createInvite, { cookie: oldOwner.cookie, method: "POST", body: { email: `free-${i}-${run}@example.test`, name: "Pessoa", role: "operator" } })).status).toBe(200);
    }

    await contract(id, "essencial");
    // Os perfis podem ser convidados (dono + 4 enchem os 5 lugares do Performance).
    await contract(id, "performance");
    for (const role of PROFILE_ROLES.slice(0, 4)) expect((await invite(`${role}-seat`, role)).status).toBe(200);
    expect((await invite("sixth")).code).toBe("user_limit");
    // Reconvidar o mesmo e-mail não ocupa outro lugar.
    expect((await invite("manager-seat", "manager")).status).toBe(200);

    const disabled = await createUser(panel.app, id, "attendant");
    await withOrg(panel.app, id, (q) => q.exec("update users set disabled_at = $2 where id = $1", [disabled.id, NOW]));
    const enable = await call(patchUser, { cookie: owner.cookie, method: "PATCH", params: { id: disabled.id }, body: { disabled: false } });
    expect(enable.code).toBe("user_limit");
  });

  it("an invited profile can accept and gets that role", async () => {
    const id = await createOrganization(panel.app, "school accept");
    const owner = await createUser(panel.app, id, "owner");
    const created = await call(createInvite, { cookie: owner.cookie, method: "POST", body: { email: `auditor-accept-${randomUUID()}@example.test`, name: "Pessoa", role: "auditor" } });
    const token = (created.data as { link: string }).link.split("/invite/")[1] ?? "";
    const accepted = await call(acceptInvite, { method: "POST", params: { token }, body: { name: "Pessoa", password: "correct horse battery" } });
    expect(accepted.data).toMatchObject({ role: "auditor" });
  });

  it("demoting to a profile without follow-ups returns them to the team", async () => {
    const person = await createUser(panel.app, org, "operator");
    const followUp = await insert(panel.app, org, "insert into follow_ups (organization_id, title, owner_user_id, due_at, created_at) values ($1, 'Retornar', $2, $3, $3) returning id", [org, person.id, NOW]);
    await openSession(panel.app, org, person.id);
    expect((await call(patchUser, { cookie: cookies.owner.cookie, method: "PATCH", params: { id: person.id }, body: { role: "auditor" } })).status).toBe(200);
    const row = await withOrg(panel.app, org, (q) => q.one<{ owner: string | null }>("select owner_user_id as owner from follow_ups where id = $1", [followUp]));
    expect(row?.owner).toBeNull();
  });
});
