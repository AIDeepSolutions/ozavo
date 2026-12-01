import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { withOrg, withSystem } from "@ozavo/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, createOrganization, createUser, startPanel } from "../../../../test/kit";
import { POST as retryAsaas, PUT as putAsaas } from "./asaas/route";
import { PUT as putOwnPlan } from "./finops/plan/route";
import { PUT as putLimits } from "./finops/settings/route";
import { GET as audit } from "./platform/audit/route";
import { POST as renewInvite } from "./platform/tenants/[id]/owner-invite/route";
import { PUT as setTenantPlan } from "./platform/tenants/[id]/plan/route";
import { DELETE as removeRcdLogo, PUT as setRcdLogo } from "./platform/tenants/[id]/rcd-logo/route";
import { PUT as setRcdName } from "./platform/tenants/[id]/rcd/route";
import { POST as setStatus } from "./platform/tenants/[id]/status/route";
import { POST as createTenant } from "./platform/tenants/route";

/**
 * MT-11: toda rota da plataforma que escreve deixa rastro na empresa afetada e na plataforma, com
 * quem fez, o que fez e em quem. Quando a ação vale para a instalação inteira (plano e limites da
 * própria plataforma, Asaas), a empresa afetada é a própria plataforma e o registro é um só.
 * A trilha (`GET /platform/audit`) lê só a plataforma e filtra por empresa.
 */
const panel = startPanel();
let platform: string;
let admin: { id: string; cookie: string };
let operator: string;
let clientOwner: string;
let client: string;

interface Row {
  id: string;
  kind: string;
  actor_user_id: string | null;
  payload: Record<string, unknown>;
}

const eventsOf = (organizationId: string) => withOrg(panel.app, organizationId, (q) => q.many<Row>("select id::text, kind, actor_user_id, payload from organization_events order by organization_events.id"));
const lastId = async (organizationId: string): Promise<number> => Number((await eventsOf(organizationId)).at(-1)?.id ?? 0);
const newerThan = async (organizationId: string, since: number) => (await eventsOf(organizationId)).filter((row) => Number(row.id) > since);

/** Roda a ação e devolve só o que ela gravou na empresa e na plataforma. */
async function trail(tenantId: string, action: () => Promise<{ status: number }>): Promise<{ tenant: Row[]; platform: Row[] }> {
  const [tenantSince, platformSince] = [await lastId(tenantId), await lastId(platform)];
  expect((await action()).status).toBe(200);
  return { tenant: await newerThan(tenantId, tenantSince), platform: await newerThan(platform, platformSince) };
}

/** Os dois lados: na empresa, quem fez vai no corpo (é de outra organização); na plataforma, é o autor e a empresa vai no corpo. */
function expectBothSides(written: { tenant: Row[]; platform: Row[] }, tenantId: string, tenantKind: string, platformKind: string): void {
  expect(written.tenant).toEqual([expect.objectContaining({ kind: tenantKind, payload: expect.objectContaining({ byUserId: admin.id }) })]);
  expect(written.tenant[0]?.payload).toEqual(expect.objectContaining(tenantKind === "tenant_provisioned" ? { requestedBy: platform } : { byOrganizationId: platform }));
  expect(written.platform).toEqual([expect.objectContaining({ kind: platformKind, actor_user_id: admin.id, payload: expect.objectContaining({ tenantId }) })]);
}

const newCompany = () => ({
  requestId: randomUUID(),
  companyName: `Clínica ${randomUUID().slice(0, 6)}`,
  owner: { name: "Dona", email: `dona-${randomUUID()}@example.test` },
  plan: "pro",
  initialStatus: "active",
});
async function company(): Promise<string> {
  const created = await call(createTenant, { method: "POST", cookie: admin.cookie, body: newCompany() });
  return (created.data as { organizationId: string }).organizationId;
}

