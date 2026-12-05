import { acceptInvite, findInviteByToken, withSystem } from "@ozavo/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NOW, call, createOrganization, createUser, insert, startPanel, type Result } from "../../../../test/kit";
import { GET as getAgent } from "./agents/[id]/route";
import { PATCH as patchTeamUser } from "./team/users/[id]/route";
import { PUT as putSetting } from "./settings/[key]/route";
import { POST as postTrunk } from "./trunks/route";
import { POST as createApiKey } from "./api-keys/route";
import { PUT as putPlan } from "./finops/plan/route";
import { POST as exitSupport } from "./support/exit/route";
import { GET as getRealSend, PUT as putRealSend } from "./real-send/route";
import { GET as listCalls } from "./calls/route";
import { GET as listLeads } from "./leads/route";
import { POST as renewInvite } from "./platform/tenants/[id]/invites/[inviteId]/route";
import { POST as enterSupport } from "./platform/tenants/[id]/support/route";
import { PATCH as patchUser } from "./platform/tenants/[id]/users/[userId]/route";
import { GET as listUsers, POST as inviteUser } from "./platform/tenants/[id]/users/route";
import { GET as getTenantsList } from "./platform/tenants/route";
import { GET as listTeam } from "./team/route";
import { POST as teamInvite } from "./team/invites/route";

/**
 * t954 (G2): a plataforma cuida da equipe de uma empresa e entra nela em modo suporte.
 * Os testes de "sem a correção" desta frente são os que leem o ator e o motivo nos eventos, a
 * expiração, o isolamento entre empresas e a recusa de dado pessoal e envio real.
 */
const panel = startPanel();
let platform: string;
let admin: { id: string; cookie: string };
let readOnly: { id: string; cookie: string };
let operator: { cookie: string };
let a: string;
let b: string;
let ownerA: { id: string; cookie: string };
let ownerB: { id: string; cookie: string };

const roleCookie = (result: Result, name: string): string => {
  const line = result.headers.getSetCookie().find((cookie) => cookie.startsWith(`${name}=`));
  if (!line) throw new Error(`no ${name} cookie`);
  return line.split(";")[0] ?? "";
};
const events = (organizationId: string, kind: string) =>
  withSystem(panel.app, (q) =>
    q.many<{ actor: string | null; payload: Record<string, unknown> }>("select actor_user_id as actor, payload from organization_events where organization_id = $1 and kind = $2 order by at, id", [organizationId, kind]),
  );
const tenantPath = (id: string) => ({ id });

beforeAll(async () => {
  platform = await createOrganization(panel.app, "plataforma do suporte");
  await withSystem(panel.app, (q) => q.exec("update organizations set platform = true where id = $1", [platform]));
  admin = await createUser(panel.app, platform, "admin");
  readOnly = await createUser(panel.app, platform, "operator", "support");
  operator = await createUser(panel.app, platform, "operator");
  a = await createOrganization(panel.app, "empresa A do suporte");
  b = await createOrganization(panel.app, "empresa B do suporte");
  ownerA = await createUser(panel.app, a, "owner");
  ownerB = await createUser(panel.app, b, "owner");
});
afterAll(() => panel.close());

