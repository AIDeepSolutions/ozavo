import { mkdtemp, rm, mkdir, writeFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ERASED_TEXT, PURGED_PERSONAL_DATA_TEXT, PURGED_SUMMARY_TEXT, enqueueTask, bootstrapPrivacyPurges, closeFollowUp, eraseRetainedCalls, lockCall, recordEvent, recordingPath, withOrg, withSystem } from "@ozavo/core";
import { afterAll, expect, it } from "vitest";
import { createCall, createOrganization, createUser, depsFor, openTestDbs, putSetting, t0, task } from "../../test/helpers";
import purge from "./purge_personal_data";
import eraseRecordings from "./erase_recordings";

const { app, owner } = openTestDbs();
afterAll(async () => { await app.close(); await owner.close(); });
const DAY = 86400000;
const ago = (days: number) => new Date(t0.getTime() - days * DAY);
const PHONE = "+5511999990101";

it("expurga somente chamadas encerradas vencidas da empresa, preserva chamada recente do mesmo telefone e remove áudio pela fila", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "ozavo-lgpd-"));
  try {
    const org = await createOrganization(app, "LGPD purge");
    const other = await createOrganization(app, "LGPD foreign");
    const old = await createCall(app, org, ago(60));
    const recent = await createCall(app, org, ago(20));
    const live = await createCall(app, org, ago(60));
    const foreign = await createCall(app, other, ago(60));
    const boundary = await createCall(app, org, ago(31));
    await putSetting(app, org, "privacy.personal_data_retention_days", 30, false);
    for (const [organizationId, callId, age] of [[org, old, 40], [org, recent, 10], [other, foreign, 40], [org, boundary, 30]] as const) {
      await withOrg(app, organizationId, async q => {
        await q.exec("update calls set from_e164 = $2, to_e164 = '+551130000000', ended_at = $3, status = 'completed', summary = 'Nome inventado', request_context = '{\"name\":\"Pessoa fictícia\"}' where id = $1", [callId, PHONE, ago(age)]);
        await recordEvent(q, callId, "transcript_user", { text: "Fala fictícia" }, ago(age));
        await recordEvent(q, callId, "tool_called", { name: "call_webhook", args: { name: "Pessoa fictícia" } }, ago(age));
        await recordEvent(q, callId, "call_started", { from: PHONE, to: "+551130000000" }, ago(age));
        await q.exec("insert into notifications (organization_id, call_id, channel, target, body, error, created_at) values ($1, $2, 'panel', $3, 'Texto fictício', 'Erro com dado fictício', $4)", [organizationId, callId, PHONE, ago(age)]);
        await q.exec("insert into follow_ups (organization_id, call_id, caller_e164, title, due_at, created_at) values ($1, $2, $3, 'Pendência fictícia', $4, $4)", [organizationId, callId, PHONE, ago(age)]);
        await q.exec("insert into approvals (organization_id, call_id, question, context, default_on_timeout, expires_at) values ($1, $2, 'Pergunta fictícia', '{\"name\":\"Pessoa fictícia\"}', 'denied', $3)", [organizationId, callId, ago(age)]);
        await q.exec("insert into caller_notes (organization_id, call_id, caller_e164, text, created_at) values ($1, $2, $3, 'Nota fictícia', $4)", [organizationId, callId, PHONE, ago(age)]);
      });
      const file = recordingPath(dir, organizationId, callId);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, "synthetic audio");
    }
    await withOrg(app, org, q => enqueueTask(q, { kind: "follow_up", callId: old, payload: { title: "Pendência fictícia", details: "Detalhes fictícios" }, runAt: t0 }));
    await purge.run(task(org, "purge_personal_data"), depsFor(app, { recordingsDir: dir }));
    await purge.run(task(org, "purge_personal_data"), depsFor(app, { recordingsDir: dir }));
    const rows = await withOrg(app, org, q => q.many<{ id: string; from_e164: string | null; request_context: unknown; erased_at: Date | null }>("select id, from_e164, request_context, erased_at from calls"));
    expect(rows.find(row => row.id === old)).toMatchObject({ from_e164: null, request_context: null, erased_at: t0 });
    expect(rows.find(row => row.id === recent)).toMatchObject({ from_e164: PHONE, erased_at: null });
    expect(rows.find(row => row.id === live)?.erased_at).toBeNull();
    expect(rows.find(row => row.id === boundary)?.erased_at).toBeNull();
    expect(await withOrg(app, other, q => q.one("select from_e164, erased_at from calls where id = $1", [foreign]))).toEqual({ from_e164: PHONE, erased_at: null });
    expect(await withOrg(app, org, q => lockCall(q, old))).toEqual({ erased: true });
    const payloads = await withOrg(app, org, q => q.many<{ kind: string; payload: unknown }>("select kind, payload from call_events where call_id = $1 order by kind", [old]));
    expect(payloads).toEqual([
      { kind: "call_started", payload: { from: null, to: "+551130000000", erased: true } },
      { kind: "tool_called", payload: { name: "call_webhook", erased: true } },
      { kind: "transcript_user", payload: { purged: true } },
    ]);
    expect(await withOrg(app, org, q => q.many("select call_id from caller_notes order by call_id"))).toHaveLength(2);
    expect(await withOrg(app, org, q => q.one("select summary from calls where id = $1", [old]))).toEqual({ summary: PURGED_SUMMARY_TEXT });
    expect(await withOrg(app, org, q => q.one("select payload from tasks where call_id = $1 and kind = 'follow_up'", [old]))).toEqual({ payload: { title: PURGED_PERSONAL_DATA_TEXT, details: "" } });
    expect(await withOrg(app, org, q => q.one("select title, caller_e164 from follow_ups where call_id = $1", [old]))).toEqual({ title: PURGED_PERSONAL_DATA_TEXT, caller_e164: null });
    expect(await withOrg(app, org, q => q.one("select title, caller_e164 from follow_ups where call_id = $1", [recent]))).toEqual({ title: "Pendência fictícia", caller_e164: PHONE });
    expect(await withOrg(app, org, q => q.one("select body, target, error from notifications where call_id = $1", [old]))).toEqual({ body: PURGED_PERSONAL_DATA_TEXT, target: null, error: null });
    expect(await withOrg(app, org, q => q.one("select question, context from approvals where call_id = $1", [old]))).toEqual({ question: PURGED_PERSONAL_DATA_TEXT, context: { erased: true } });
    expect(await withOrg(app, org, q => q.many("select payload from organization_events where kind = 'personal_data_purged'"))).toEqual([{ payload: { calls: 1, retentionDays: 30, before: ago(30).toISOString() } }]);
    expect(await withOrg(app, org, q => q.many("select kind from tasks where status = 'queued' order by kind"))).toEqual([{ kind: "erase_recordings" }, { kind: "follow_up" }, { kind: "purge_personal_data" }]);
    await eraseRecordings.run(task(org, "erase_recordings"), depsFor(app, { recordingsDir: dir }));
    await expect(access(recordingPath(dir, org, old))).rejects.toThrow();
    await expect(access(recordingPath(dir, org, recent))).resolves.toBeUndefined();
    await expect(access(recordingPath(dir, other, foreign))).resolves.toBeUndefined();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it("sem prazo ou com prazo inválido não apaga e não continua; bootstrap recupera só as correntes configuradas sem duplicar", async () => {
  const org = await createOrganization(app, "LGPD bootstrap");
  const other = await createOrganization(app, "LGPD disabled");
  const dir = await mkdtemp(path.join(tmpdir(), "ozavo-lgpd-bootstrap-"));
  try {
    await expect(withSystem(app, q => eraseRetainedCalls(q, { dir, before: t0, now: t0 }))).rejects.toThrow(/withOrg/);
    const old = await createCall(app, other, ago(100));
    await withOrg(app, other, q => q.exec("update calls set ended_at = $2, status = 'completed' where id = $1", [old, ago(99)]));
    for (const value of [null, 1, "30"]) {
      await withOrg(app, other, q => q.exec(`insert into settings (organization_id, key, value, secret)
        values ($1, 'privacy.personal_data_retention_days', $2, false)
        on conflict (organization_id, key) do update set value = excluded.value`, [other, JSON.stringify(value)]));
      await purge.run(task(other, "purge_personal_data"), depsFor(app, { recordingsDir: dir }));
    }
    expect(await withOrg(app, other, q => q.one("select erased_at from calls where id = $1", [old]))).toEqual({ erased_at: null });
    await putSetting(app, org, "privacy.personal_data_retention_days", 90, false);
    await putSetting(app, org, "transcripts.retention_days", 60, false);
    await bootstrapPrivacyPurges(app, t0);
    await bootstrapPrivacyPurges(app, t0);
    expect(await withOrg(app, org, q => q.many("select kind from tasks where status = 'queued' order by kind"))).toEqual([{ kind: "purge_personal_data" }, { kind: "purge_transcripts" }]);
    expect(await withOrg(app, other, q => q.many("select kind from tasks"))).toEqual([]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it("fecha pendência após expurgo por prazo sem reintroduzir nota pessoal", async () => {
  const org = await createOrganization(app, "LGPD close after purge");
  const user = await createUser(app, org, null);
  const callId = await createCall(app, org, ago(60));
  const dir = await mkdtemp(path.join(tmpdir(), "ozavo-lgpd-close-"));
  try {
    await putSetting(app, org, "privacy.personal_data_retention_days", 30, false);
    const followUp = await withOrg(app, org, async q => {
      await q.exec("update calls set ended_at = $2, status = 'completed' where id = $1", [callId, ago(40)]);
      return q.one<{ id: string }>("insert into follow_ups (organization_id, call_id, title, due_at, created_at) values ($1, $2, 'Retornar', $3, $3) returning id", [org, callId, t0]);
    });
    await purge.run(task(org, "purge_personal_data"), depsFor(app, { recordingsDir: dir }));
    expect(await withOrg(app, org, q => closeFollowUp(q, followUp!.id, { status: "done", note: "Nome e endereço fictícios", closedBy: user }, t0))).toBe("closed");
    await purge.run(task(org, "purge_personal_data"), depsFor(app, { recordingsDir: dir }));
    expect(await withOrg(app, org, q => q.one("select status, closing_note from follow_ups where id = $1", [followUp!.id]))).toEqual({ status: "done", closing_note: null });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it.each([ERASED_TEXT, PURGED_SUMMARY_TEXT, PURGED_PERSONAL_DATA_TEXT])("fecha sem nota uma pendência com marcador %s mesmo sem chamada", async marker => {
  const org = await createOrganization(app, "LGPD detached marker");
  const user = await createUser(app, org, null);
  await withOrg(app, org, async q => {
    const row = await q.one<{ id: string }>("insert into follow_ups (organization_id, title, due_at, created_at) values ($1, $2, $3, $3) returning id", [org, marker, t0]);
    expect(await closeFollowUp(q, row!.id, { status: "canceled", note: "Texto fictício", closedBy: user }, t0)).toBe("closed");
    expect(await q.one("select closing_note from follow_ups where id = $1", [row!.id])).toEqual({ closing_note: null });
  });
});

it("usa erased_at como defesa mesmo quando o título não contém marcador", async () => {
  const org = await createOrganization(app, "LGPD erased call guard");
  const user = await createUser(app, org, null);
  const callId = await createCall(app, org, ago(60));
  await withOrg(app, org, async q => {
    await q.exec("update calls set erased_at = $2 where id = $1", [callId, t0]);
    const row = await q.one<{ id: string }>("insert into follow_ups (organization_id, call_id, title, due_at, created_at) values ($1, $2, 'Retornar', $3, $3) returning id", [org, callId, t0]);
    expect(await closeFollowUp(q, row!.id, { status: "done", note: "Texto fictício", closedBy: user }, t0)).toBe("closed");
    expect(await q.one("select closing_note from follow_ups where id = $1", [row!.id])).toEqual({ closing_note: null });
  });
});

it("expurga os débitos de cobrança sem atividade no prazo, com histórico e tarefas, só da empresa e registra na linha do tempo", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "ozavo-lgpd-debts-"));
  try {
    const org = await createOrganization(app, "LGPD debts");
    const other = await createOrganization(app, "LGPD debts foreign");
    const off = await createOrganization(app, "LGPD debts no retention");
    const debt = (organizationId: string, reference: string, age: number) => withOrg(app, organizationId, async q => (await q.one<{ id: string }>(
      `insert into collection_debts (organization_id, reference, guardian_name, phone_e164, due_on, amount_cents, status, source_updated_at, created_at, updated_at)
       values ($1, $2, 'Pessoa fictícia', $3, '2030-12-10', 10000, 'open', $4, $4, $4) returning id`, [organizationId, reference, PHONE, ago(age)]))!.id);
    const old = await debt(org, "OLD", 40);
    await debt(org, "RECENT", 10);
    await debt(org, "BOUNDARY", 30);
    const touched = await debt(org, "TOUCHED", 40);
    const tasked = await debt(org, "TASKED", 40);
    await debt(other, "OLD", 40);
    await debt(off, "OLD", 40);
    await withOrg(app, org, async q => {
      await q.exec("insert into collection_events (organization_id, debt_id, kind, at) values ($1, $2, 'attempt', $3), ($1, $4, 'attempt', $5)", [org, old, ago(35), touched, ago(5)]);
      await q.exec("insert into collection_tasks (organization_id, debt_id, reason, created_at, closed_at) values ($1, $2, 'stale', $3, null), ($1, $4, 'stale', $3, $5)", [org, old, ago(35), tasked, ago(2)]);
    });
    await putSetting(app, org, "privacy.personal_data_retention_days", 30, false);
    await purge.run(task(org, "purge_personal_data"), depsFor(app, { recordingsDir: dir }));
    await purge.run(task(org, "purge_personal_data"), depsFor(app, { recordingsDir: dir }));
    await purge.run(task(off, "purge_personal_data"), depsFor(app, { recordingsDir: dir }));
    expect(await withOrg(app, org, q => q.many("select reference from collection_debts order by reference"))).toEqual([{ reference: "BOUNDARY" }, { reference: "RECENT" }, { reference: "TASKED" }, { reference: "TOUCHED" }]);
    expect(await withOrg(app, org, q => q.one("select (select count(*)::int from collection_events where debt_id = $1) as events, (select count(*)::int from collection_tasks where debt_id = $1) as tasks", [old]))).toEqual({ events: 0, tasks: 0 });
    expect(await withOrg(app, other, q => q.many("select reference from collection_debts"))).toEqual([{ reference: "OLD" }]);
    expect(await withOrg(app, off, q => q.many("select reference from collection_debts"))).toEqual([{ reference: "OLD" }]);
    expect(await withOrg(app, org, q => q.many("select payload from organization_events where kind = 'personal_data_purged'"))).toEqual([{ payload: { calls: 0, debts: 1, retentionDays: 30, before: ago(30).toISOString() } }]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
