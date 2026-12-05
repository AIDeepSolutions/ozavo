import { afterAll, describe, expect, it } from "vitest";
import { recordEvent, withOrg } from "@ozavo/core";
import { createCall, createOrganization, openTestDbs, waitFor } from "../../../core/test/helpers";
import { autoCommitOrgQuery } from "../org-query";
import { AgendaLockBusy } from "./agenda";
import { createGoogleAgenda } from "./agenda-google";
import { AGENDA_MAX_CONNECTIONS, AgendaGate, serializeAgendaWrites } from "./agenda-reservation";

const { app, owner } = openTestDbs();
afterAll(async () => { await app.close(); await owner.close(); });

/**
 * Google falso com portão: a primeira gravação fica parada (segurando a trava) até `soltar()`, e `segurando`
 * resolve quando ela chegou ao POST. Sem espera por tempo: a ordem é dada pelos portões.
 */
function googleComPortao() {
  const gravados: string[] = [];
  let soltar = (): void => undefined;
  const portao = new Promise<void>(resolve => { soltar = resolve; });
  let chegou = (): void => undefined;
  const segurando = new Promise<void>(resolve => { chegou = resolve; });
  let primeira = true;
  const fetch = (async (url: string, init: { body?: string }) => {
    if (url.includes("/token")) return Response.json({ access_token: "fake" });
    if (url.endsWith("/freeBusy")) return Response.json({ calendars: { primary: { busy: [] } } });
    const body = JSON.parse(init.body ?? "{}") as { summary: string; start: { dateTime: string }; end: { dateTime: string } };
    if (primeira) { primeira = false; chegou(); await portao; }
    gravados.push(body.summary);
    return Response.json({ id: `visit-${gravados.length}`, start: body.start, end: body.end });
  }) as unknown as typeof globalThis.fetch;
  const agenda = () => createGoogleAgenda({ clientId: "fake", clientSecret: "fake", refreshToken: "fake", calendarId: "primary", timezone: "UTC", workStart: "08:00", workEnd: "18:00", workDays: [1, 2, 3, 4, 5], slotMinutes: 60, services: [] }, { fetch, lookup: async () => ["142.250.0.1"] });
  return { agenda, gravados, soltar: () => soltar(), segurando };
}

describe("trava da agenda por empresa (t772)", () => {
  it("duas empresas com a agenda `primary` não se bloqueiam", async () => {
    const [orgA, orgB] = [await createOrganization(app, "t772 empresa A"), await createOrganization(app, "t772 empresa B")];
    const google = googleComPortao();
    // Prazo curto de propósito: se a chave fosse só `primary`, a empresa B esperaria a trava da A e cairia em AgendaLockBusy.
    const a = serializeAgendaWrites(google.agenda(), "primary", autoCommitOrgQuery(app, orgA), { lockTimeoutMs: 200 });
    const b = serializeAgendaWrites(google.agenda(), "primary", autoCommitOrgQuery(app, orgB), { lockTimeoutMs: 200 });
    const reservaA = a.book({ serviceType: "Visita A", startsAt: "2026-12-04T12:00:00Z", callId: "c1" });
    await google.segurando;
    // A empresa A está com a trava dela, parada no Google; a B grava mesmo assim.
    await expect(b.book({ serviceType: "Visita B", startsAt: "2026-12-04T12:00:00Z", callId: "c2" })).resolves.toMatchObject({ id: "visit-1" });
    expect(google.gravados).toEqual(["Visita B"]);
    google.soltar();
    await expect(reservaA).resolves.toMatchObject({ id: "visit-2" });
  });

  it("mesma empresa e mesma agenda: quem espera além do lock_timeout recebe AgendaLockBusy e nada dele chega à agenda", async () => {
    const org = await createOrganization(app, "t772 mesma empresa");
    const google = googleComPortao();
    const client = () => serializeAgendaWrites(google.agenda(), "primary", autoCommitOrgQuery(app, org), { lockTimeoutMs: 150 });
    const primeira = client().book({ serviceType: "Primeira", startsAt: "2026-12-04T12:00:00Z", callId: "c1" });
    await google.segurando;
    await expect(client().book({ serviceType: "Segunda", startsAt: "2026-12-04T14:00:00Z", callId: "c2" })).rejects.toBeInstanceOf(AgendaLockBusy);
    await expect(client().reschedule({ appointmentId: "visit-9", startsAt: "2026-12-04T15:00:00Z", callId: "c2" })).rejects.toBeInstanceOf(AgendaLockBusy);
    await expect(client().cancel!({ appointmentId: "visit-9", callId: "c2" })).rejects.toBeInstanceOf(AgendaLockBusy);
    expect(google.gravados).toEqual([]);
    google.soltar();
    await expect(primeira).resolves.toMatchObject({ id: "visit-1" });
    expect(google.gravados).toEqual(["Primeira"]);
    // A trava saiu com a transação: a próxima reserva da mesma empresa passa.
    await expect(client().book({ serviceType: "Terceira", startsAt: "2026-12-04T16:00:00Z", callId: "c3" })).resolves.toMatchObject({ id: "visit-2" });
  });

  it("o lock_timeout vale só na transação da trava: a conexão volta ao pool sem ele", async () => {
    const org = await createOrganization(app, "t772 set local");
    const google = googleComPortao();
    google.soltar();
    await serializeAgendaWrites(google.agenda(), "primary", autoCommitOrgQuery(app, org), { lockTimeoutMs: 150 }).book({ serviceType: "Visita", startsAt: "2026-12-04T12:00:00Z", callId: "c1" });
    const timeouts = await Promise.all(Array.from({ length: 12 }, () => withOrg(app, org, q => q.one<{ v: string }>("select current_setting('lock_timeout') as v"))));
    expect(new Set(timeouts.map(row => row?.v))).toEqual(new Set(["0"]));
  });
});