describe("usuários da empresa pela plataforma", () => {
  it("só administrador de plataforma escreve; quem só lê lê; dono da empresa e operador ficam de fora", async () => {
    const invite = { name: "Pessoa", email: "pessoa-perm@example.test", role: "operator" };
    expect((await call(inviteUser, { method: "POST", params: tenantPath(a), body: invite })).status).toBe(401);
    expect((await call(inviteUser, { method: "POST", cookie: ownerA.cookie, params: tenantPath(a), body: invite })).status).toBe(403);
    expect((await call(inviteUser, { method: "POST", cookie: operator.cookie, params: tenantPath(a), body: invite })).status).toBe(403);
    expect((await call(inviteUser, { method: "POST", cookie: readOnly.cookie, params: tenantPath(a), body: invite })).status).toBe(403);
    expect((await call(listUsers, { cookie: readOnly.cookie, params: tenantPath(a) })).status).toBe(200);
    expect((await call(listUsers, { cookie: ownerB.cookie, params: tenantPath(a) })).status).toBe(403);
    expect((await call(listUsers, { cookie: admin.cookie, params: { id: crypto.randomUUID() } })).status).toBe(404);
    expect((await call(listUsers, { cookie: admin.cookie, params: tenantPath(platform) })).status).toBe(404);
  });

  it("cria convite para cada papel, devolve o link uma vez e nunca mostra senha nem token", async () => {
    const roles = ["owner", "admin", "operator", "manager", "attendant", "finance", "auditor", "commercial"];
    for (const role of roles) {
      const email = `convite-${role}@example.test`;
      const made = await call(inviteUser, { method: "POST", cookie: admin.cookie, params: tenantPath(a), body: { name: `Pessoa ${role}`, email, role } });
      expect(made.status, role).toBe(200);
      const link = (made.data as { link: string }).link;
      expect(link).toMatch(/^https:\/\/panel\.test\/invite\//);
      const token = link.split("/invite/")[1] ?? "";
      expect((await findInviteByToken(panel.app, token, NOW))?.role, role).toBe(role);
    }
    const team = await call(listUsers, { cookie: admin.cookie, params: tenantPath(a) });
    const text = team.text;
    expect(text).not.toMatch(/password|token|hash|\/invite\//i);
    expect((team.data as { invites: unknown[] }).invites).toHaveLength(roles.length);
    // Um papel que não existe e um e-mail que já é de alguém.
    expect((await call(inviteUser, { method: "POST", cookie: admin.cookie, params: tenantPath(a), body: { name: "X", email: "x@example.test", role: "root" } })).status).toBe(400);
    const clash = await call(inviteUser, { method: "POST", cookie: admin.cookie, params: tenantPath(a), body: { name: "Y", email: await emailOf(ownerB.id, b), role: "operator" } });
    expect(clash.status).toBe(409);
    expect(clash.code).toBe("email_taken");
    expect((await events(a, "tenant_user_invited")).length).toBeGreaterThanOrEqual(roles.length);
    const logged = (await events(platform, "tenant_user_invited")).filter((row) => row.actor === admin.id);
    expect(logged.length).toBeGreaterThanOrEqual(roles.length);
  });

  it("renova o convite: o link velho deixa de valer e o novo vale", async () => {
    const made = await call(inviteUser, { method: "POST", cookie: admin.cookie, params: tenantPath(a), body: { name: "Renova", email: "renova@example.test", role: "manager" } });
    const oldToken = ((made.data as { link: string }).link.split("/invite/")[1]) ?? "";
    const list = (await call(listUsers, { cookie: admin.cookie, params: tenantPath(a) })).data as { invites: Array<{ id: string; email: string }> };
    const inviteId = list.invites.find((invite) => invite.email === "renova@example.test")?.id ?? "";
    const renewed = await call(renewInvite, { method: "POST", cookie: admin.cookie, params: { id: a, inviteId } });
    expect(renewed.status).toBe(200);
    const newToken = ((renewed.data as { link: string }).link.split("/invite/")[1]) ?? "";
    expect(await findInviteByToken(panel.app, oldToken, NOW)).toBeNull();
    expect((await findInviteByToken(panel.app, newToken, NOW))?.role).toBe("manager");
    // A pessoa aceita e vira usuária ativa da empresa A com o papel do convite.
    const accepted = await acceptInvite(panel.app, newToken, { name: "Renova", passwordHash: "x" }, NOW);
    expect(accepted.ok && accepted.organizationId).toBe(a);
    expect((await call(renewInvite, { method: "POST", cookie: admin.cookie, params: { id: a, inviteId } })).status).toBe(404);
    expect((await call(renewInvite, { method: "POST", cookie: admin.cookie, params: { id: b, inviteId } })).status).toBe(404);
  });

  it("muda papel, desativa e reativa; sempre sobra um dono ativo; desativar derruba as sessões", async () => {
    const extra = await createUser(panel.app, a, "operator");
    const changed = await call(patchUser, { method: "PATCH", cookie: admin.cookie, params: { id: a, userId: extra.id }, body: { role: "manager" } });
    expect(changed.status).toBe(200);
    expect((changed.data as { role: string }).role).toBe("manager");
    expect((await call(listTeam, { cookie: extra.cookie })).status).toBe(403);
    const off = await call(patchUser, { method: "PATCH", cookie: admin.cookie, params: { id: a, userId: extra.id }, body: { disabled: true } });
    expect((off.data as { active: boolean }).active).toBe(false);
    expect((await call(listTeam, { cookie: extra.cookie })).status).toBe(401);
    const on = await call(patchUser, { method: "PATCH", cookie: admin.cookie, params: { id: a, userId: extra.id }, body: { disabled: false, role: "operator" } });
    expect((on.data as { active: boolean; role: string }).active).toBe(true);
    // O único dono não sai nem é rebaixado.
    expect((await call(patchUser, { method: "PATCH", cookie: admin.cookie, params: { id: a, userId: ownerA.id }, body: { disabled: true } })).code).toBe("last_owner");
    expect((await call(patchUser, { method: "PATCH", cookie: admin.cookie, params: { id: a, userId: ownerA.id }, body: { role: "admin" } })).code).toBe("last_owner");
    // Pessoa de outra empresa e id malformado: não existe.
    expect((await call(patchUser, { method: "PATCH", cookie: admin.cookie, params: { id: a, userId: ownerB.id }, body: { disabled: true } })).status).toBe(404);
    expect((await call(patchUser, { method: "PATCH", cookie: admin.cookie, params: { id: a, userId: "nao-e-uuid" }, body: { disabled: true } })).status).toBe(404);
    expect((await call(patchUser, { method: "PATCH", cookie: readOnly.cookie, params: { id: a, userId: extra.id }, body: { disabled: true } })).status).toBe(403);
    const logged = (await events(platform, "tenant_user_changed")).filter((row) => row.actor === admin.id);
    expect(logged.length).toBeGreaterThanOrEqual(3);
    expect((await events(a, "tenant_user_changed")).every((row) => row.payload.byUserId === admin.id && row.payload.byOrganizationId === platform)).toBe(true);
  });
});

async function emailOf(userId: string, organizationId: string): Promise<string> {
  const row = await withSystem(panel.app, (q) => q.one<{ email: string }>("select email::text as email from users where id = $1 and organization_id = $2", [userId, organizationId]));
  return row?.email ?? "";
}

describe("modo suporte", () => {
  let support: string;

  it("entra só o administrador da plataforma, e com motivo", async () => {
    const reason = "Configurar a linha da escola a pedido do dono";
    expect((await call(enterSupport, { method: "POST", params: tenantPath(a), body: { reason } })).status).toBe(401);
    expect((await call(enterSupport, { method: "POST", cookie: ownerA.cookie, params: tenantPath(a), body: { reason } })).status).toBe(403);
    expect((await call(enterSupport, { method: "POST", cookie: readOnly.cookie, params: tenantPath(a), body: { reason } })).status).toBe(403);
    expect((await call(enterSupport, { method: "POST", cookie: admin.cookie, params: tenantPath(a), body: { reason: "curto" } })).status).toBe(400);
    expect((await call(enterSupport, { method: "POST", cookie: admin.cookie, params: tenantPath(a), body: {} })).status).toBe(400);
    expect((await call(enterSupport, { method: "POST", cookie: admin.cookie, params: { id: crypto.randomUUID() }, body: { reason } })).status).toBe(404);
    expect((await events(a, "support_session_started")).length).toBe(0);
    const entered = await call(enterSupport, { method: "POST", cookie: admin.cookie, params: tenantPath(a), body: { reason } });
    expect(entered.status).toBe(200);
    expect((entered.data as { minutes: number }).minutes).toBe(60);
    support = roleCookie(entered, "oz_session");
    expect(roleCookie(entered, "oz_platform_return").split("=")[1]).toBe(admin.cookie.split("=")[1]);
    // O motivo e o ator ficam dos dois lados.
    const inTenant = await events(a, "support_session_started");
    expect(inTenant).toHaveLength(1);
    expect(inTenant[0]?.payload).toMatchObject({ reason, byUserId: admin.id, byOrganizationId: platform });
    const inPlatform = (await events(platform, "support_session_started")).filter((row) => row.payload.tenantId === a);
    expect(inPlatform).toHaveLength(1);
    expect(inPlatform[0]?.actor).toBe(admin.id);
  });

  it("a sessão é da empresa A: vê A, não vê B, e não entra na área de plataforma", async () => {
    const team = await call(listTeam, { cookie: support, path: "/api/v1/team" });
    expect(team.status).toBe(200);
    const people = (team.data as { people: Array<{ email: string }> }).people;
    expect(people.some((person) => person.email.startsWith("owner-"))).toBe(true);
    expect(people.map((person) => person.email)).not.toContain(await emailOf(ownerB.id, b));
    // O usuário de suporte não aparece como pessoa da equipe.
    expect(people.some((person) => person.email.endsWith("@support.invalid"))).toBe(false);
    expect((await call(getTenantsList, { cookie: support, path: "/api/v1/platform/tenants" })).status).toBe(403);
    expect((await call(inviteUser, { method: "POST", cookie: support, params: tenantPath(b), body: { name: "X", email: "intruso@example.test", role: "owner" } })).status).toBe(403);
    // O usuário de suporte nunca entra pelo login: ele está desativado e a senha não confere.
    const stand = await withSystem(panel.app, (q) => q.one<{ disabled: boolean; hash: string }>("select disabled_at is not null as disabled, password_hash as hash from users where organization_id = $1 and support_standin", [a]));
    expect(stand).toEqual({ disabled: true, hash: "!" });
  });

  it("configura, e cada mudança grava ator e motivo antes de rodar", async () => {
    const before = (await events(a, "support_action")).length;
    const made = await call(teamInvite, { method: "POST", cookie: support, path: "/api/v1/team/invites", body: { name: "Via suporte", email: "via-suporte@example.test", role: "operator" } });
    expect(made.status).toBe(200);
    const inTenant = await events(a, "support_action");
    expect(inTenant).toHaveLength(before + 1);
    expect(inTenant.at(-1)?.payload).toMatchObject({ method: "POST", path: "/api/v1/team/invites", reason: "Configurar a linha da escola a pedido do dono", byUserId: admin.id, byOrganizationId: platform });
    // Leitura de configuração não enche a trilha.
    await call(listTeam, { cookie: support, path: "/api/v1/team" });
    expect(await events(a, "support_action")).toHaveLength(before + 1);
    const inPlatform = (await events(platform, "support_action")).filter((row) => row.payload.tenantId === a);
    expect(inPlatform.at(-1)?.actor).toBe(admin.id);
    // A empresa B nunca ganhou evento de suporte.
    expect(await events(b, "support_action")).toHaveLength(0);
  });

  it("bloqueia transcrição, contato e envio real, e registra a recusa", async () => {
    const calls = await call(listCalls, { cookie: support, path: "/api/v1/calls" });
    expect(calls.status).toBe(403);
    expect(calls.code).toBe("support_personal_data");
    expect((await call(listLeads, { cookie: support, path: "/api/v1/leads" })).code).toBe("support_personal_data");
    expect((await call(getRealSend, { cookie: support, path: "/api/v1/real-send" })).status).not.toBe(403);
    const send = await call(putRealSend, { method: "PUT", cookie: support, path: "/api/v1/real-send", body: { enabled: true } });
    expect(send.status).toBe(403);
    expect(send.code).toBe("support_real_send");
    const refused = await events(a, "support_action_refused");
    expect(refused.map((row) => row.payload.why)).toEqual(expect.arrayContaining(["personal_data", "real_send"]));
    expect(refused.every((row) => row.payload.byUserId === admin.id)).toBe(true);
    // A chave de envio real continuou desligada.
    const setting = await withSystem(panel.app, (q) => q.one<{ value: unknown }>("select value from settings where organization_id = $1 and key like 'real_send%'", [a]));
    expect(setting?.value ?? false).not.toBe(true);
  });


  it("o convite criado em modo suporte é aceito: a empresa recebe a pessoa com o papel do convite", async () => {
    const made = await call(teamInvite, { method: "POST", cookie: support, path: "/api/v1/team/invites", body: { name: "Aceita", email: "aceita-suporte@example.test", role: "manager" } });
    expect(made.status).toBe(200);
    const token = ((made.data as { link: string }).link.split("/invite/")[1]) ?? "";
    expect((await findInviteByToken(panel.app, token, NOW))?.role).toBe("manager");
    const accepted = await acceptInvite(panel.app, token, { name: "Aceita", passwordHash: "x" }, NOW);
    expect(accepted.ok && accepted.organizationId).toBe(a);
  });

  it("estando em suporte de A, um recurso de B por id não existe (404) e o dono de B não é alterável", async () => {
    const agentB = await insert(panel.app, b, "insert into agents (organization_id, name, engine) values ($1, 'Agente de B', 'simulated') returning id", [b]);
    const agentA = await insert(panel.app, a, "insert into agents (organization_id, name, engine) values ($1, 'Agente de A', 'simulated') returning id", [a]);
    expect((await call(getAgent, { cookie: support, path: `/api/v1/agents/${agentA}`, params: { id: agentA } })).status).toBe(200);
    expect((await call(getAgent, { cookie: support, path: `/api/v1/agents/${agentB}`, params: { id: agentB } })).status).toBe(404);
    expect((await call(patchTeamUser, { method: "PATCH", cookie: support, path: `/api/v1/team/users/${ownerB.id}`, params: { id: ownerB.id }, body: { disabled: true } })).status).toBe(404);
    expect((await call(listTeam, { cookie: ownerB.cookie, path: "/api/v1/team" })).status).toBe(200);
  });

  it("não altera configuração protegida: segredo, linha, chave de API e plano", async () => {
    const blocked = async (result: Promise<Result>, code: string) => {
      const done = await result;
      expect([done.status, done.code]).toEqual([403, code]);
    };
    await blocked(call(putSetting, { method: "PUT", cookie: support, path: "/api/v1/settings/x", params: { key: "x" }, body: { value: "1" } }), "support_protected");
    await blocked(call(createApiKey, { method: "POST", cookie: support, path: "/api/v1/api-keys", body: { name: "k" } }), "support_protected");
    await blocked(call(putPlan, { method: "PUT", cookie: support, path: "/api/v1/finops/plan", body: { plan: "pro" } }), "support_protected");
    await blocked(call(postTrunk, { method: "POST", cookie: support, path: "/api/v1/trunks", body: {} }), "support_real_send");
    expect((await events(a, "support_action_refused")).map((row) => row.payload.why)).toContain("protected_config");
  });

  it("sair apaga a sessão, registra o fim e devolve a sessão da plataforma", async () => {
    const left = await call(exitSupport, { method: "POST", cookie: `${support}; oz_platform_return=${admin.cookie.split("=")[1]}`, path: "/api/v1/support/exit" });
    expect(left.status).toBe(200);
    expect(roleCookie(left, "oz_session")).toBe(admin.cookie);
    expect((await call(listTeam, { cookie: support, path: "/api/v1/team" })).status).toBe(401);
    expect((await events(a, "support_session_ended"))[0]?.payload).toMatchObject({ how: "manual", byUserId: admin.id });
    expect((await call(exitSupport, { method: "POST", cookie: admin.cookie, path: "/api/v1/support/exit" })).code).toBe("not_in_support");
  });

  it("expira em 60 minutos, e a pessoa desativada na plataforma perde a sessão na hora", async () => {
    const reason = "Segunda entrada, para provar o prazo";
    const entered = await call(enterSupport, { method: "POST", cookie: admin.cookie, params: tenantPath(a), body: { reason } });
    const token = roleCookie(entered, "oz_session");
    expect((await call(listTeam, { cookie: token, path: "/api/v1/team" })).status).toBe(200);
    panel.clock.at = new Date(NOW.getTime() + 59 * 60_000);
    expect((await call(listTeam, { cookie: token, path: "/api/v1/team" })).status).toBe(200);
    panel.clock.at = new Date(NOW.getTime() + 61 * 60_000);
    expect((await call(listTeam, { cookie: token, path: "/api/v1/team" })).status).toBe(401);
    panel.clock.at = NOW;
    // Quem perde o papel de plataforma deixa de agir dentro da empresa, mesmo com a sessão viva.
    const again = roleCookie(await call(enterSupport, { method: "POST", cookie: admin.cookie, params: tenantPath(a), body: { reason } }), "oz_session");
    expect((await call(listTeam, { cookie: again, path: "/api/v1/team" })).status).toBe(200);
    await withSystem(panel.app, (q) => q.exec("update users set platform_role = 'support' where id = $1", [admin.id]));
    expect((await call(listTeam, { cookie: again, path: "/api/v1/team" })).status).toBe(401);
    await withSystem(panel.app, (q) => q.exec("update users set platform_role = 'admin' where id = $1", [admin.id]));
  });
});