beforeAll(async () => {
  platform = await createOrganization(panel.app, "plataforma da trilha");
  // A rota do Asaas resolve a plataforma única deste banco de teste; a de antes volta no fim.
  await withSystem(panel.app, async (q) => {
    await q.exec("update organizations set platform = false where platform");
    await q.exec("update organizations set platform = true where id = $1", [platform]);
  });
  admin = await createUser(panel.app, platform, "admin");
  operator = (await createUser(panel.app, platform, "operator")).cookie;
  client = await createOrganization(panel.app, "cliente da trilha");
  clientOwner = (await createUser(panel.app, client, "owner")).cookie;
});
afterAll(async () => {
  await withSystem(panel.app, (q) => q.exec("update organizations set platform = false where id = $1", [platform]));
  await panel.close();
});

describe("cada rota de escrita da plataforma grava na empresa e na plataforma", () => {
  it("POST /platform/tenants: a empresa nasce com o registro de quem criou, e a plataforma registra a criação", async () => {
    const [platformSince] = [await lastId(platform)];
    const created = await call(createTenant, { method: "POST", cookie: admin.cookie, body: newCompany() });
    expect(created.status).toBe(200);
    const id = (created.data as { organizationId: string }).organizationId;
    expectBothSides({ tenant: await eventsOf(id).then((rows) => rows.filter((row) => row.kind === "tenant_provisioned")), platform: await newerThan(platform, platformSince) }, id, "tenant_provisioned", "tenant_provisioned");
  });

  it("POST /platform/tenants/[id]/status: suspender e reativar", async () => {
    const id = await company();
    expectBothSides(await trail(id, () => call(setStatus, { method: "POST", cookie: admin.cookie, params: { id }, body: { status: "suspended" } })), id, "tenant_status_changed", "tenant_status_changed");
    expectBothSides(await trail(id, () => call(setStatus, { method: "POST", cookie: admin.cookie, params: { id }, body: { status: "active" } })), id, "tenant_status_changed", "tenant_status_changed");
  });

  it("POST /platform/tenants/[id]/owner-invite: renovar o convite de dono", async () => {
    const id = await company();
    expectBothSides(await trail(id, () => call(renewInvite, { method: "POST", cookie: admin.cookie, params: { id } })), id, "tenant_owner_invite_renewed", "tenant_owner_invite_renewed");
  });

  it("PUT /platform/tenants/[id]/plan: trocar o plano", async () => {
    const id = await company();
    const body = { plan: "scale", overageRule: "pause_outbound", overagePriceCentsPerMinute: 0 };
    expectBothSides(await trail(id, () => call(setTenantPlan, { method: "PUT", cookie: admin.cookie, params: { id }, body })), id, "plan_changed", "tenant_plan_changed");
  });

  it("PUT /platform/tenants/[id]/rcd: nome RCD", async () => {
    const id = await company();
    expectBothSides(await trail(id, () => call(setRcdName, { method: "PUT", cookie: admin.cookie, params: { id }, body: { displayName: "Clinica Trilha" } })), id, "tenant_rcd_changed", "tenant_rcd_changed");
  });

  it("PUT e DELETE /platform/tenants/[id]/rcd-logo: logo RCD", async () => {
    const id = await company();
    const image = execFileSync("python3", ["-E", "-c", 'from PIL import Image; import sys; Image.new("RGBA", (64,64), (9,9,9,255)).save(sys.stdout.buffer, format="PNG")']).toString("base64");
    expectBothSides(await trail(id, () => call(setRcdLogo, { method: "PUT", cookie: admin.cookie, params: { id }, body: { image } })), id, "tenant_rcd_changed", "tenant_rcd_changed");
    expectBothSides(await trail(id, () => call(removeRcdLogo, { method: "DELETE", cookie: admin.cookie, params: { id } })), id, "tenant_rcd_changed", "tenant_rcd_changed");
  });

  // As três abaixo mudam a própria plataforma: a empresa afetada é ela, e o registro é um só, com autor.
  const ownSide = async (action: () => Promise<{ status: number }>, kind: string): Promise<Row> => {
    const since = await lastId(platform);
    expect((await action()).status).toBe(200);
    const written = await newerThan(platform, since);
    expect(written).toEqual([expect.objectContaining({ kind, actor_user_id: admin.id })]);
    return written[0] as Row;
  };

  it("PUT /finops/plan: o plano da própria plataforma", async () => {
    await ownSide(() => call(putOwnPlan, { method: "PUT", cookie: admin.cookie, body: { plan: "pro", overageRule: "pause_outbound", overagePriceCentsPerMinute: 0 } }), "plan_changed");
  });

  it("PUT /finops/settings: os limites de operação da instalação", async () => {
    const limits = { ttsConcurrencyLimit: 4, reducedCallsPerHour: 30, telephonyBrlPerMinute: 0.06, usdBrlRate: 5.4, shortCallSeconds: 7, shortCallInclusive: true, shortCallCountsUnanswered: false };
    const row = await ownSide(() => call(putLimits, { method: "PUT", cookie: admin.cookie, body: limits }), "operation_settings_changed");
    expect(row.payload).toMatchObject(limits);
  });

  it("PUT e POST /asaas: configuração e reenvio dos eventos, sem segredo no registro", async () => {
    const row = await ownSide(() => call(putAsaas, { method: "PUT", cookie: admin.cookie, body: { environment: "sandbox", apiKey: "fake-api-key", webhookToken: "fixture-webhook-token-32-characters-long", mappings: [] } }), "asaas_config_changed");
    expect(JSON.stringify(row.payload)).not.toContain("fake-api-key");
    expect((await ownSide(() => call(retryAsaas, { method: "POST", cookie: admin.cookie }), "asaas_events_retried")).payload).toEqual({ queued: 0 });
  });
});

