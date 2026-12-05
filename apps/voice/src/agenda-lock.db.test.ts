// A trava da agenda e a pendência pelo adaptador de banco REAL da voz: `serialQuery` sobre
// `autoCommitOrgQuery`, o mesmo `ctx.q` que `startCallSession` entrega às ferramentas (t766 R1/R4).
// A latência simulada do Google é o que expõe a corrida: sem ela as duas reservas quase nunca se cruzam.
import { withOrg, type OrgQuery } from "@ozavo/core";
import { autoCommitOrgQuery, runTool } from "@ozavo/tools";
import { afterAll, describe, expect, it } from "vitest";
import { createCall, createOrganization, openTestDbs } from "../../../packages/core/test/helpers";
import { contextoDaAgenda, crmSimulado } from "../../../packages/tools/test/agenda";
import { createGoogleAgenda } from "../../../packages/tools/src/connectors/agenda-google";
import { serializeAgendaWrites } from "../../../packages/tools/src/connectors/agenda-reservation";
import { createAgendaMarcar } from "../../../packages/tools/src/tools/agenda_marcar";
import { serialQuery } from "./call-session";

const { app, owner } = openTestDbs();
afterAll(async () => { await app.close(); await owner.close(); });

const LATENCIA_MS = 50;
const espera = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