/**
 * Google falso lento: TODA gravação fica parada no POST até `soltar()`. `noGoogle` conta quantas estão paradas
 * agora (cada uma segura a conexão da sua transação) e `maximo` o pico.
 */
function googleLento() {
  const gravados: string[] = [];
  let soltar = (): void => undefined;
  const portao = new Promise<void>(resolve => { soltar = resolve; });
  const estado = { noGoogle: 0, maximo: 0 };
  const fetch = (async (url: string, init: { body?: string }) => {
    if (url.includes("/token")) return Response.json({ access_token: "fake" });
    if (url.endsWith("/freeBusy")) return Response.json({ calendars: { primary: { busy: [] } } });
    const body = JSON.parse(init.body ?? "{}") as { summary: string; start: { dateTime: string }; end: { dateTime: string } };
    estado.noGoogle += 1;
    estado.maximo = Math.max(estado.maximo, estado.noGoogle);
    await portao;
    estado.noGoogle -= 1;
    gravados.push(body.summary);
    return Response.json({ id: `visit-${gravados.length}`, start: body.start, end: body.end });
  }) as unknown as typeof globalThis.fetch;
  const agenda = () => createGoogleAgenda({ clientId: "fake", clientSecret: "fake", refreshToken: "fake", calendarId: "primary", timezone: "UTC", workStart: "08:00", workEnd: "18:00", workDays: [1, 2, 3, 4, 5], slotMinutes: 60, services: [] }, { fetch, lookup: async () => ["142.250.0.1"] });
  return { agenda, gravados, estado, soltar: () => soltar() };
}

/**
 * Começa a gravar um evento de chamada enquanto as reservas estão paradas no Google e diz se ele gravou em até 2 s.
 * O prazo só existe para o teste terminar com o código antigo: lá o pool está vazio e o `recordEvent` espera até
 * alguém soltar a conexão. `gravou` é devolvido para o teste esperar DEPOIS de soltar o Google.
 */
async function gravaEventoDurante(orgDaLigacao: string): Promise<{ resultado: "gravou" | "pool esgotado"; gravou: Promise<"gravou"> }> {
  const callId = await createCall(app, orgDaLigacao, new Date("2026-12-05T12:00:00Z"));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const esgotado = new Promise<"pool esgotado">(resolve => { timer = setTimeout(() => resolve("pool esgotado"), 2000); });
  const gravou = withOrg(app, orgDaLigacao, q => recordEvent(q, callId, "tool_called", { name: "t935" }, new Date("2026-12-05T12:00:01Z"))).then(() => "gravou" as const);
  const resultado = await Promise.race([gravou, esgotado]);
  clearTimeout(timer);
  return { resultado, gravou };
}

