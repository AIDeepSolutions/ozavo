import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createApiKey } from "../src/api-keys";
import { countCallerData, eraseCaller } from "../src/erasures";
import { confirmFunnelImport } from "../src/funnel";
import type { OrgQuery } from "../src/types";
import { createVisit, reportVisit, saveVisitSettings, visitOverview, type VisitReportInput } from "../src/visits";
import { withOrg } from "../src/with-org";
import { createOrganization, openTestDbs } from "./helpers";

const { app, owner } = openTestDbs();
const dir = mkdtempSync(path.join(tmpdir(), "ozavo-visits-"));
// Relógio controlado: nenhum teste lê a hora real.
const at = new Date("2026-12-05T12:00:00Z");
const hours = (n: number): Date => new Date(at.getTime() + n * 3_600_000);
const VISIT_AT = hours(48);

let actor: string;
/** Empresa nova, com um dono e o módulo ligado (lembrete 24 h antes). */
async function school(enable = true, reminderHours = 24): Promise<string> {
  const org = await createOrganization(app, `visits ${randomUUID()}`);
  actor = randomUUID();
  await withOrg(app, org, async (q) => {
    await q.exec("insert into users (id,organization_id,name,email,password_hash,role) values ($1,$2,'Fictício',$3,'x','owner')", [actor, org, `${actor}@example.com`]);
    if (enable) await saveVisitSettings(q, { enabled: true, reminderHours }, actor, at);
  });
  return org;
}
const run = <T>(org: string, fn: (q: OrgQuery) => Promise<T>): Promise<T> => withOrg(app, org, fn);
const book = (org: string, phone = "+5531999990300", startsAt = VISIT_AT, extra: Record<string, string> = {}) =>
  run(org, (q) => createVisit(q, { guardianName: "Responsável Fictícia", phone, startsAt: startsAt.toISOString(), ...extra }, { userId: actor }, at));
const report = (org: string, id: string, input: VisitReportInput, when: Date) => run(org, (q) => reportVisit(q, id, input, { userId: actor }, when));
/** A fila como a tela a vê na hora `when`: tipo, motivo, situação e quando. */
const queueAt = async (org: string, when: Date) => (await run(org, (q) => visitOverview(q, when))).messages
  .map((m) => `${m.kind}:${m.reason}:${m.status}@${(m.dueAt.getTime() - at.getTime()) / 3_600_000}h`).sort();
/** Nada saiu da instalação: nem tarefa, aviso, ligação, pendência nem aprovação. */
const outward = (org: string) => run(org, (q) => q.one(
  `select (select count(*)::int from tasks) as tasks, (select count(*)::int from notifications) as notifications, (select count(*)::int from calls) as calls,
          (select count(*)::int from follow_ups) as follow_ups, (select count(*)::int from approvals) as approvals`));
const NOTHING = { tasks: 0, notifications: 0, calls: 0, follow_ups: 0, approvals: 0 };

afterAll(async () => { rmSync(dir, { recursive: true, force: true }); await app.close(); await owner.close(); });

describe("visits opt-in", () => {
  it("is off by default: nothing is recorded or shown until a company turns it on", async () => {
    const org = await school(false);
    expect(await run(org, (q) => visitOverview(q, at))).toEqual({ settings: { enabled: false, reminderHours: 24 }, visits: [], messages: [] });
    await expect(book(org)).rejects.toThrow("module_disabled");
    // O banco também recusa um lembrete fora de 1 a 168 horas.
    await expect(run(org, (q) => q.exec("insert into visit_settings (organization_id, enabled, reminder_hours, updated_at) values ($1, true, 0, $2)", [org, at]))).rejects.toMatchObject({ code: "23514" });
  });
});

