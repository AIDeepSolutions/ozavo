import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { COLLECTION_CSV_COLUMNS, closeCollectionTask, collectionIndicators, collectionOverview, confirmCollectionImport, previewCollectionImport, previewCollectionPlan, recordCollectionAction, saveCollectionSettings } from "../src/collection";
import { COLLECTION_DISCLAIMER_VERSION, collectionRulesSchema } from "../src/collection-rules";
import { countCallerData, eraseCaller } from "../src/erasures";
import type { OrgQuery } from "../src/types";
import { withOrg } from "../src/with-org";
import { createOrganization, openTestDbs } from "./helpers";

const { app, owner } = openTestDbs();
const dir = mkdtempSync(path.join(tmpdir(), "ozavo-collection-"));
const at = new Date("2026-12-04T15:00:00Z");
const later = (hours: number) => new Date(at.getTime() + hours * 3_600_000);
const header = COLLECTION_CSV_COLUMNS.join(",");
interface Row { ref: string; phone?: string; due?: string; amount?: string; status?: string; updated?: Date }
const line = ({ ref, phone = "+5531999990200", due = "2026-11-30", amount = "100.00", status = "aberto", updated = at }: Row) => `${ref},Pessoa fictícia,${phone},${due},${amount},${status},https://pay.example.com/${ref},${updated.toISOString()}`;
const file = (...rows: Row[]) => [header, ...rows.map(line)].join("\n");

let actor: string;
/** Empresa nova, com um dono e a demonstração ligada. */
async function school(enable = true): Promise<string> {
  const org = await createOrganization(app, `collection ${randomUUID()}`);
  actor = randomUUID();
  await withOrg(app, org, async (q) => {
    await q.exec("insert into users (id,organization_id,name,email,password_hash,role) values ($1,$2,'Fictício',$3,'x','owner')", [actor, org, `${actor}@example.com`]);
    if (enable) await saveCollectionSettings(q, { enabled: true, accept: true, disclaimerVersion: COLLECTION_DISCLAIMER_VERSION }, actor, at);
  });
  return org;
}
const run = <T>(org: string, fn: (q: OrgQuery) => Promise<T>): Promise<T> => withOrg(app, org, fn);
const load = (org: string, csv: string, when = at) => run(org, (q) => confirmCollectionImport(q, csv, actor, when));
const overview = (org: string, when = at) => run(org, (q) => collectionOverview(q, when));
const tasks = async (org: string) => (await overview(org)).tasks.map((t) => `${t.reference}:${t.reason}`).sort();
const outward = (org: string) => run(org, (q) => q.one(
  `select (select count(*)::int from tasks) as tasks, (select count(*)::int from notifications) as notifications, (select count(*)::int from calls) as calls,
          (select count(*)::int from follow_ups) as follow_ups, (select count(*)::int from approvals) as approvals`));
const NOTHING = { tasks: 0, notifications: 0, calls: 0, follow_ups: 0, approvals: 0 };

afterAll(async () => { rmSync(dir, { recursive: true, force: true }); await app.close(); await owner.close(); });

describe("collection opt-in", () => {
  it("is off by default and refuses to turn on without the explicit acceptance", async () => {
    const org = await school(false);
    expect((await overview(org)).settings.enabled).toBe(false);
    await expect(run(org, (q) => previewCollectionImport(q, file({ ref: "A" }), at))).rejects.toThrow("module_disabled");
    await expect(load(org, file({ ref: "A" }))).rejects.toThrow("module_disabled");
    await expect(run(org, (q) => previewCollectionPlan(q, at))).rejects.toThrow("module_disabled");
    for (const input of [{ enabled: true }, { enabled: true, accept: true }, { enabled: true, accept: true, disclaimerVersion: "old" }, { enabled: true, accept: false, disclaimerVersion: COLLECTION_DISCLAIMER_VERSION }]) {
      await expect(run(org, (q) => saveCollectionSettings(q, input, actor, at))).rejects.toThrow("acceptance_required");
    }
    // O banco também recusa ligado sem aceite.
    await expect(run(org, (q) => q.exec("insert into collection_settings (organization_id, enabled, updated_at) values ($1, true, $2)", [org, at]))).rejects.toMatchObject({ code: "23514" });
  });
});