describe("agenda pelo adaptador de banco da voz", () => {
  it("duas reservas concorrentes no mesmo calendário gravam uma visita só", async () => {
    const org = await createOrganization(app, "t770 trava voz");
    const occupied: Array<{ start: string; end: string }> = [];
    const fetch = (async (url: string, init: { body?: string }) => {
      if (url.includes("/token")) return Response.json({ access_token: "fake" });
      if (url.endsWith("/freeBusy")) { await espera(LATENCIA_MS); return Response.json({ calendars: { primary: { busy: [...occupied] } } }); }
      const body = JSON.parse(init.body ?? "{}") as { start: { dateTime: string }; end: { dateTime: string } };
      await espera(LATENCIA_MS);
      occupied.push({ start: body.start.dateTime, end: body.end.dateTime });
      return Response.json({ id: `visit-${occupied.length}`, start: body.start, end: body.end });
    }) as unknown as typeof globalThis.fetch;
    const client = () => serializeAgendaWrites(createGoogleAgenda({ clientId: "fake", clientSecret: "fake", refreshToken: "fake", calendarId: "primary", timezone: "UTC", workStart: "08:00", workEnd: "18:00", workDays: [1, 2, 3, 4, 5], slotMinutes: 60, services: [] }, { fetch, lookup: async () => ["142.250.0.1"] }), "t770-primary", serialQuery(autoCommitOrgQuery(app, org)));
    const results = await Promise.allSettled([
      client().book({ serviceType: "Visita", startsAt: "2026-12-04T12:00:00Z", callId: "c1" }),
      client().book({ serviceType: "Visita", startsAt: "2026-12-04T12:30:00Z", callId: "c2" }),
    ]);
    expect(occupied).toHaveLength(1);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
  });

  it("a transação da reserva não espera na fila de eventos da chamada", async () => {
    const q = serialQuery(autoCommitOrgQuery(app, await createOrganization(app, "t770 fila")));
    // Uma consulta lenta na fila (evento da chamada) não pode segurar a reserva, nem o contrário.
    const order: string[] = [];
    const slow = q.one("select pg_sleep(1)").then(() => order.push("fila"));
    await q.transaction!(tx => tx.one("select 1")).then(() => order.push("reserva"));
    await slow;
    expect(order).toEqual(["reserva", "fila"]);
  });

  it("falha no meio da pendência desfaz follow-up e evento (R4)", async () => {
    const org = await createOrganization(app, "t770 pendência atômica");
    const ctx = contextoDaAgenda();
    const callId = await createCall(app, org, ctx.clock.now());
    const agent = await withOrg(app, org, q => q.one<{ id: string }>("insert into agents (organization_id, name, instructions, greeting, engine) values ($1, 'Secretaria fictícia', 'Base aprovada', 'Olá', 'simulated') returning id", [org]));
    if (!agent) throw new Error("fixture");
    // A fila de tarefas cai depois do follow-up e do evento já gravados.
    const tasksDown = (q: OrgQuery): OrgQuery => {
      const guard = (sql: string) => { if (/insert into tasks/i.test(sql)) throw new Error("tasks indisponível"); };
      return {
        organizationId: q.organizationId,
        many: ((sql: string, params?: unknown[]) => { guard(sql); return q.many(sql, params); }) as OrgQuery["many"],
        one: ((sql: string, params?: unknown[]) => { guard(sql); return q.one(sql, params); }) as OrgQuery["one"],
        exec: (sql, params) => { guard(sql); return q.exec(sql, params); },
        ...(q.transaction && { transaction: <T>(fn: (tx: OrgQuery) => Promise<T>) => q.transaction!(tx => fn(tasksDown(tx))) }),
      };
    };
    ctx.organizationId = org;
    ctx.agentId = agent.id;
    ctx.callId = callId;
    ctx.q = serialQuery(tasksDown(autoCommitOrgQuery(app, org)));
    const agenda = crmSimulado();
    agenda.foraDoAr("timeout");
    const result = await createAgendaMarcar({ agenda }).run({ service_type: "Visita escolar", starts_at: "2026-11-18T14:00:00-03:00", confirmed: true }, ctx);
    expect(result.message).toContain("Não foi possível registrar a pendência");
    await withOrg(app, org, async q => {
      expect(await q.one("select count(*)::int as n from follow_ups where call_id = $1", [callId])).toEqual({ n: 0 });
      expect(await q.one("select count(*)::int as n from call_events where call_id = $1 and kind = 'follow_up_created'", [callId])).toEqual({ n: 0 });
    });
  });

  it("t772: trava ocupada além do prazo vira fala para quem ligou e evento na linha do tempo, sem pendência", async () => {
    const org = await createOrganization(app, "t772 trava ocupada");
    const ctx = contextoDaAgenda();
    const callId = await createCall(app, org, ctx.clock.now());
    ctx.organizationId = org;
    ctx.callId = callId;
    ctx.q = serialQuery(autoCommitOrgQuery(app, org));
    // Outra ligação da mesma empresa segura a trava da agenda, parada no "Google" até o portão abrir.
    let soltar = (): void => undefined;
    const portao = new Promise<void>(resolve => { soltar = resolve; });
    let chegou = (): void => undefined;
    const segurando = new Promise<void>(resolve => { chegou = resolve; });
    const lenta = crmSimulado();
    const marcarLento = lenta.book;
    lenta.book = async pedido => { chegou(); await portao; return marcarLento(pedido); };
    const outraLigacao = serializeAgendaWrites(lenta, "primary", serialQuery(autoCommitOrgQuery(app, org))).book({ serviceType: "Visita escolar", startsAt: "2026-11-18T09:00:00-03:00", callId: "outra" });
    await segurando;

    const agenda = crmSimulado();
    const result = await runTool(createAgendaMarcar({ agenda: serializeAgendaWrites(agenda, "primary", ctx.q, { lockTimeoutMs: 150 }) }), { service_type: "Visita escolar", starts_at: "2026-11-18T14:00:00-03:00", confirmed: true }, ctx);
    soltar();
    await outraLigacao;

    expect(result.ok).toBe(false);
    expect(result.message).toContain("a agenda estava ocupada");
    expect(result.message).toContain("NÃO diga que foi marcado");
    expect(result.message).not.toContain("não respondeu");
    // Quem ligou ouviu algo antes da espera, e nada chegou à agenda.
    expect(ctx.said).toEqual(["Um instante, estou marcando."]);
    expect(agenda.pedidos.marcacoes).toEqual([]);
    await withOrg(app, org, async q => {
      const evento = await q.one<{ payload: { ok: boolean; message: string; error?: string } }>("select payload from call_events where call_id = $1 and kind = 'tool_result'", [callId]);
      expect(evento?.payload).toMatchObject({ name: "agenda_marcar", ok: false });
      expect(evento?.payload.message).toContain("a agenda estava ocupada");
      expect(evento?.payload.error).toContain("AgendaLockBusy");
      expect(await q.one("select count(*)::int as n from follow_ups where call_id = $1", [callId])).toEqual({ n: 0 });
    });
  });
});