describe("reminder and confirmation (C1)", () => {
  it("queues the confirmation now and the reminder at the configured hour, and only marks it as would-be-sent when the clock gets there", async () => {
    const org = await school(true, 24);
    const { visit } = await book(org);
    expect(visit.status).toBe("scheduled");
    // Na hora de marcar: a confirmação venceu (seria enviada), o lembrete espera 48 - 24 = 24 h.
    expect(await queueAt(org, at)).toEqual(["confirmation:scheduled:simulated@0h", "reminder:reminder_window:pending@24h"]);
    // Um minuto antes da hora configurada, ainda espera; na hora, seria enviado.
    expect(await queueAt(org, new Date(hours(24).getTime() - 60_000))).toContain("reminder:reminder_window:pending@24h");
    expect(await queueAt(org, hours(24))).toEqual(["confirmation:scheduled:simulated@0h", "reminder:reminder_window:simulated@24h"]);
    expect(await outward(org)).toEqual(NOTHING);
  });

  it("follows the company's reminder hours, skips a reminder that would already be late, and keeps it after the guardian confirms", async () => {
    const org = await school(true, 6);
    const { visit } = await book(org);
    expect(await queueAt(org, at)).toEqual(["confirmation:scheduled:simulated@0h", "reminder:reminder_window:pending@42h"]);
    await report(org, visit.id, { status: "confirmed" }, hours(1));
    expect(await queueAt(org, hours(42))).toEqual(["confirmation:scheduled:simulated@0h", "reminder:reminder_window:simulated@42h"]);
    // Visita daqui a 3 h com lembrete de 6 h: o lembrete já teria passado, só a confirmação entra.
    await book(org, "+5531999990301", hours(3));
    expect((await queueAt(org, at)).filter((m) => !m.endsWith("42h"))).toEqual(["confirmation:scheduled:simulated@0h", "confirmation:scheduled:simulated@0h"]);
  });

  it("blocks what would be sent to someone on the do-not-call list or who opted out", async () => {
    const org = await school();
    await run(org, (q) => q.exec("insert into do_not_call (organization_id, e164, reason) values ($1, '+5531999990302', 'opt_out')", [org]));
    await book(org, "+5531999990302");
    expect(await queueAt(org, hours(24))).toEqual(["confirmation:scheduled:blocked@0h", "reminder:reminder_window:blocked@24h"]);
  });

  it("blocks what would be sent to a contact who opted out only in the funnel (not on the do-not-call list)", async () => {
    const org = await school();
    const header = "nome,telefone,email,identificador,origem,estagio,interesse,ultimo_contato,base_contato,situacao,motivo_perda";
    await run(org, (q) => confirmFunnelImport(q, `${header}\nResponsável Fictícia,+5531999990304,,id,site,qualified,1º ano,,consentimento,active,`, actor, at));
    await run(org, (q) => q.exec("update funnel_contacts set opted_out = true where phone_e164 = '+5531999990304'"));
    expect(await run(org, (q) => q.one("select count(*)::int as n from do_not_call where e164 = '+5531999990304'"))).toEqual({ n: 0 });
    await book(org, "+5531999990304");
    expect(await queueAt(org, hours(24))).toEqual(["confirmation:scheduled:blocked@0h", "reminder:reminder_window:blocked@24h"]);
  });

  it("uses the real-send portão window when the school leaves test mode", async () => {
    const org = await school();
    await run(org, (q) => q.exec("insert into real_send_settings (organization_id, enabled, updated_at) values ($1, true, $2)", [org, at]));
    await run(org, (q) => q.exec("insert into outbound_policy (organization_id, enabled, window_start, window_end) values ($1, true, '13:00', '14:00')", [org]));
    await book(org, "+5531999990308");
    expect(await queueAt(org, at)).toEqual(["confirmation:scheduled:blocked@0h", "reminder:reminder_window:pending@24h"]);
  });

  it("replays the same request key without a second visit, and refuses the key for another request", async () => {
    const org = await school();
    const first = await book(org, "+5531999990303", VISIT_AT, { requestKey: "crm-1" });
    const again = await book(org, "+5531999990303", VISIT_AT, { requestKey: "crm-1" });
    expect(again).toEqual({ visit: first.visit, replay: true });
    await expect(book(org, "+5531999990303", hours(72), { requestKey: "crm-1" })).rejects.toThrow("idempotency_conflict");
    expect((await run(org, (q) => visitOverview(q, at))).visits).toHaveLength(1);
    expect(await queueAt(org, at)).toHaveLength(2);
  });

  it("refuses to replay the creation when the appointment reference differs, and replays when it is the same", async () => {
    const org = await school();
    const first = await book(org, "+5531999990305", VISIT_AT, { requestKey: "crm-ref", appointmentRef: "AG-1" });
    expect((await book(org, "+5531999990305", VISIT_AT, { requestKey: "crm-ref", appointmentRef: "AG-1" })).replay).toBe(true);
    expect(first.visit.appointmentRef).toBe("AG-1");
    await expect(book(org, "+5531999990305", VISIT_AT, { requestKey: "crm-ref", appointmentRef: "AG-2" })).rejects.toThrow("idempotency_conflict");
    await expect(book(org, "+5531999990305", VISIT_AT, { requestKey: "crm-ref" })).rejects.toThrow("idempotency_conflict");
  });

  it("refuses a request key across creating and reporting, in both directions", async () => {
    const org = await school();
    const { visit } = await book(org, "+5531999990306", VISIT_AT, { requestKey: "shared-1" });
    // A chave da criação não serve para relatar.
    await expect(report(org, visit.id, { status: "confirmed", requestKey: "shared-1" }, hours(1))).rejects.toThrow("idempotency_conflict");
    // A chave de um relato não serve para criar.
    await report(org, visit.id, { status: "confirmed", requestKey: "shared-2" }, hours(1));
    await expect(book(org, "+5531999990307", VISIT_AT, { requestKey: "shared-2" })).rejects.toThrow("idempotency_conflict");
    expect((await run(org, (q) => visitOverview(q, hours(1)))).visits).toHaveLength(1);
  });
});

