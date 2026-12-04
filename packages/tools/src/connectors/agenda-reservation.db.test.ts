import { afterAll, describe, expect, it } from "vitest";
import { withOrg } from "@ozavo/core";
import { createOrganization, openTestDbs } from "../../../core/test/helpers";
import { autoCommitOrgQuery } from "../org-query";
import { createGoogleAgenda } from "./agenda-google";
import { serializeAgendaWrites } from "./agenda-reservation";

const { app, owner } = openTestDbs();
afterAll(async () => { await app.close(); await owner.close(); });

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
