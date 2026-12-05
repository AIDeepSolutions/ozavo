import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrg } from "@ozavo/core";
import { NOW, call, createOrganization, createUser, startPanel } from "../../../../test/kit";
import { GET as overview, POST as create, PUT as settings } from "./visits/route";
import { POST as report } from "./visits/[id]/route";
import { POST as createKey } from "./api-keys/route";
import { POST as erase } from "./privacy/erasure/route";
import { POST as erasePreview } from "./privacy/erasure/preview/route";
import { POST as exportData } from "./privacy/export/route";

const panel = startPanel();
const PHONE = "+5531999990400";
const later = (hours: number): string => new Date(NOW.getTime() + hours * 3_600_000).toISOString();
const visit = (phone = PHONE) => ({ guardianName: "Responsável Fictícia", phone, startsAt: later(48) });
const bearer = (token: string, key?: string): Record<string, string> => ({ authorization: `Bearer ${token}`, ...(key ? { "idempotency-key": key } : {}) });
let owner: string; let admin: string; let manager: string; let attendant: string; let outsider: string; let org: string;
const denied: Record<string, string> = {};
beforeAll(async () => {
  org = await createOrganization(panel.app, "Visits API");
  owner = (await createUser(panel.app, org, "owner")).cookie;
  admin = (await createUser(panel.app, org, "admin")).cookie;
  manager = (await createUser(panel.app, org, "manager")).cookie;
  attendant = (await createUser(panel.app, org, "attendant")).cookie;
  for (const role of ["operator", "finance", "auditor", "commercial"] as const) denied[role] = (await createUser(panel.app, org, role)).cookie;
  outsider = (await createUser(panel.app, await createOrganization(panel.app, "Other school"), "owner")).cookie;
});
afterAll(() => panel.close());

describe("visits API: roles (C3)", () => {
  it("lets owner and admin configure, the manager and the attendant operate, and refuses every other role with 403", async () => {
    expect((await call(overview)).status).toBe(401);
    for (const [role, cookie] of Object.entries(denied)) {
      expect([role, (await call(overview, { cookie })).status]).toEqual([role, 403]);
      expect([role, (await call(create, { method: "POST", cookie, body: visit() })).status]).toEqual([role, 403]);
      expect([role, (await call(report, { method: "POST", cookie, params: { id: "00000000-0000-4000-8000-000000000000" }, body: { status: "confirmed" } })).status]).toEqual([role, 403]);
      expect([role, (await call(settings, { method: "PUT", cookie, body: { enabled: true } })).status]).toEqual([role, 403]);
    }
    expect((await call(overview, { cookie: manager })).data).toMatchObject({ settings: { enabled: false }, visits: [], messages: [] });
    expect((await call(create, { method: "POST", cookie: owner, body: visit() })).code).toBe("module_disabled");
    expect((await call(settings, { method: "PUT", cookie: manager, body: { enabled: true } })).status).toBe(403);
    expect((await call(overview, { cookie: attendant })).status).toBe(200);
    expect((await call(settings, { method: "PUT", cookie: attendant, body: { enabled: true } })).status).toBe(403);
    expect((await call(settings, { method: "PUT", cookie: admin, body: { enabled: true, reminderHours: 24 } })).status).toBe(200);
  });
});