describe("collection import and reconciliation", () => {
  it("imports, rejects duplicates and suspends paid and stale data with a human task", async () => {
    const org = await school();
    const csv = file({ ref: "OK" }, { ref: "PAID", status: "pago" }, { ref: "OLD", updated: later(-72) }, { ref: "OK" });
    const preview = await run(org, (q) => previewCollectionImport(q, csv, at));
    expect(preview.map((r) => [r.status, r.suspends])).toEqual([["new", undefined], ["new", "paid"], ["new", "stale"], ["duplicate_file", undefined]]);
    expect((await overview(org)).debts).toEqual([]);
    expect(await load(org, csv)).toEqual({ total: 4, created: 3, updated: 0, rejected: 1, divergent: 0 });
    expect(await load(org, csv)).toEqual({ total: 4, created: 0, updated: 0, rejected: 4, divergent: 0 });
    expect(await tasks(org)).toEqual(["OLD:stale", "PAID:paid"]);
    const plan = await run(org, (q) => previewCollectionPlan(q, at));
    expect(Object.fromEntries(plan.map((p) => [p.reference, [p.action, p.suspension, p.message]]))).toEqual({
      OK: ["message_preview", null, "identity_check"], PAID: ["human_task", "paid", null], OLD: ["human_task", "stale", null],
    });
    // Fechar a tarefa não libera o que só dado novo resolve, e a prévia não a reabre em laço.
    const paid = (await overview(org)).tasks.find((t) => t.reason === "paid")!;
    await expect(run(org, (q) => closeCollectionTask(q, paid.id, true, actor, at))).rejects.toThrow("needs_new_data");
    await run(org, (q) => closeCollectionTask(q, paid.id, false, actor, at));
    await run(org, (q) => previewCollectionPlan(q, at));
    expect(await tasks(org)).toEqual(["OLD:stale"]);
    // O dado envelhece sozinho: a prévia suspende e abre a tarefa.
    await run(org, (q) => previewCollectionPlan(q, later(49)));
    expect(await tasks(org)).toEqual(["OK:stale", "OLD:stale"]);
    await expect(run(org, (q) => recordCollectionAction(q, (plan.find((p) => p.reference === "OK"))!.debtId, { kind: "attempt" }, actor, later(49)))).rejects.toThrow("debt_suspended");
    expect(await outward(org)).toEqual(NOTHING);
  });

  it("never overwrites divergent data and suspends it until a person resolves", async () => {
    const org = await school();
    await load(org, file({ ref: "PHONE" }, { ref: "REOPEN" }, { ref: "SAME" }, { ref: "NEW" }, { ref: "OLD" }));
    await load(org, file({ ref: "REOPEN", status: "pago", updated: later(1) }), later(1));
    const result = await load(org, file(
      { ref: "PHONE", phone: "+5531999990299", updated: later(2) }, { ref: "REOPEN", updated: later(2) }, { ref: "SAME", amount: "999.00" },
      { ref: "NEW", amount: "150.00", updated: later(2) }, { ref: "OLD", amount: "1.00", updated: later(-1) }), later(2));
    expect(result).toEqual({ total: 5, created: 0, updated: 1, rejected: 4, divergent: 3 });
    const byRef = Object.fromEntries((await overview(org, later(2))).debts.map((d) => [d.reference, [d.phone, d.amountCents, d.status, d.suspension]]));
    expect(byRef).toEqual({
      PHONE: ["+5531999990200", 10000, "open", "divergent"], REOPEN: ["+5531999990200", 10000, "paid", "paid"], SAME: ["+5531999990200", 10000, "open", "divergent"],
      NEW: ["+5531999990200", 15000, "open", null], OLD: ["+5531999990200", 10000, "open", null],
    });
    expect(await tasks(org)).toEqual(["PHONE:divergent", "REOPEN:divergent", "REOPEN:paid", "SAME:divergent"]);
    const task = (await overview(org)).tasks.find((t) => t.reference === "PHONE")!;
    await run(org, (q) => closeCollectionTask(q, task.id, true, actor, later(3)));
    expect((await overview(org, later(3))).debts.find((d) => d.reference === "PHONE")?.suspension).toBeNull();
  });

  it("keeps companies apart", async () => {
    const a = await school();
    await load(a, file({ ref: "X" }));
    await run(a, (q) => previewCollectionPlan(q, later(60)));
    const mine = await overview(a);
    const b = await school();
    expect(await overview(b)).toMatchObject({ debts: [], tasks: [] });
    expect(await load(b, file({ ref: "X" }))).toMatchObject({ created: 1 });
    await expect(run(b, (q) => recordCollectionAction(q, mine.debts[0]!.id, { kind: "dispute" }, actor, at))).rejects.toThrow("not_found");
    await expect(run(b, (q) => closeCollectionTask(q, mine.tasks[0]!.id, true, actor, at))).rejects.toThrow("not_found");
    await expect(run(b, (q) => q.exec("insert into collection_events (organization_id, debt_id, kind, at) values ($1, $2, 'payment', $3)", [b, mine.debts[0]!.id, at]))).rejects.toMatchObject({ code: "23503" });
  });
});

