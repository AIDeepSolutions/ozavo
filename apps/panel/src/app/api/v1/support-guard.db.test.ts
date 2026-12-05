import { withSystem } from "@ozavo/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, createOrganization, createUser, startPanel } from "../../../../test/kit";
import { GET as recording } from "./calls/[id]/recording/route";
import { GET as eventStream } from "./events/stream/route";
import { GET as listSurveys } from "./surveys/route";
import { DELETE as deleteTeamUser, PATCH as patchTeamUser } from "./team/users/[id]/route";
import { POST as enterSupport } from "./platform/tenants/[id]/support/route";

/**
 * t969 (revisão t952, A1/A2/A4 e pathname): a guarda do modo suporte vale para TODA rota que pega
 * sessão, não só as que passam por `handle`; o usuário de suporte da empresa não é gerido pelo dono.
 */
const panel = startPanel();
let platform: string;
let tenant: string;
let admin: { id: string; cookie: string };
let owner: { id: string; cookie: string };
const REASON = "Conferir a configuração da escola a pedido do dono";

const sessionCookie = (headers: Headers): string => {
  const line = headers.getSetCookie().find((cookie) => cookie.startsWith("oz_session="));
  if (!line) throw new Error("no session cookie");
  return line.split(";")[0] ?? "";
};
const enter = async (): Promise<string> => {
  const entered = await call(enterSupport, { method: "POST", cookie: admin.cookie, params: { id: tenant }, body: { reason: REASON } });
  expect(entered.status).toBe(200);
  return sessionCookie(entered.headers);
};
const refusals = () =>
  withSystem(panel.app, (q) => q.many<{ payload: { path: string; why: string } }>("select payload from organization_events where organization_id = $1 and kind = 'support_action_refused' order by at, id", [tenant]));
const standinId = async (): Promise<string> => {
  const row = await withSystem(panel.app, (q) => q.one<{ id: string }>("select id from users where organization_id = $1 and support_standin", [tenant]));
  if (!row) throw new Error("no stand-in");
  return row.id;
};

beforeAll(async () => {
  platform = await createOrganization(panel.app, "plataforma da guarda");
  await withSystem(panel.app, (q) => q.exec("update organizations set platform = true where id = $1", [platform]));
  admin = await createUser(panel.app, platform, "admin");
  tenant = await createOrganization(panel.app, "empresa da guarda");
  owner = await createUser(panel.app, tenant, "owner");
});
afterAll(() => panel.close());

describe("a guarda do suporte está em requireSession (A1 e A2)", () => {
  it("a gravação da chamada é recusada ao suporte e a recusa fica registrada", async () => {
    const support = await enter();
    const id = crypto.randomUUID();
    const path = `/api/v1/calls/${id}/recording`;
    const result = await call(recording as never, { cookie: support, params: { id }, path });
    expect([result.status, result.code]).toEqual([403, "support_personal_data"]);
    expect((await refusals()).some((row) => row.payload.path === path && row.payload.why === "personal_data")).toBe(true);
  });

  it("o fluxo de eventos (SSE) é recusado ao suporte, sem abrir o fluxo", async () => {
    const support = await enter();
    const response = await eventStream(new Request("https://panel.test/api/v1/events/stream", { headers: { cookie: support } }));
    // Sem a guarda, o fluxo abre (200, text/event-stream) e fica pendurado: cancela para não travar.
    await response.body?.cancel();
    expect(response.status).toBe(403);
    expect(response.headers.get("content-type") ?? "").not.toContain("text/event-stream");
  });

  it("a sessão comum continua ouvindo a gravação (404 de chamada que não existe, não 403) e abrindo o SSE", async () => {
    const id = crypto.randomUUID();
    expect((await call(recording as never, { cookie: owner.cookie, params: { id }, path: `/api/v1/calls/${id}/recording` })).status).toBe(404);
    const response = await eventStream(new Request("https://panel.test/api/v1/events/stream", { headers: { cookie: owner.cookie } }));
    await response.body?.cancel();
    expect(response.status).toBe(200);
  });
});

describe("o caminho é classificado já decodificado (pathname)", () => {
  it("/surveys/%69nvites cai na mesma classe que /surveys/invites", async () => {
    const support = await enter();
    expect((await call(listSurveys, { cookie: support, path: "/api/v1/surveys/invites" })).code).toBe("support_personal_data");
    const escaped = await call(listSurveys, { cookie: support, path: "/api/v1/surveys/%69nvites" });
    expect([escaped.status, escaped.code]).toEqual([403, "support_personal_data"]);
  });

  it("barra escapada, contrabarra e escape duplo no caminho são recusados, não adivinhados", async () => {
    const support = await enter();
    for (const path of ["/api/v1/surveys%2finvites", "/api/v1/surveys/%2569nvites", "/api/v1/team%5Cx"]) {
      const result = await call(listSurveys, { cookie: support, path });
      expect([result.status, result.code], path).toEqual([403, "support_protected"]);
    }
  });
});

describe("o usuário de suporte da empresa não é gerido pelo dono (A4)", () => {
  it("promover, reativar ou remover o usuário de suporte: 404; e a próxima sessão de suporte entra como admin", async () => {
    await enter();
    const id = await standinId();
    for (const body of [{ role: "owner" }, { disabled: false }]) {
      const result = await call(patchTeamUser, { method: "PATCH", cookie: owner.cookie, params: { id }, body });
      expect([result.status, result.code], JSON.stringify(body)).toEqual([404, "not_found"]);
    }
    expect((await call(deleteTeamUser, { method: "DELETE", cookie: owner.cookie, params: { id } })).status).toBe(404);
    // Mesmo que o papel tenha sido mexido por fora (estado de antes da correção), entrar de novo o repõe.
    await withSystem(panel.app, (q) => q.exec("update users set role = 'owner' where id = $1", [id]));
    await enter();
    const row = await withSystem(panel.app, (q) => q.one<{ role: string; disabled: boolean }>("select role, disabled_at is not null as disabled from users where id = $1", [id]));
    expect(row).toEqual({ role: "admin", disabled: true });
  });
});
