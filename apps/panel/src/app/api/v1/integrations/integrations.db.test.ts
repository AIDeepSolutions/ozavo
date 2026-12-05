import { INTEGRATION_REPROCESS_TASK, withOrg } from "@ozavo/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, createOrganization, createUser, startPanel } from "../../../../../test/kit";
import { POST as inbound } from "./inbound/route";
import { POST as events } from "./events/route";
import { GET as listExceptions } from "./exceptions/route";
import { POST as actOnException } from "./exceptions/[id]/route";

const panel = startPanel();
let org: string;
let owner: Awaited<ReturnType<typeof createUser>>;
let operator: Awaited<ReturnType<typeof createUser>>;
const input = { source: "erp:csv", event: "enrollment.updated", version: 1, externalId: "aluno-1", idempotencyKey: "k-1", data: { status: "enrolled" } };
const enable = (): Promise<unknown> => withOrg(panel.app, org, (q) => q.exec("insert into settings (organization_id, key, value) values ($1, 'integration.erp:csv.enabled', 'true'::jsonb) on conflict (organization_id, key) do update set value = 'true'::jsonb", [org]));

beforeAll(async () => {
  org = await createOrganization(panel.app, "rf12 rotas");
  owner = await createUser(panel.app, org, "owner");
  operator = await createUser(panel.app, org, "operator");
});
afterAll(() => panel.close());

describe("rotas de integração RF-12", () => {
  it("com a chave desligada (padrão) as duas rotas recusam com 409 e nada é gravado", async () => {
    for (const route of [events, inbound]) {
      const result = await call(route, { method: "POST", cookie: owner.cookie, body: input });
      expect(result.status).toBe(409);
      expect(result.code).toBe("integration_disabled");
    }
    expect(await withOrg(panel.app, org, (q) => q.one<{ n: string }>("select (select count(*) from integration_events) + (select count(*) from inbound_events) as n"))).toEqual({ n: "0" });
  });

  it("papel sem permissão de configurar não escreve nem lê a fila", async () => {
    await enable();
    expect((await call(events, { method: "POST", cookie: operator.cookie, body: input })).status).toBe(403);
    expect((await call(listExceptions, { cookie: operator.cookie })).status).toBe(403);
  });

  it("com a chave ligada grava uma vez e repete sem duplicar (idempotência entrada e saída)", async () => {
    await enable();
    const first = await call(events, { method: "POST", cookie: owner.cookie, body: input });
    const again = await call(events, { method: "POST", cookie: owner.cookie, body: input });
    expect(first.data).toMatchObject({ accepted: true, replay: false });
    expect(again.data).toMatchObject({ accepted: true, replay: true });
    const inb = await call(inbound, { method: "POST", cookie: owner.cookie, body: input });
    expect((await call(inbound, { method: "POST", cookie: owner.cookie, body: input })).data).toMatchObject({ accepted: true, id: (inb.data as { id: string }).id, replay: true });
    expect(await withOrg(panel.app, org, (q) => q.one<{ n: string }>("select count(*) as n from integration_events"))).toEqual({ n: "1" });
  });

  it("versão desconhecida em events E em inbound vira exceção que sobrevive (não é desfeita pelo erro) e reprocessar enfileira a tarefa", async () => {
    await enable();
    const bad = { ...input, version: 9, idempotencyKey: "k-bad", externalId: "aluno-9" };
    for (const route of [events, inbound]) {
      const result = await call(route, { method: "POST", cookie: owner.cookie, body: bad });
      expect(result.status).toBe(200);
      expect(result.data).toMatchObject({ accepted: false, reason: expect.stringContaining("Unsupported integration event version") });
    }
    const listed = (await call(listExceptions, { cookie: owner.cookie })).data as { exceptions: Array<{ id: string; status: string }> };
    expect(listed.exceptions).toHaveLength(2);
    const id = listed.exceptions[0]?.id ?? "";
    expect((await call(actOnException, { method: "POST", cookie: owner.cookie, params: { id }, body: { action: "reprocess" } })).data).toMatchObject({ status: "queued" });
    const tasks = await withOrg(panel.app, org, (q) => q.many<{ payload: { exceptionId: string } }>("select payload from tasks where kind = $1", [INTEGRATION_REPROCESS_TASK]));
    expect(tasks.map((t) => t.payload.exceptionId)).toEqual([id]);
  });
});
