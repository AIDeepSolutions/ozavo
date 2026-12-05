import { afterAll, describe, expect, it } from "vitest";
import { withOrg } from "@ozavo/core";
import { createOrganization, openTestDbs } from "../../../core/test/helpers";
import { autoCommitOrgQuery } from "../org-query";
import { AgendaLockBusy } from "./agenda";
import { createGoogleAgenda } from "./agenda-google";
import { serializeAgendaWrites } from "./agenda-reservation";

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