describe("collection records and indicators", () => {
  it("honours promise, dispute and approved terms, and separates spontaneous from associated payments", async () => {
    const org = await school();
    await load(org, file({ ref: "ASSOC", phone: "+5531999990201" }, { ref: "SPONT", phone: "+5531999990202", amount: "200.00" }, { ref: "PROM", phone: "+5531999990203" }, { ref: "DISP", phone: "+5531999990204" }));
    const ids = Object.fromEntries((await overview(org)).debts.map((d) => [d.reference, d.id]));
    const act = (ref: string, action: Parameters<typeof recordCollectionAction>[2], when = at) => run(org, (q) => recordCollectionAction(q, ids[ref]!, action, actor, when));
    await act("ASSOC", { kind: "attempt" });
    await act("PROM", { kind: "promise", date: "2026-12-08" });
    await expect(act("PROM", { kind: "promise", date: "2026-12-01" })).rejects.toThrow("promise_in_the_past");
    await expect(act("PROM", { kind: "attempt" })).rejects.toThrow("debt_suspended");
    await act("DISP", { kind: "dispute" });
    const offer = { kind: "agreement", installments: 3, discountPercent: 5, downPaymentPercent: 20 } as const;
    await expect(act("ASSOC", offer)).rejects.toThrow("agreement_out_of_terms");
    const rules = collectionRulesSchema.parse({ agreement: { maxInstallments: 3, maxDiscountPercent: 5, minDownPaymentPercent: 20, validUntil: "2026-12-31" } });
    await run(org, (q) => saveCollectionSettings(q, { enabled: true, rules }, actor, at));
    await expect(act("ASSOC", { ...offer, discountPercent: 6 })).rejects.toThrow("agreement_out_of_terms");
    await expect(act("DISP", offer)).rejects.toThrow("debt_suspended");
    await act("ASSOC", offer);
    const plan = await run(org, (q) => previewCollectionPlan(q, at));
    expect(Object.fromEntries(plan.map((p) => [p.reference, p.action]))).toEqual({ ASSOC: "consult_terms", SPONT: "message_preview", PROM: "schedule_followup", DISP: "human_task" });
    await load(org, file({ ref: "ASSOC", phone: "+5531999990201", status: "pago", updated: later(1) }, { ref: "SPONT", phone: "+5531999990202", amount: "200.00", status: "pago", updated: later(1) }), later(1));
    expect(await run(org, (q) => collectionIndicators(q, { from: "2026-11-01", until: "2026-12-31" }, later(1)))).toEqual({
      eligibleContacts: 0, charges: { generated: { count: 0, amountCents: 0 }, received: { count: 0, amountCents: 0 }, open: { count: 0, amountCents: 0 } }, overdueTrackedCents: 20000, suspended: 4, attempts: 1, agreements: 1, promises: 1,
      reconciled: { count: 2, amountCents: 30000 }, associated: { count: 1, amountCents: 10000 }, spontaneous: { count: 1, amountCents: 20000 },
    });
    expect(await run(org, (q) => collectionIndicators(q, { from: "2026-10-01", until: "2026-10-31" }, later(1)))).toMatchObject({ attempts: 0, reconciled: { count: 0, amountCents: 0 } });
    expect(await outward(org)).toEqual(NOTHING);
  });

  it("suspends a number on the do-not-call list", async () => {
    const org = await school();
    await load(org, file({ ref: "DNC" }));
    await run(org, (q) => q.exec("insert into do_not_call (organization_id, e164) values ($1, '+5531999990200')", [org]));
    expect(await run(org, (q) => previewCollectionPlan(q, at))).toMatchObject([{ action: "suspended", suspension: "excluded", message: null }]);
  });
});

