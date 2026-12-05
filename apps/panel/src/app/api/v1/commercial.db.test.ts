import { randomUUID } from "node:crypto";
import { roleAllows, withSystem } from "@ozavo/core";
import * as core from "@ozavo/core";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { NOW, call, createOrganization, createUser, startPanel } from "../../../../test/kit";
import { GET as getMe } from "./auth/me/route";
import { POST as createAgent, GET as listAgents } from "./agents/route";
import { DELETE as deleteAgent, GET as getAgent, PATCH as patchAgent } from "./agents/[id]/route";
import { GET as listAudit } from "./audit/events/route";
import { GET as listCalls } from "./calls/route";
import { GET as listEngines } from "./engines/route";
import { GET as getFinops } from "./finops/route";
import { GET as getPlan } from "./finops/plan/route";
import { GET as listOwners } from "./follow-ups/owners/route";
import { POST as acceptInvite } from "./invites/[token]/accept/route";
import { GET as listNumbers, POST as createNumber } from "./phone-numbers/route";
import { PATCH as patchNumber } from "./phone-numbers/[id]/route";
import { GET as platformFinops } from "./platform/finops/route";
import { POST as simulate } from "./platform/simulator/route";
import { GET as health } from "./system/health/route";
import { GET as systemCosts } from "./system/costs/route";
import { GET as listTeam } from "./team/route";
import { POST as createInvite } from "./team/invites/route";
import { POST as createTrunk, GET as listTrunks } from "./trunks/route";
import { PATCH as patchTrunk } from "./trunks/[id]/route";

/**
 * Perfil comercial (t821): quem só vende usa o simulador de venda. Não vê nosso custo, o motor de
 * voz, os agentes, a linha nem o nome de outras pessoas, e isso é a API que nega, não só o menu.
 */
const panel = startPanel();
const ID = "00000000-0000-4000-8000-000000000000";
const body = { callsPerMonth: 300, averageMinutes: 3, currentMonthlySpendCents: 500_000, setupFeeCents: 100_000 };

let demo: string;
let client: string;
let platform: string;
let demoOwner: { id: string; cookie: string };
let seller: { id: string; email: string; cookie: string };
let clientSeller: string;
let platformSeller: { id: string; cookie: string };

beforeAll(async () => {
  demo = await createOrganization(panel.app, "demo comercial");
  client = await createOrganization(panel.app, "cliente comercial");
  platform = await createOrganization(panel.app, "plataforma comercial");
  await withSystem(panel.app, (q) => q.exec("update organizations set platform = true where id = $1", [platform]));
  demoOwner = await createUser(panel.app, demo, "owner");
  seller = await createUser(panel.app, demo, "commercial");
  // Outras pessoas da demo, com nomes que o comercial nunca pode ler.
  await withSystem(panel.app, (q) => q.exec("update users set name = 'Pessoa Dona Ficticia' where id = $1", [demoOwner.id]));
  clientSeller = (await createUser(panel.app, client, "commercial")).cookie;
  platformSeller = await createUser(panel.app, platform, "commercial");
});
afterAll(() => panel.close());

const useDemo = (): void => {
  vi.stubEnv("SALES_SIMULATOR_DEMO_ORGANIZATION_ID", demo);
  onTestFinished(() => { vi.unstubAllEnvs(); });
};

describe("C1: perfil comercial convidável", () => {
  it("o dono convida um comercial, que aceita e entra com esse papel", async () => {
    const created = await call(createInvite, { cookie: demoOwner.cookie, method: "POST", body: { email: `vendas-aceite-${randomUUID()}@example.test`, name: "Pessoa Vendas", role: "commercial" } });
    expect(created.status).toBe(200);
    const token = (created.data as { link: string }).link.split("/invite/")[1] ?? "";
    const accepted = await call(acceptInvite, { method: "POST", params: { token }, body: { name: "Pessoa Vendas", password: "correct horse battery" } });
    expect(accepted.data).toMatchObject({ role: "commercial" });
  });

  it("só tem o próprio perfil e o simulador na matriz", () => {
    expect(core.PROFILE_CAPABILITIES.commercial).toEqual(["self", "sales.simulate"]);
    for (const capability of core.CAPABILITIES) expect(roleAllows("commercial", capability)).toBe(capability === "self" || capability === "sales.simulate");
    // Nenhum outro perfil ganhou o simulador.
    for (const role of core.PROFILE_ROLES) if (role !== "commercial") expect(roleAllows(role, "sales.simulate")).toBe(false);
  });
});

