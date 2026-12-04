import { createVerify, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createGoogleAgenda, freeSlotsFrom, googleConsentUrl, serviceAccountKeyFile, zonedInstant } from "./agenda-google";
import { AgendaSlotTaken } from "./agenda";

const work = { timezone: "America/Sao_Paulo", workStart: "09:00", workEnd: "11:00", workDays: [1, 2, 3, 4, 5] };

describe("horários livres do Google Agenda", () => {
  it("converte a hora do expediente no fuso da agenda", () => {
    expect(zonedInstant(2026, 11, 18, 9 * 60, "America/Sao_Paulo").toISOString()).toBe("2026-11-18T12:00:00.000Z");
    expect(zonedInstant(2026, 7, 1, 9 * 60, "Europe/Lisbon").toISOString()).toBe("2026-07-01T08:00:00.000Z");
  });

  it("oferece o expediente menos o ocupado, só em dia de atendimento e dentro da janela", () => {
    // 2026-11-21 é sábado; 2026-11-20, sexta.
    const slots = freeSlotsFrom(work, new Date("2026-11-20T12:30:00Z"), new Date("2026-11-23T00:00:00Z"), 30, [{ start: new Date("2026-11-20T13:00:00Z"), end: new Date("2026-11-20T13:30:00Z") }]);
    expect(slots).toEqual([
      { startsAt: "2026-11-20T12:30:00.000Z", endsAt: "2026-11-20T13:00:00.000Z" },
      { startsAt: "2026-11-20T13:30:00.000Z", endsAt: "2026-11-20T14:00:00.000Z" },
    ]);
  });
});