describe("turning the module off", () => {
  it("deletes the debts with history and tasks, only in this company, and keeps the import batches", async () => {
    const other = await school();
    await load(other, file({ ref: "O1" }));
    const org = await school();
    await load(org, file({ ref: "D1" }, { ref: "D2", status: "pago" }, { ref: "D3", phone: "+5531999990201" }));
    const first = (await overview(org)).debts.find((d) => d.reference === "D1")!;
    await run(org, (q) => recordCollectionAction(q, first.id, { kind: "dispute" }, actor, at));
    const count = (id: string) => run(id, (q) => q.one(
      `select (select count(*)::int from collection_debts) as debts, (select count(*)::int from collection_events) as events,
              (select count(*)::int from collection_tasks) as tasks, (select count(*)::int from collection_imports) as imports`));
    expect(await count(org)).toEqual({ debts: 3, events: 1, tasks: 2, imports: 1 });
    // Salvar a régua com o módulo ligado não apaga nada.
    expect(await run(org, (q) => saveCollectionSettings(q, { enabled: true, rules: collectionRulesSchema.parse({}) }, actor, at))).toMatchObject({ enabled: true, discardedDebts: 0 });
    expect(await count(org)).toMatchObject({ debts: 3 });
    expect(await run(org, (q) => saveCollectionSettings(q, { enabled: false }, actor, at))).toMatchObject({ enabled: false, discardedDebts: 3 });
    expect(await count(org)).toEqual({ debts: 0, events: 0, tasks: 0, imports: 1 });
    expect(await count(other)).toMatchObject({ debts: 1 });
    // Desligar de novo não tem o que apagar; religar começa vazio.
    expect(await run(org, (q) => saveCollectionSettings(q, { enabled: false }, actor, at))).toMatchObject({ discardedDebts: 0 });
    await run(org, (q) => saveCollectionSettings(q, { enabled: true, accept: true, disclaimerVersion: COLLECTION_DISCLAIMER_VERSION }, actor, at));
    expect((await overview(org)).debts).toEqual([]);
    expect(await outward(org)).toEqual(NOTHING);
  });
});

describe("erasure of the data subject", () => {
  it("removes name, phone, history and tasks, only in this company and even with the module off", async () => {
    const other = await school();
    await load(other, file({ ref: "E1" }));
    const org = await school();
    await load(org, file({ ref: "E1" }, { ref: "E2", status: "pago" }, { ref: "KEEP", phone: "+5531999990201" }));
    const first = (await overview(org)).debts.find((d) => d.reference === "E1")!;
    await run(org, (q) => recordCollectionAction(q, first.id, { kind: "dispute" }, actor, at));
    // Desligado com débitos é o estado de antes do t826 (ou de um aviso de versão antiga): o apagamento alcança.
    await run(org, (q) => q.exec("update collection_settings set enabled = false"));
    const options = { dir, phoneE164: "+5531999990200" };
    expect(await run(org, (q) => countCallerData(q, options))).toMatchObject({ debts: 2 });
    expect(await run(org, (q) => eraseCaller(q, { ...options, now: at }))).toMatchObject({ debts: 2 });
    expect(await run(org, (q) => q.many("select reference from collection_debts"))).toEqual([{ reference: "KEEP" }]);
    expect(await run(org, (q) => q.one("select (select count(*)::int from collection_events) as events, (select count(*)::int from collection_tasks) as tasks"))).toEqual({ events: 0, tasks: 0 });
    expect(await run(other, (q) => q.many("select reference from collection_debts"))).toEqual([{ reference: "E1" }]);
    expect(await run(org, (q) => countCallerData(q, options))).not.toHaveProperty("debts");
  });

  it("does not block removing the person who imported", async () => {
    const org = await school();
    await load(org, file({ ref: "TEAM" }));
    await run(org, (q) => q.exec("delete from users where id = $1", [actor]));
    expect(await run(org, (q) => q.one("select actor_user_id from collection_imports"))).toEqual({ actor_user_id: null });
  });
});