describe("GET /platform/audit", () => {
  it("lista as ações com autor e empresa, e filtra por empresa", async () => {
    const first = await company();
    const second = await company();
    await call(setStatus, { method: "POST", cookie: admin.cookie, params: { id: first }, body: { status: "suspended" } });
    await call(setRcdName, { method: "PUT", cookie: admin.cookie, params: { id: second }, body: { displayName: "Segunda" } });

    const all = (await call(audit, { cookie: admin.cookie })).data as { events: Array<{ kind: string; actor: { userId: string } | null; tenant: { organizationId: string } | null }> };
    expect(all.events[0]).toMatchObject({ kind: "tenant_rcd_changed", actor: { userId: admin.id }, tenant: { organizationId: second } });
    expect(all.events.some((event) => event.tenant === null && event.kind === "asaas_events_retried")).toBe(true);

    const filtered = (await call(audit, { cookie: admin.cookie, query: `?tenantId=${first}` })).data as typeof all;
    expect(filtered.events.map((event) => event.kind)).toEqual(["tenant_status_changed", "tenant_provisioned"]);
    expect(filtered.events.every((event) => event.tenant?.organizationId === first)).toBe(true);
  });

  it("operador da plataforma e dono de empresa cliente recebem 403, sem dados; filtro malformado é 400", async () => {
    expect(await call(audit, { cookie: operator })).toMatchObject({ status: 403, code: "platform_role", data: undefined });
    const refused = await call(audit, { cookie: clientOwner, query: `?tenantId=${client}` });
    expect(refused).toMatchObject({ status: 403, code: "platform_only", data: undefined });
    expect(refused.text).not.toContain("tenant_");
    expect(await call(audit, { cookie: admin.cookie, query: "?tenantId=nao-e-id" })).toMatchObject({ status: 400, code: "validation_error" });
  });

  it("as ações da plataforma não aparecem no registro de outra empresa", async () => {
    const id = await company();
    await call(setStatus, { method: "POST", cookie: admin.cookie, params: { id }, body: { status: "suspended" } });
    const neighbour = await eventsOf(client);
    expect(neighbour.filter((row) => JSON.stringify(row.payload).includes(id))).toEqual([]);
  });
});