describe("visits API: school reports, panel and API key (C2)", () => {
  it("records from the panel, reports attendance and builds the simulated queue without talking to anything outside", async () => {
    const created = await call(create, { method: "POST", cookie: manager, body: visit(), headers: { "idempotency-key": "panel-1" } });
    expect(created.status).toBe(200);
    const id = (created.data as { visit: { id: string } }).visit.id;
    expect((await call(create, { method: "POST", cookie: manager, body: visit(), headers: { "idempotency-key": "panel-1" } })).data).toMatchObject({ replay: true, visit: { id } });
    expect((await call(report, { method: "POST", cookie: manager, params: { id }, body: { status: "attended" } })).code).toBe("visit_not_started");
    panel.clock.at = new Date(later(49));
    expect((await call(report, { method: "POST", cookie: owner, params: { id }, body: { status: "attended" } })).data).toMatchObject({ visit: { status: "attended", next: ["enrolled", "negotiating", "closed", "human_task"] } });
    const queue = (await call(overview, { cookie: owner })).data as { messages: Array<{ kind: string; status: string }> };
    expect(queue.messages.map((m) => `${m.kind}:${m.status}`).sort()).toEqual(["confirmation:simulated", "post_visit_objection:simulated", "reminder:simulated"]);
    // Outra empresa (com o módulo desligado) não alcança a visita.
    expect((await call(report, { method: "POST", cookie: outsider, params: { id }, body: { status: "enrolled" } })).code).toBe("module_disabled");
    // O atendimento registra, informa a situação e remarca.
    const byAttendant = await call(create, { method: "POST", cookie: attendant, body: visit("+5531999990402"), headers: { "idempotency-key": "panel-attendant-1" } });
    expect(byAttendant.status).toBe(200);
    const other = (byAttendant.data as { visit: { id: string } }).visit.id;
    expect((await call(report, { method: "POST", cookie: attendant, params: { id: other }, body: { status: "confirmed" } })).data).toMatchObject({ visit: { status: "confirmed" } });
    expect((await call(report, { method: "POST", cookie: attendant, params: { id: other }, body: { status: "scheduled", startsAt: later(96) } })).data).toMatchObject({ visit: { status: "scheduled", startsAt: later(96) } });
    panel.clock.at = NOW;
    expect(panel.voice.requests).toEqual([]);
  });

  it("takes visits and attendance from a school system with a visits:report key and a required Idempotency-Key", async () => {
    const key = (await call(createKey, { method: "POST", cookie: owner, body: { name: "sistema da escola", scopes: ["visits:report"] } })).data as { token: string };
    const other = (await call(createKey, { method: "POST", cookie: owner, body: { name: "crm", scopes: ["calls:outbound"] } })).data as { token: string };
    const phone = "+5531999990401";
    expect((await call(create, { method: "POST", body: visit(phone), headers: bearer(other.token, "k-0") })).status).toBe(403);
    expect((await call(create, { method: "POST", body: visit(phone), headers: bearer(key.token) })).code).toBe("idempotency_key_required");
    const first = await call(create, { method: "POST", body: visit(phone), headers: bearer(key.token, "school-visit-1") });
    expect(first.status).toBe(201);
    const id = (first.data as { visit: { id: string } }).visit.id;
    const again = await call(create, { method: "POST", body: visit(phone), headers: bearer(key.token, "school-visit-1") });
    expect([again.status, (again.data as { replay: boolean }).replay]).toEqual([200, true]);
    panel.clock.at = new Date(later(49));
    expect((await call(report, { method: "POST", params: { id }, body: { status: "no_show" }, headers: bearer(key.token) })).code).toBe("idempotency_key_required");
    const missed = await call(report, { method: "POST", params: { id }, body: { status: "no_show" }, headers: bearer(key.token, "school-report-1") });
    expect(missed.data).toMatchObject({ replay: false, visit: { status: "no_show" } });
    expect((await call(report, { method: "POST", params: { id }, body: { status: "no_show" }, headers: bearer(key.token, "school-report-1") })).data).toMatchObject({ replay: true });
    expect((await call(report, { method: "POST", params: { id }, body: { status: "declined" }, headers: bearer(key.token, "school-report-1") })).code).toBe("idempotency_conflict");
    const events = await withOrg(panel.app, org, (q) => q.many<{ to: string; key: string | null }>(`select to_status as "to", reported_by_key_id::text as key from school_visit_events where visit_id = $1 order by at`, [id]));
    expect(events.map((e) => [e.to, e.key !== null])).toEqual([["scheduled", true], ["no_show", true]]);
    const queue = (await call(overview, { cookie: owner })).data as { messages: Array<{ visitId: string; kind: string }> };
    expect(queue.messages.filter((m) => m.visitId === id).map((m) => m.kind).sort()).toEqual(["confirmation", "no_show_invite", "reminder"]);
    panel.clock.at = NOW;
    expect(panel.voice.requests).toEqual([]);
  });
});

describe("visits API: data subject (C3)", () => {
  it("exports and erases the visits of the phone", async () => {
    const exported = await call(exportData, { method: "POST", cookie: owner, body: { phone: PHONE } });
    expect(exported.data).toMatchObject({ counts: { visits: 1 } });
    expect(exported.text).toContain("school_visit"); expect(exported.text).toContain("post_visit_objection");
    expect((await call(erasePreview, { method: "POST", cookie: owner, body: { phone: PHONE } })).data).toMatchObject({ visits: 1 });
    expect((await call(erase, { method: "POST", cookie: owner, body: { phone: PHONE } })).data).toMatchObject({ visits: 1 });
    expect(await withOrg(panel.app, org, (q) => q.many("select * from school_visits where phone_e164 = $1", [PHONE]))).toEqual([]);
  });
});