describe("cliente do Google Agenda", () => {
  it("renova o acesso, consulta o ocupado e marca com a duração do atendimento", async () => {
    const seen: Array<{ url: string; method: string; body?: string; headers: Record<string, string> }> = [];
    const answers: unknown[] = [
      { access_token: "ya29.teste" },
      { calendars: { primary: { busy: [{ start: "2026-11-18T12:00:00Z", end: "2026-11-18T12:30:00Z" }] } } },
      { calendars: { primary: { busy: [] } } },
      { id: "ev1", start: { dateTime: "2026-11-18T12:30:00Z" }, end: { dateTime: "2026-11-18T13:30:00Z" } },
    ];
    const fetch = (async (url: string, init: { method: string; body?: string; headers: Record<string, string> }) => {
      seen.push({ url, method: init.method, body: init.body, headers: init.headers });
      return new Response(JSON.stringify(answers.shift()), { status: 200 });
    }) as unknown as typeof globalThis.fetch;
    const agenda = createGoogleAgenda(
      { clientId: "cid", clientSecret: "csecret", refreshToken: "rt", calendarId: "primary", slotMinutes: 30, services: [{ name: "Avaliação", durationMinutes: 60 }], ...work },
      { fetch, lookup: async () => ["142.250.0.1"] },
    );
    const free = await agenda.freeSlots({ serviceType: "Consulta", from: "2026-11-18T12:00:00Z", to: "2026-11-18T14:00:00Z", callId: "c1" });
    expect(free.slots.map((slot) => slot.startsAt)).toEqual(["2026-11-18T12:30:00.000Z", "2026-11-18T13:00:00.000Z", "2026-11-18T13:30:00.000Z"]);
    expect(seen[0]).toMatchObject({ url: "https://oauth2.googleapis.com/token", method: "POST" });
    expect(new URLSearchParams(seen[0]?.body)).toEqual(new URLSearchParams({ client_id: "cid", client_secret: "csecret", refresh_token: "rt", grant_type: "refresh_token" }));
    expect(seen[1]).toMatchObject({ url: "https://www.googleapis.com/calendar/v3/freeBusy", headers: { Authorization: "Bearer ya29.teste" } });

    expect(await agenda.book({ serviceType: "avaliação", startsAt: "2026-11-18T12:30:00Z", callId: "c1", attendeePhone: "+5511988887777", attendeeName: "Ana Souza", attendeeEmail: "ana@paoquente.com.br", company: "Padaria Pão Quente", process: "Cobrança" })).toEqual({ id: "ev1", startsAt: "2026-11-18T12:30:00Z" });
    expect(seen[2]?.url).toBe("https://www.googleapis.com/calendar/v3/freeBusy");
    expect(seen[3]?.url).toBe("https://www.googleapis.com/calendar/v3/calendars/primary/events");
    expect(JSON.parse(seen[3]?.body ?? "{}")).toMatchObject({
      summary: "avaliação — Ana Souza · +5511988887777",
      description: expect.stringContaining("E-mail: ana@paoquente.com.br\nEmpresa: Padaria Pão Quente\nProcesso a melhorar: Cobrança"),
      end: { dateTime: "2026-11-18T13:30:00.000Z" },
    });
  });

  it.each([
    { primary: { busy: [{ start: "2026-11-18T12:15:00Z", end: "2026-11-18T12:45:00Z" }] } },
    { primary: { errors: [{ reason: "notFound" }] } },
    {},
  ])("não grava visita quando há conflito ou disponibilidade desconhecida: %j", async (calendars) => {
    const writes: unknown[] = [];
    const fetch = (async (url: string, init: { body?: string }) => {
      if (url.includes("/token")) return Response.json({ access_token: "fake" });
      if (url.endsWith("/freeBusy")) return Response.json({ calendars });
      writes.push(JSON.parse(init.body ?? "{}"));
      return Response.json({ id: "visit-1", start: { dateTime: "2026-11-18T12:00:00Z" }, end: { dateTime: "2026-11-18T12:30:00Z" } });
    }) as unknown as typeof globalThis.fetch;
    const agenda = createGoogleAgenda({ clientId: "cid", clientSecret: "fake", refreshToken: "fake", calendarId: "primary", slotMinutes: 30, services: [], ...work }, { fetch, lookup: async () => ["142.250.0.1"] });
    await expect(agenda.book({ serviceType: "Visita", startsAt: "2026-11-18T12:00:00Z", callId: "c1" })).rejects.toThrow();
    expect(writes).toHaveLength(0);
  });

  it("conflito visto antes do POST é AgendaSlotTaken; disponibilidade desconhecida não é (R2)", async () => {
    const fetch = (async (url: string) => {
      if (url.includes("/token")) return Response.json({ access_token: "fake" });
      return Response.json({ calendars: { primary: { busy: [{ start: "2026-11-18T12:15:00Z", end: "2026-11-18T12:45:00Z" }] } } });
    }) as unknown as typeof globalThis.fetch;
    const agenda = createGoogleAgenda({ clientId: "cid", clientSecret: "fake", refreshToken: "fake", calendarId: "primary", slotMinutes: 30, services: [], ...work }, { fetch, lookup: async () => ["142.250.0.1"] });
    await expect(agenda.book({ serviceType: "Visita", startsAt: "2026-11-18T12:00:00Z", callId: "c1" })).rejects.toBeInstanceOf(AgendaSlotTaken);
    const unknown = createGoogleAgenda({ clientId: "cid", clientSecret: "fake", refreshToken: "fake", calendarId: "primary", slotMinutes: 30, services: [], ...work }, { fetch: (async (url: string) => url.includes("/token") ? Response.json({ access_token: "fake" }) : Response.json({ calendars: {} })) as unknown as typeof globalThis.fetch, lookup: async () => ["142.250.0.1"] });
    await expect(unknown.book({ serviceType: "Visita", startsAt: "2026-11-18T12:00:00Z", callId: "c1" })).rejects.not.toBeInstanceOf(AgendaSlotTaken);
  });

  it("cancela apagando o evento e avisando os convidados; a resposta sem corpo é sucesso", async () => {
    const seen: Array<{ url: string; method: string }> = [];
    const answers: Array<{ status: number; body: string }> = [
      { status: 200, body: JSON.stringify({ access_token: "ya29.teste" }) },
      { status: 204, body: "" },
      { status: 404, body: JSON.stringify({ error: { code: 404 } }) },
    ];
    const fetch = (async (url: string, init: { method: string }) => {
      seen.push({ url, method: init.method });
      const answer = answers.shift() ?? { status: 500, body: "" };
      return new Response(answer.status === 204 ? null : answer.body, { status: answer.status });
    }) as unknown as typeof globalThis.fetch;
    const agenda = createGoogleAgenda(
      { clientId: "cid", clientSecret: "csecret", refreshToken: "rt", calendarId: "primary", slotMinutes: 30, services: [], ...work },
      { fetch, lookup: async () => ["142.250.0.1"] },
    );
    await agenda.cancel?.({ appointmentId: "ev 1", callId: "c1" });
    expect(seen[1]).toEqual({ url: "https://www.googleapis.com/calendar/v3/calendars/primary/events/ev%201?sendUpdates=all", method: "DELETE" });
    await expect(agenda.cancel?.({ appointmentId: "sumiu", callId: "c1" })).rejects.toThrow(/404/);
  });

  it("pede o consentimento só com os escopos de eventos e ocupado/livre, e o token de renovação", () => {
    const url = new URL(googleConsentUrl({ clientId: "cid", redirectUri: "https://ozavo.example/api/v1/connectors/google/callback", state: "s" }));
    expect(url.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.freebusy");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("state")).toBe("s");
  });
});

describe("Google Agenda por conta de serviço", () => {
  // Chave gerada no teste: nenhuma conta de verdade.
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const clock = { now: () => new Date("2026-11-18T12:00:00Z") };

  it("troca um JWT assinado pela chave da conta pelo acesso, sem token de renovação", async () => {
    const seen: Array<{ url: string; body?: string; headers: Record<string, string> }> = [];
    const answers: unknown[] = [{ access_token: "ya29.conta" }, { calendars: { "agenda@exemplo.com": { busy: [] } } }];
    const fetch = (async (url: string, init: { body?: string; headers: Record<string, string> }) => {
      seen.push({ url, body: init.body, headers: init.headers });
      return new Response(JSON.stringify(answers.shift()), { status: 200 });
    }) as unknown as typeof globalThis.fetch;
    const agenda = createGoogleAgenda(
      { serviceAccount: { clientEmail: "ozavo@projeto-falso.iam.gserviceaccount.com", privateKey }, clock, calendarId: "agenda@exemplo.com", slotMinutes: 30, services: [], ...work },
      { fetch, lookup: async () => ["142.250.0.1"] },
    );
    await agenda.freeSlots({ serviceType: "Consulta", from: "2026-11-18T12:00:00Z", to: "2026-11-18T13:00:00Z", callId: "c1" });

    const form = new URLSearchParams(seen[0]?.body);
    expect(seen[0]?.url).toBe("https://oauth2.googleapis.com/token");
    expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    expect(form.has("refresh_token")).toBe(false);
    const [header = "", claims = "", signature = ""] = (form.get("assertion") ?? "").split(".");
    expect(createVerify("RSA-SHA256").update(`${header}.${claims}`).verify(publicKey, Buffer.from(signature, "base64url"))).toBe(true);
    expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
    expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual({
      iss: "ozavo@projeto-falso.iam.gserviceaccount.com",
      scope: "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.freebusy",
      aud: "https://oauth2.googleapis.com/token",
      iat: 1795003200,
      exp: 1795006800,
    });
    expect(seen[1]?.headers).toMatchObject({ Authorization: "Bearer ya29.conta" });
  });

  it("lê o arquivo JSON da conta e recusa o de cliente OAuth", () => {
    const file = { type: "service_account", project_id: "projeto-falso", client_email: "ozavo@projeto-falso.iam.gserviceaccount.com", private_key: privateKey };
    expect(serviceAccountKeyFile.parse(file)).toMatchObject({ client_email: file.client_email });
    expect(serviceAccountKeyFile.safeParse({ installed: { client_id: "cid" } }).success).toBe(false);
  });
});