describe("reservas lentas não esvaziam o pool (t932 M1)", () => {
  it("12 empresas reservando ao mesmo tempo, Google lento: o evento da ligação continua gravando", async () => {
    const empresas = await Promise.all(Array.from({ length: 12 }, (_, i) => createOrganization(app, `t935 empresa ${i}`)));
    const ligacao = await createOrganization(app, "t935 ligação");
    const google = googleLento();
    const gate = new AgendaGate();
    const reservas = empresas.map((org, i) =>
      serializeAgendaWrites(google.agenda(), "primary", autoCommitOrgQuery(app, org), { gate, lockTimeoutMs: 60_000 }).book({ serviceType: `Visita ${i}`, startsAt: "2026-12-04T12:00:00Z", callId: `c${i}` }),
    );
    await waitFor(() => google.estado.noGoogle >= AGENDA_MAX_CONNECTIONS, "as primeiras reservas chegarem ao Google");
    const evento = await gravaEventoDurante(ligacao);
    const noGoogleNaHora = google.estado.noGoogle;
    google.soltar();
    await evento.gravou;
    await expect(Promise.all(reservas)).resolves.toHaveLength(12);
    expect(evento.resultado).toBe("gravou");
    // Só o teto fala com o Google de cada vez; as outras esperam em memória, sem conexão.
    expect(noGoogleNaHora).toBe(AGENDA_MAX_CONNECTIONS);
    expect(google.gravados).toHaveLength(12);
    expect(google.estado.maximo).toBe(AGENDA_MAX_CONNECTIONS);
    expect(gate.active).toBe(0);
  }, 20_000);

  it("12 reservas da MESMA empresa e agenda: uma por vez no Google, e as que esperam não seguram conexão", async () => {
    const org = await createOrganization(app, "t935 mesma agenda");
    const ligacao = await createOrganization(app, "t935 ligação 2");
    const google = googleLento();
    const gate = new AgendaGate();
    const reservas = Array.from({ length: 12 }, (_, i) =>
      serializeAgendaWrites(google.agenda(), "primary", autoCommitOrgQuery(app, org), { gate, lockTimeoutMs: 60_000 }).book({ serviceType: `Visita ${i}`, startsAt: "2026-12-04T12:00:00Z", callId: `c${i}` }),
    );
    await waitFor(() => google.estado.noGoogle >= 1, "a primeira reserva chegar ao Google");
    const evento = await gravaEventoDurante(ligacao);
    const noGoogleNaHora = google.estado.noGoogle;
    google.soltar();
    await evento.gravou;
    await expect(Promise.all(reservas)).resolves.toHaveLength(12);
    expect(evento.resultado).toBe("gravou");
    expect(noGoogleNaHora).toBe(1);
    // Serializou: nunca duas da mesma agenda no Google ao mesmo tempo, e na ordem de chegada.
    expect(google.estado.maximo).toBe(1);
    expect(google.gravados).toEqual(Array.from({ length: 12 }, (_, i) => `Visita ${i}`));
  }, 20_000);

  it("dois processos (portões separados), mesma empresa e agenda: a trava do banco ainda serializa e o lock_timeout ainda fala", async () => {
    const org = await createOrganization(app, "t935 dois processos");
    const google = googleComPortao();
    const processoA = new AgendaGate();
    const processoB = new AgendaGate();
    const primeira = serializeAgendaWrites(google.agenda(), "primary", autoCommitOrgQuery(app, org), { gate: processoA, lockTimeoutMs: 150 }).book({ serviceType: "Primeira", startsAt: "2026-12-04T12:00:00Z", callId: "c1" });
    await google.segurando;
    // O processo B não vê a fila do A: espera a trava do Postgres, e o lock_timeout a encerra.
    await expect(serializeAgendaWrites(google.agenda(), "primary", autoCommitOrgQuery(app, org), { gate: processoB, lockTimeoutMs: 150 }).book({ serviceType: "Segunda", startsAt: "2026-12-04T14:00:00Z", callId: "c2" })).rejects.toBeInstanceOf(AgendaLockBusy);
    expect(google.gravados).toEqual([]);
    expect(processoB.active).toBe(0);
    google.soltar();
    await expect(primeira).resolves.toMatchObject({ id: "visit-1" });
  });
});

describe("reserva serializada por calendário", () => {
  it("duas conexões autocommit e chamadas concorrentes não gravam duas visitas sobrepostas", async () => {
    const org = await createOrganization(app, "t765 agenda");
    const occupied: Array<{ start: string; end: string }> = [];
    const fetch = (async (url: string, init: { body?: string }) => {
      if (url.includes("/token")) return Response.json({ access_token: "fake" });
      if (url.endsWith("/freeBusy")) return Response.json({ calendars: { primary: { busy: [...occupied] } } });
      const body = JSON.parse(init.body ?? "{}") as { start: { dateTime: string }; end: { dateTime: string } };
      // Se leitura + escrita não estiverem na mesma trava, as duas leituras veem [] antes de gravar.
      await new Promise<void>(resolve => setImmediate(resolve));
      occupied.push({ start: body.start.dateTime, end: body.end.dateTime });
      return Response.json({ id: `visit-${occupied.length}`, start: body.start, end: body.end });
    }) as unknown as typeof globalThis.fetch;
    const client = () => serializeAgendaWrites(createGoogleAgenda({ clientId: "fake", clientSecret: "fake", refreshToken: "fake", calendarId: "primary", timezone: "UTC", workStart: "08:00", workEnd: "18:00", workDays: [1, 2, 3, 4, 5], slotMinutes: 60, services: [] }, { fetch, lookup: async () => ["142.250.0.1"] }), "t765-primary", autoCommitOrgQuery(app, org));
    const results = await Promise.allSettled([
      client().book({ serviceType: "Visita", startsAt: "2026-12-04T12:00:00Z", callId: "c1" }),
      client().book({ serviceType: "Visita", startsAt: "2026-12-04T12:30:00Z", callId: "c2" }),
    ]);
    expect(occupied).toHaveLength(1);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(r => r.status === "rejected")).toHaveLength(1);
  });

  it("transaction do adaptador confirma tudo junto e desfaz erro", async () => {
    const org = await createOrganization(app, "t765 transação");
    const q = autoCommitOrgQuery(app, org);
    await expect(q.transaction!(async tx => {
      await tx.exec("insert into settings (organization_id, key, value) values ($1, 't765.atomic', 'true')", [org]);
      throw new Error("rollback");
    })).rejects.toThrow("rollback");
    expect(await withOrg(app, org, tx => tx.one("select 1 from settings where key = 't765.atomic'"))).toBeNull();
  });
});
