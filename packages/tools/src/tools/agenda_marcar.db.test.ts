import { afterAll, describe, expect, it } from "vitest";
import { withOrg } from "@ozavo/core";
import { createCall, createOrganization, openTestDbs } from "../../../core/test/helpers";
import { contextoDaAgenda, crmSimulado } from "../../test/agenda";
import { autoCommitOrgQuery } from "../org-query";
import { createAgendaMarcar } from "./agenda_marcar";

const { app, owner } = openTestDbs();
afterAll(async () => { await app.close(); await owner.close(); });

describe("visita escolar sem confirmação de escrita", () => {
  it.each(["timeout", "missing_id"])("%s registra pendência, evento e tarefa humana no tenant", async (failure) => {
    const org = await createOrganization(app, "t765 visita pendente");
    const ctx = contextoDaAgenda();
    const callId = await createCall(app, org, ctx.clock.now());
    const agent = await withOrg(app, org, q => q.one<{ id: string }>("insert into agents (organization_id, name, instructions, greeting, engine) values ($1, 'Secretaria fictícia', 'Base aprovada', 'Olá', 'simulated') returning id", [org]));
    if (!agent) throw new Error("fixture");
    ctx.organizationId = org;
    ctx.agentId = agent.id;
    ctx.callId = callId;
    ctx.q = autoCommitOrgQuery(app, org);
    const agenda = crmSimulado();
    if (failure === "timeout") agenda.foraDoAr("timeout");
    else agenda.book = async () => ({ id: "", startsAt: "2026-11-18T14:00:00-03:00" });
    const result = await createAgendaMarcar({ agenda }).run({ service_type: "Visita escolar", starts_at: "2026-11-18T14:00:00-03:00", confirmed: true }, ctx);
    expect(result).toMatchObject({ ok: false, data: { followUpId: expect.any(String), taskId: expect.any(String) } });
    expect(result.message).toContain("NÃO diga que está marcado");
    await withOrg(app, org, async q => {
      expect(await q.one("select count(*)::int as n from follow_ups where call_id = $1 and status = 'open'", [callId])).toEqual({ n: 1 });
      expect(await q.one("select count(*)::int as n from tasks where call_id = $1 and kind = 'follow_up'", [callId])).toEqual({ n: 1 });
      expect(await q.one("select count(*)::int as n from call_events where call_id = $1 and kind = 'follow_up_created'", [callId])).toEqual({ n: 1 });
    });
  });
});