describe("funnel signature by API key (R2)", () => {
  const header = "nome,telefone,email,identificador,origem,estagio,interesse,ultimo_contato,base_contato,situacao,motivo_perda";
  async function keyedBooking(disable: boolean): Promise<{ stage: string; events: number }> {
    const org = await school();
    const phone = "+5531999990350";
    await run(org, (q) => confirmFunnelImport(q, `${header}\nResponsável Fictícia,${phone},,id,site,qualified,1º ano,,consentimento,active,`, actor, at));
    const creator = randomUUID();
    await run(org, (q) => q.exec("insert into users (id,organization_id,name,email,password_hash,role) values ($1,$2,'Criador',$3,'x','owner')", [creator, org, `${creator}@example.com`]));
    const key = await run(org, (q) => createApiKey(q, { name: "escola", scopes: ["visits:report"], createdBy: creator }, at));
    if ("refused" in key) throw new Error("key refused");
    if (disable) await run(org, (q) => q.exec("update users set disabled_at = $2 where id = $1", [creator, at]));
    await run(org, (q) => createVisit(q, { guardianName: "Responsável Fictícia", phone, startsAt: VISIT_AT.toISOString(), requestKey: "k-r2" }, { apiKeyId: key.id }, at));
    return (await run(org, (q) => q.one<{ stage: string; events: number }>(
      `select o.stage, (select count(*)::int from funnel_stage_events e where e.opportunity_id = o.id and e.reason = 'visit_scheduled') as events
         from funnel_opportunities o join funnel_contacts c on c.id = o.contact_id where c.phone_e164 = $1`, [phone]))) as { stage: string; events: number };
  }

  it("moves the funnel stage on behalf of the key's creator while the creator is active", async () => {
    expect(await keyedBooking(false)).toEqual({ stage: "scheduled", events: 1 });
  });

  it("leaves the funnel stage alone when the key's creator was deactivated", async () => {
    expect(await keyedBooking(true)).toEqual({ stage: "qualified", events: 0 });
  });
});