describe("C2: o comercial não vê o que não é de venda (API)", () => {
  const as = () => ({ cookie: seller.cookie });
  const denied = async (result: Promise<{ status: number }>) => expect((await result).status).toBe(403);

  it("custos: FinOps, custos do sistema, plano, chamadas e FinOps da plataforma", async () => {
    await denied(call(getFinops, as()));
    await denied(call(systemCosts, as()));
    await denied(call(getPlan, as()));
    await denied(call(listCalls, as()));
    await denied(call(platformFinops, as()));
  });

  it("motor de voz: lista de motores negada e a saúde igual à de quem não entrou", async () => {
    await denied(call(listEngines, as()));
    const signedIn = await call(health, as());
    const anonymous = await call(health, {});
    expect(signedIn.status).toBe(anonymous.status);
    expect(signedIn.data).toEqual(anonymous.data);
  });

  it("agentes: não lista, não cria, não edita nem apaga", async () => {
    await denied(call(listAgents, as()));
    await denied(call(getAgent, { ...as(), params: { id: ID } }));
    await denied(call(createAgent, { ...as(), method: "POST", body: { name: "Agente" } }));
    await denied(call(patchAgent, { ...as(), method: "PATCH", params: { id: ID }, body: { name: "Agente" } }));
    await denied(call(deleteAgent, { ...as(), method: "DELETE", params: { id: ID } }));
  });

  it("linha telefônica: não lê nem edita tronco ou número", async () => {
    await denied(call(listTrunks, as()));
    await denied(call(createTrunk, { ...as(), method: "POST", body: {} }));
    await denied(call(patchTrunk, { ...as(), method: "PATCH", params: { id: ID }, body: {} }));
    await denied(call(listNumbers, as()));
    await denied(call(createNumber, { ...as(), method: "POST", body: {} }));
    await denied(call(patchNumber, { ...as(), method: "PATCH", params: { id: ID }, body: {} }));
  });

  it("nomes de outras pessoas: equipe, donos de pendência e trilha negados; o próprio perfil só traz ele", async () => {
    await denied(call(listTeam, as()));
    await denied(call(listOwners, as()));
    await denied(call(listAudit, as()));
    const me = await call(getMe, as());
    expect(me.status).toBe(200);
    expect(me.data).toMatchObject({ email: seller.email });
    expect(me.text).not.toContain("Pessoa Dona Ficticia");
  });

  it("não vira dono de pendência (e por isso não recebe o lembrete dela)", async () => {
    const created = await core.withOrg(panel.app, demo, (q) =>
      q.one<{ id: string }>("insert into follow_ups (organization_id, title, due_at, created_at) values ($1, 'Retornar', $2, $2) returning id", [demo, NOW]),
    );
    const result = await core.withOrg(panel.app, demo, (q) => core.assignFollowUp(q, created?.id ?? ID, seller.id, NOW));
    expect(result).toBe("owner_unavailable");
  });

  it("toda consulta que tira financeiro e auditor de chamadas e avisos também tira o comercial", () => {
    const root = path.resolve(import.meta.dirname, "../../../../../..");
    const files = ["packages/core/src/follow-ups.ts", "packages/tools/src/notify.ts", "packages/tools/src/tools/send_whatsapp.ts", "apps/panel/src/app/api/v1/follow-ups/owners/route.ts", "apps/panel/src/server/shapes.ts"];
    for (const file of files) {
      const source = readFileSync(path.join(root, file), "utf8");
      expect(source, file).toContain("role not in ('finance', 'auditor', 'commercial')");
      expect(source, file).not.toContain("role not in ('finance', 'auditor')");
    }
  });
});

describe("C3: o comercial usa o simulador de venda", () => {
  it("na demo recebe a vista do cliente, sem custo nem margem, e sem consultar custo", async () => {
    useDemo();
    const costs = vi.spyOn(core, "getInstallationCosts");
    onTestFinished(() => { costs.mockRestore(); });
    const result = await call(simulate, { method: "POST", cookie: seller.cookie, body });
    expect(result).toMatchObject({ status: 200, data: { simulation: { minutesPerMonth: 900 }, internal: null } });
    expect(JSON.stringify(result.data)).not.toMatch(/cost|margin|engine|cartesia|gemini|openai/i);
    expect(costs).not.toHaveBeenCalled();
  });

  it("na organização da plataforma também nunca recebe custo, nem com papel de plataforma forçado", async () => {
    await withSystem(panel.app, (q) => q.exec("update users set platform_role = 'admin' where id = $1", [platformSeller.id]));
    const row = await withSystem(panel.app, (q) => q.one<{ role: string | null }>("select platform_role as role from users where id = $1", [platformSeller.id]));
    expect(row?.role).toBeNull();
    const costs = vi.spyOn(core, "getInstallationCosts");
    onTestFinished(() => { costs.mockRestore(); });
    expect(await call(simulate, { method: "POST", cookie: platformSeller.cookie, body })).toMatchObject({ status: 200, data: { internal: null } });
    expect(costs).not.toHaveBeenCalled();
  });

  it("isolamento: comercial de uma empresa cliente (nem demo nem plataforma) é recusado", async () => {
    useDemo();
    expect(await call(simulate, { method: "POST", cookie: clientSeller, body })).toMatchObject({ status: 403, code: "platform_only" });
  });
});