describe("attendance and enrollment reported by the school (C2)", () => {
  it("no-show confirmed → invitation to a new time; rescheduling stops it and books again", async () => {
    const org = await school();
    const { visit } = await book(org);
    await expect(report(org, visit.id, { status: "no_show" }, hours(47))).rejects.toThrow("visit_not_started");
    const missed = await report(org, visit.id, { status: "no_show", requestKey: "school-1" }, hours(49));
    expect(missed.visit.status).toBe("no_show");
    expect(await queueAt(org, hours(49))).toContain("no_show_invite:no_show:simulated@49h");
    // Mesma chave: devolve sem mudar nada; outra situação com a mesma chave: recusa.
    expect((await report(org, visit.id, { status: "no_show", requestKey: "school-1" }, hours(50))).replay).toBe(true);
    await expect(report(org, visit.id, { status: "declined", requestKey: "school-1" }, hours(50))).rejects.toThrow("idempotency_conflict");
    // Saída "reagendamento": novo horário, nova confirmação e novo lembrete.
    const rebooked = await report(org, visit.id, { status: "scheduled", startsAt: hours(96).toISOString() }, hours(50));
    expect(rebooked.visit).toMatchObject({ status: "scheduled", startsAt: hours(96) });
    expect((await queueAt(org, hours(50))).filter((m) => m.includes("rescheduled") || m.includes("@72h"))).toEqual(["confirmation:rescheduled:simulated@50h", "reminder:reminder_window:pending@72h"]);
  });

  it("no-show → declined or human task are stops: nothing else is invited", async () => {
    const org = await school();
    const a = (await book(org, "+5531999990310")).visit;
    const b = (await book(org, "+5531999990311")).visit;
    await report(org, a.id, { status: "no_show" }, hours(49));
    await report(org, b.id, { status: "no_show" }, hours(49));
    expect((await report(org, a.id, { status: "declined" }, hours(50))).visit.next).toEqual([]);
    const human = await report(org, b.id, { status: "human_task" }, hours(50));
    expect(human.visit.next).toEqual(["enrolled", "declined", "closed"]);
    expect((await queueAt(org, hours(50))).filter((m) => m.startsWith("human_task"))).toEqual(["human_task:human_task:simulated@50h"]);
    await expect(report(org, a.id, { status: "scheduled", startsAt: hours(96).toISOString() }, hours(50))).rejects.toThrow("invalid_transition");
  });

  it("attended without enrollment → objection question; stops: enrolled, human negotiation or closed", async () => {
    const org = await school();
    const visits = await Promise.all(["+5531999990320", "+5531999990321", "+5531999990322"].map(async (phone) => (await book(org, phone)).visit));
    for (const v of visits) await report(org, v.id, { status: "attended" }, hours(49));
    expect((await queueAt(org, hours(49))).filter((m) => m.startsWith("post_visit"))).toEqual(Array(3).fill("post_visit_objection:attended:pending@73h"));
    const [enrolled, negotiating, closed] = visits as [typeof visits[0], typeof visits[0], typeof visits[0]];
    expect((await report(org, enrolled.id, { status: "enrolled" }, hours(50))).visit.next).toEqual([]);
    expect(await run(org, (q) => q.one<{ status: string }>("select status from school_visit_messages where visit_id = $1 and kind = 'post_visit_objection'", [enrolled.id]))).toEqual({ status: "canceled" });
    expect((await report(org, negotiating.id, { status: "negotiating" }, hours(50))).visit.next).toEqual(["enrolled", "closed"]);
    expect((await report(org, closed.id, { status: "closed" }, hours(50))).visit.next).toEqual([]);
    expect((await queueAt(org, hours(50))).filter((m) => m.startsWith("human_task"))).toEqual(["human_task:negotiating:simulated@50h"]);
    await expect(report(org, enrolled.id, { status: "attended" }, hours(51))).rejects.toThrow("invalid_transition");
    expect(await outward(org)).toEqual(NOTHING);
  });

  it("a change before the reminder cancels what had not gone out yet", async () => {
    const org = await school();
    const { visit } = await book(org);
    await report(org, visit.id, { status: "canceled" }, hours(1));
    expect(await queueAt(org, hours(30))).toEqual(["confirmation:scheduled:simulated@0h", "reminder:reminder_window:canceled@24h"]);
  });

  it("moves the linked funnel opportunity with the visit, without creating a second contact", async () => {
    const org = await school();
    const header = "nome,telefone,email,identificador,origem,estagio,interesse,ultimo_contato,base_contato,situacao,motivo_perda";
    await run(org, (q) => confirmFunnelImport(q, `${header}\nResponsável Fictícia,+5531999990330,,id,site,qualified,1º ano,,consentimento,active,`, actor, at));
    const { visit } = await book(org, "+5531999990330");
    expect(visit.opportunityId).not.toBeNull();
    const stage = () => run(org, (q) => q.one<{ stage: string; contacts: number }>(
      "select o.stage, (select count(*)::int from funnel_contacts) as contacts from funnel_opportunities o where o.id = $1", [visit.opportunityId]));
    expect(await stage()).toEqual({ stage: "scheduled", contacts: 1 });
    await report(org, visit.id, { status: "attended" }, hours(49));
    expect(await stage()).toEqual({ stage: "visited", contacts: 1 });
    await report(org, visit.id, { status: "enrolled" }, hours(50));
    expect(await stage()).toEqual({ stage: "enrolled", contacts: 1 });
    const trail = await run(org, (q) => q.many<{ to: string; reason: string }>(
      `select to_stage as "to", reason from funnel_stage_events where opportunity_id = $1 and reason like 'visit_%' order by event_no`, [visit.opportunityId]));
    expect(trail).toEqual([{ to: "scheduled", reason: "visit_scheduled" }, { to: "visited", reason: "visit_attended" }, { to: "negotiating", reason: "visit_enrolled" }, { to: "enrolled", reason: "visit_enrolled" }]);
  });

  it("is isolated per company", async () => {
    // `actor` é o dono da última empresa criada: a que marca é criada por último.
    const other = await school();
    const org = await school();
    const { visit } = await book(org);
    await expect(report(other, visit.id, { status: "confirmed" }, hours(1))).rejects.toThrow("not_found");
    expect((await run(other, (q) => visitOverview(q, at))).visits).toEqual([]);
  });
});

describe("visits and the data subject (C3)", () => {
  it("erasure of the phone removes the visits, their history and the simulated queue", async () => {
    const org = await school();
    const { visit } = await book(org, "+5531999990340");
    await book(org, "+5531999990341");
    await report(org, visit.id, { status: "confirmed" }, hours(1));
    expect(await run(org, (q) => countCallerData(q, { dir, phoneE164: "+5531999990340" }))).toMatchObject({ visits: 1 });
    expect(await run(org, (q) => eraseCaller(q, { dir, phoneE164: "+5531999990340", now: hours(2) }))).toMatchObject({ visits: 1 });
    const left = await owner.pool.query<{ visits: number; events: number; messages: number }>(
      `select (select count(*)::int from school_visits where organization_id = $1 and phone_e164 = '+5531999990340') as visits,
              (select count(*)::int from school_visit_events where visit_id = $2) as events,
              (select count(*)::int from school_visit_messages where visit_id = $2) as messages`, [org, visit.id]);
    expect(left.rows[0]).toEqual({ visits: 0, events: 0, messages: 0 });
    // A outra visita fica.
    expect((await run(org, (q) => visitOverview(q, hours(2)))).visits.map((v) => v.phone)).toEqual(["+5531999990341"]);
  });
});
