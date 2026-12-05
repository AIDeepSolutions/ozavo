import { afterAll, describe, expect, it } from "vitest";
import { approveCampaign, createCampaign, optOutCampaignContact, previewCampaign, saveCampaignSettings, scheduleCampaign, setCampaignPause } from "../src/campaigns";
import { eraseCaller } from "../src/erasures";
import { confirmFunnelImport, transitionFunnel } from "../src/funnel";
import {
  SurveyError, answerSurveyInvite, closeRetentionTask, closeSurvey, createSurvey, launchSurvey, recordContactFeedback, retentionTasks, saveSurveySettings,
  surveyDetail, surveyOverview, updateSurvey, type SurveyInput,
} from "../src/surveys";
import type { OrgQuery } from "../src/types";
import { withOrg, withSystem } from "../src/with-org";
import { createOrganization, openTestDbs } from "./helpers";

const { app, owner } = openTestDbs();
afterAll(async () => { await app.close(); await owner.close(); });

const T0 = new Date("2031-03-03T15:00:00Z");
const days = (n: number, from = T0): Date => new Date(from.getTime() + n * 86_400_000);

/** Responsáveis fictícios, um por situação. Só os matriculados são elegíveis. */
const PEOPLE = {
  happy: { stage: "enrolled" }, unhappy: { stage: "enrolled" }, leaving: { stage: "enrolled" }, neutral: { stage: "enrolled" },
  optedOut: { stage: "enrolled", optedOut: true }, blocked: { stage: "enrolled", dnc: true },
  inCampaign: { stage: "enrolled" }, lead: { stage: "new" }, visited: { stage: "visited" },
} as const;
type Person = keyof typeof PEOPLE;
const phoneOf = (i: number): string => `+55319999908${String(i).padStart(2, "0")}`;
interface School { org: string; user: string; ids: Record<Person, string> }

async function school(label: string, enabled = true): Promise<School> {
  const org = await createOrganization(app, label);
  return withOrg(app, org, async (q) => {
    const user = (await q.one<{ id: string }>("insert into users (organization_id, email, name, password_hash, role) values ($1, $2, 'Dona', 'x', 'owner') returning id", [org, `dona-${org}@example.test`]))!.id;
    const ids = {} as Record<Person, string>;
    let i = 0;
    for (const [name, p] of Object.entries(PEOPLE) as [Person, (typeof PEOPLE)[Person]][]) {
      const phone = phoneOf(++i);
      const contact = (await q.one<{ id: string }>(
        "insert into funnel_contacts (organization_id, name, phone_e164, source, contact_basis, opted_out, created_at) values ($1,$2,$3,'csv','consent',$4,$5) returning id",
        [org, `Responsável ${name}`, phone, "optedOut" in p, days(-30 + i)]))!.id;
      await q.exec("insert into funnel_opportunities (organization_id, contact_id, stage, source, created_at, updated_at) values ($1,$2,$3,'csv',$4,$4)", [org, contact, p.stage, days(-30 + i)]);
      if ("dnc" in p) await q.exec("insert into do_not_call (organization_id, e164, reason) values ($1,$2,'pediu')", [org, phone]);
      ids[name] = contact;
    }
    await saveSurveySettings(q, { enabled }, user, T0);
    return { org, user, ids };
  });
}

const inOrg = <T>(s: School, fn: (q: OrgQuery) => Promise<T>): Promise<T> => withOrg(app, s.org, fn);
const codeOf = (promise: Promise<unknown>): Promise<string> => promise.then(() => "ok", (e: unknown) => (e instanceof SurveyError ? e.message : `unexpected: ${e instanceof Error ? e.message : String(e)}`));

const SURVEY: SurveyInput = {
  name: "Satisfação de março",
  questions: [
    { id: "nps", kind: "scale", prompt: "Como você avalia a escola, de 1 a 5?", role: "satisfaction" },
    { id: "leave", kind: "yes_no", prompt: "Pretende sair da escola no ano que vem?", role: "leaving_intent" },
    { id: "free", kind: "text", prompt: "Quer deixar um comentário?" },
  ],
};

async function launched(s: School, input: SurveyInput = SURVEY) {
  const survey = await inOrg(s, (q) => createSurvey(q, input, s.user, T0));
  const launch = await inOrg(s, (q) => launchSurvey(q, survey.id, T0));
  const detail = await inOrg(s, (q) => surveyDetail(q, survey.id));
  const invite = (who: Person) => detail.invites.find((i) => i.contactId === s.ids[who])!;
  return { survey, launch, detail, invite };
}

const answers = (rating: number, leave: boolean, text?: string) => ({
  answers: [{ question: "nps", kind: "scale" as const, rating }, { question: "leave", kind: "yes_no" as const, yes: leave }, ...(text ? [{ question: "free", kind: "text" as const, text }] : [])],
});

describe("pesquisa de satisfação (RF-07), modo teste", () => {
  it("registra o ator ao lançar e encerrar a pesquisa", async () => {
    const s = await school("Pesquisa auditoria");
    const survey = await inOrg(s, (q) => createSurvey(q, SURVEY, s.user, T0));
    await inOrg(s, (q) => launchSurvey(q, survey.id, T0, s.user));
    await inOrg(s, (q) => closeSurvey(q, survey.id, days(1), s.user));
    expect(await inOrg(s, (q) => q.many<{ kind: string; actor: string; action: string }>(
      "select kind, actor_user_id as actor, payload->>'action' as action from organization_events where kind = 'survey_lifecycle_changed' order by at",
    ))).toEqual([
      { kind: "survey_lifecycle_changed", actor: s.user, action: "launch" },
      { kind: "survey_lifecycle_changed", actor: s.user, action: "close" },
    ]);
  });

  it("nasce desligada: nada é criado nem lançado", async () => {
    const s = await school("Pesquisa desligada", false);
    expect(await codeOf(inOrg(s, (q) => createSurvey(q, SURVEY, s.user, T0)))).toBe("module_disabled");
    expect(await codeOf(inOrg(s, (q) => recordContactFeedback(q, { contactId: s.ids.happy, comment: "ok" }, s.user, T0)))).toBe("module_disabled");
    expect((await inOrg(s, (q) => surveyOverview(q))).surveys).toEqual([]);
  });

  it("a pesquisa é configurável, com perguntas simples; assunto de criança ou renda é recusado", async () => {
    const s = await school("Pesquisa perguntas");
    const rejects = async (input: unknown): Promise<boolean> => inOrg(s, (q) => createSurvey(q, input as SurveyInput, s.user, T0)).then(() => false, () => true);
    expect(await rejects({ name: "x", questions: [{ id: "a", kind: "text", prompt: "Qual a renda da família?" }] })).toBe(true);
    expect(await rejects({ name: "x", questions: [{ id: "a", kind: "text", prompt: "Seu filho tem bolsa?" }] })).toBe(true);
    expect(await rejects({ name: "x", questions: [{ id: "a", kind: "text", prompt: "Como vai a criança?" }] })).toBe(true);
    // Campo fora do esquema (nome de criança, score) não passa: o esquema é estrito.
    expect(await rejects({ name: "x", questions: [{ id: "a", kind: "text", prompt: "Comentário?", childName: "x" }] })).toBe(true);
    expect(await rejects({ name: "x", questions: [{ id: "a", kind: "text", prompt: "Comentário?" }], riskScore: 3 })).toBe(true);
    // Dois papéis iguais ou ids repetidos são recusados.
    expect(await rejects({ name: "x", questions: [{ id: "a", kind: "scale", prompt: "Nota?", role: "satisfaction" }, { id: "b", kind: "scale", prompt: "Outra nota?", role: "satisfaction" }] })).toBe(true);
    expect(await rejects({ name: "x", questions: [{ id: "a", kind: "text", prompt: "A?" }, { id: "a", kind: "text", prompt: "B?" }] })).toBe(true);
    expect(await rejects({ name: "x", questions: [] })).toBe(true);
    const survey = await inOrg(s, (q) => createSurvey(q, SURVEY, s.user, T0));
    expect(survey).toMatchObject({ status: "draft", name: "Satisfação de março" });
    const edited = await inOrg(s, (q) => updateSurvey(q, survey.id, { ...SURVEY, name: "Satisfação 2" }, T0));
    expect(edited.name).toBe("Satisfação 2");
    await inOrg(s, (q) => launchSurvey(q, survey.id, T0));
    expect(await codeOf(inOrg(s, (q) => updateSurvey(q, survey.id, SURVEY, T0)))).toBe("invalid_state");
  });

  it("dispara só para os elegíveis (matriculados), na fila simulada, com o motivo de quem ficou de fora", async () => {
    const s = await school("Pesquisa elegíveis");
    // Um responsável já está numa campanha em andamento: fica de fora.
    await inOrg(s, async (q) => {
      await saveCampaignSettings(q, { enabled: true }, s.user, T0);
      const c = await createCampaign(q, { name: "Rematrícula", playbook: "re_enrollment", params: { deadline: "2031-12-01", contactIds: [s.ids.inCampaign] } }, s.user, T0);
      await previewCampaign(q, c.id, T0);
      await approveCampaign(q, c.id, s.user, T0);
      await scheduleCampaign(q, c.id, T0);
    });
    const { launch, detail, invite } = await launched(s);
    expect(launch.invited).toBe(4);
    expect(launch.skipped).toEqual({ opt_out: 1, do_not_call: 1, frequency_limit: 0, other_campaign: 1, open_invite: 0 });
    for (const who of ["happy", "unhappy", "leaving", "neutral"] as const) expect(invite(who).status).toBe("queued");
    expect([invite("optedOut"), invite("blocked"), invite("inCampaign")].map((i) => [i.status, i.skipReason])).toEqual([["skipped", "opt_out"], ["skipped", "do_not_call"], ["skipped", "other_campaign"]]);
    // Lead e visita sem matrícula não são elegíveis: nem entram na lista.
    expect(detail.invites.map((i) => i.contactId)).not.toContain(s.ids.lead);
    expect(detail.invites.map((i) => i.contactId)).not.toContain(s.ids.visited);
    // Relançar não convida de novo; um convite na fila por responsável.
    expect((await inOrg(s, (q) => launchSurvey(q, launch.survey.id, T0))).invited).toBe(0);
    const second = await inOrg(s, (q) => createSurvey(q, { ...SURVEY, name: "Outra" }, s.user, T0));
    expect((await inOrg(s, (q) => launchSurvey(q, second.id, T0))).skipped).toMatchObject({ open_invite: 4, opt_out: 1 });
    // Nada saiu pelo caminho das campanhas: nenhum toque novo.
    expect(Number((await inOrg(s, (q) => q.one<{ n: string }>("select count(*) as n from campaign_touches")))?.n)).toBe(0);
  });

  it("pausa geral das campanhas vale: a pesquisa não anda", async () => {
    const s = await school("Pesquisa pausa");
    await inOrg(s, (q) => setCampaignPause(q, true, s.user, T0));
    const survey = await inOrg(s, (q) => createSurvey(q, SURVEY, s.user, T0));
    expect(await codeOf(inOrg(s, (q) => launchSurvey(q, survey.id, T0)))).toBe("paused");
    await inOrg(s, (q) => setCampaignPause(q, false, s.user, T0));
    expect((await inOrg(s, (q) => launchSurvey(q, survey.id, T0))).invited).toBe(5);
  });

  it("o limite de frequência soma toques de campanha e pesquisas recentes", async () => {
    const s = await school("Pesquisa frequência");
    await inOrg(s, async (q) => {
      await saveCampaignSettings(q, { enabled: true, maxTouchesPerPeriod: 1, periodDays: 7 }, s.user, T0);
      const c = await createCampaign(q, { name: "Vagas", playbook: "grade_vacancy", params: { grade: "1º ano", conditions: "ok" } }, s.user, T0);
      // Um toque simulado recente no responsável feliz, de uma campanha já encerrada.
      await q.exec("insert into campaign_items (organization_id, campaign_id, contact_id, status, reason, stop_reason, created_at, updated_at) values ($1,$2,$3,'stopped','x','closed',$4,$4)", [s.org, c.id, s.ids.happy, T0]);
      const item = await q.one<{ id: string }>("select id from campaign_items where contact_id = $1", [s.ids.happy]);
      await q.exec("insert into campaign_touches (organization_id, item_id, contact_id, channel, at) values ($1,$2,$3,'text',$4)", [s.org, item!.id, s.ids.happy, days(-2)]);
    });
    const { launch, invite } = await launched(s);
    expect(invite("happy")).toMatchObject({ status: "skipped", skipReason: "frequency_limit" });
    expect(launch.skipped.frequency_limit).toBe(1);
    expect(launch.invited).toBe(4);
  });

  it("resposta grava o feedback no contato; nota baixa ou intenção de saída abre tarefa humana com resumo e motivo", async () => {
    const s = await school("Pesquisa respostas");
    const { invite, survey } = await launched(s);
    const answer = (who: Person, a: ReturnType<typeof answers>) => inOrg(s, (q) => answerSurveyInvite(q, invite(who).id, a, s.user, T0));
    const happy = await answer("happy", answers(5, false, "Gosto muito"));
    expect(happy).toMatchObject({ signal: null, taskId: null });
    const unhappy = await answer("unhappy", answers(2, false, "Demora na secretaria"));
    expect(unhappy.signal).toBe("dissatisfaction");
    const leaving = await answer("leaving", answers(4, true));
    expect(leaving.signal).toBe("leaving_intent");
    // Nota 3 está acima do limite padrão (2) e sem intenção de saída: só feedback, sem tarefa.
    expect(await answer("neutral", answers(3, false))).toMatchObject({ signal: null, taskId: null });
    const tasks = await inOrg(s, (q) => retentionTasks(q));
    expect(tasks.map((t) => [t.name, t.kind, t.reason, t.status]).sort((a, b) => String(a[1]).localeCompare(String(b[1])))).toEqual([
      ["Responsável unhappy", "dissatisfaction", "low_rating", "open"],
      ["Responsável leaving", "leaving_intent", "stated_leaving", "open"],
    ]);
    const byKind = (kind: string) => tasks.find((t) => t.kind === kind)!;
    // O core grava só os fatos; a frase da escola sai da tela, pelo dicionário (nenhuma frase pt-BR aqui).
    expect(byKind("dissatisfaction")).toMatchObject({ rating: 2, questionId: "nps", summary: "Demora na secretaria" });
    expect(byKind("leaving_intent")).toMatchObject({ rating: null, questionId: "leave", summary: null });
    expect(tasks.map((t) => t.summary ?? "").join(" ")).not.toMatch(/pretende sair|Insatisfeito|Disse que/);
    const feedback = await inOrg(s, (q) => q.many<{ contactId: string; source: string; signal: string | null; surveyId: string }>(`select contact_id as "contactId", source, signal, survey_id as "surveyId" from contact_feedback order by created_at, id`));
    expect(feedback).toHaveLength(4);
    expect(feedback.find((f) => f.contactId === s.ids.happy)).toMatchObject({ source: "survey", signal: null, surveyId: survey.id });
    // Fecha a tarefa; fechar de novo é recusado.
    await inOrg(s, (q) => closeRetentionTask(q, byKind("dissatisfaction").id, s.user, days(1)));
    expect(await codeOf(inOrg(s, (q) => closeRetentionTask(q, byKind("dissatisfaction").id, s.user, days(1))))).toBe("invalid_state");
    expect((await inOrg(s, (q) => retentionTasks(q))).map((t) => t.kind)).toEqual(["leaving_intent"]);
    expect((await inOrg(s, (q) => retentionTasks(q, "done"))).map((t) => t.kind)).toEqual(["dissatisfaction"]);
    // Já respondido, resposta inválida, pergunta de outro tipo e encerrada.
    expect(await codeOf(answer("happy", answers(1, true)))).toBe("invalid_state");
  });

  it("recusa resposta que não bate com as perguntas e depois de encerrada a pesquisa", async () => {
    const s = await school("Pesquisa inválida");
    const { invite, survey } = await launched(s);
    const send = (who: Person, a: unknown) => inOrg(s, (q) => answerSurveyInvite(q, invite(who).id, a as ReturnType<typeof answers>, s.user, T0));
    expect(await codeOf(send("happy", { answers: [{ question: "nope", kind: "scale", rating: 3 }] }))).toBe("invalid_answer");
    expect(await codeOf(send("happy", { answers: [{ question: "nps", kind: "yes_no", yes: true }] }))).toBe("invalid_answer");
    expect(await codeOf(send("happy", { answers: [{ question: "nps", kind: "scale", rating: 3 }, { question: "nps", kind: "scale", rating: 4 }] }))).toBe("invalid_answer");
    expect(await send("happy", { answers: [{ question: "nps", kind: "scale", rating: 9 }] }).then(() => "ok", () => "zod")).toBe("zod");
    expect(await send("happy", { answers: [{ question: "nps", kind: "scale", rating: 3, score: 1 }] }).then(() => "ok", () => "zod")).toBe("zod");
    const closed = await inOrg(s, (q) => closeSurvey(q, survey.id, T0));
    expect(closed.status).toBe("closed");
    expect((await inOrg(s, (q) => surveyDetail(q, survey.id))).invites.filter((i) => i.status === "queued")).toEqual([]);
    expect(await codeOf(send("happy", answers(3, false)))).toBe("invalid_state");
    expect(await codeOf(inOrg(s, (q) => launchSurvey(q, survey.id, T0)))).toBe("invalid_state");
  });

  it("o limite de insatisfação é configurável por empresa", async () => {
    const s = await school("Pesquisa limite");
    await inOrg(s, (q) => saveSurveySettings(q, { enabled: true, dissatisfactionMax: 3 }, s.user, T0));
    const { invite } = await launched(s);
    expect((await inOrg(s, (q) => answerSurveyInvite(q, invite("neutral").id, answers(3, false), s.user, T0))).signal).toBe("dissatisfaction");
    expect((await inOrg(s, (q) => answerSurveyInvite(q, invite("happy").id, answers(4, false), s.user, T0))).signal).toBeNull();
  });

  it("feedback explícito registrado à mão fica no contato; só o que o responsável disse vira tarefa", async () => {
    const s = await school("Pesquisa manual");
    const note = await inOrg(s, (q) => recordContactFeedback(q, { contactId: s.ids.happy, comment: "Elogiou a professora" }, s.user, T0));
    expect(note).toMatchObject({ signal: null, taskId: null });
    const leave = await inOrg(s, (q) => recordContactFeedback(q, { contactId: s.ids.unhappy, comment: "Vai mudar de cidade", signal: "leaving_intent" }, s.user, T0));
    expect(leave.signal).toBe("leaving_intent");
    expect((await inOrg(s, (q) => retentionTasks(q))).map((t) => [t.reason, t.summary])).toEqual([["manual", "Vai mudar de cidade"]]);
    expect(await codeOf(inOrg(s, (q) => recordContactFeedback(q, { contactId: "00000000-0000-4000-8000-000000000000", comment: "x" }, s.user, T0)))).toBe("unknown_contact");
    // Sem campo de pontuação, risco ou criança nas tabelas novas.
    const columns = await withSystem(app, (q) => q.one<{ n: string }>(
      `select count(*) as n from information_schema.columns where table_name in ('survey_settings','surveys','survey_invites','contact_feedback','retention_tasks')
         and column_name ~* '(score|risk|churn|predict|propens|child|income|renda|crianca)'`));
    expect(Number(columns?.n)).toBe(0);
  });

  it("opt-out depois do convite tira o convite da fila (campanha e funil) e a resposta tardia é recusada sem gravar nada", async () => {
    const s = await school("Pesquisa opt-out depois");
    const { invite } = await launched(s);
    const status = (who: Person) => inOrg(s, (q) => q.one<{ status: string; skip_reason: string | null }>("select status, skip_reason from survey_invites where contact_id = $1", [s.ids[who]]));
    expect(await status("happy")).toMatchObject({ status: "queued" });
    // 1. opt-out pelo caminho das campanhas.
    await inOrg(s, (q) => optOutCampaignContact(q, phoneOf(Object.keys(PEOPLE).indexOf("happy") + 1), days(1)));
    expect(await status("happy")).toEqual({ status: "skipped", skip_reason: "opt_out" });
    // 2. opt-out pelo funil (etapa opt_out).
    // (Matriculado não muda de etapa: o pedido de saída vem numa outra oportunidade do mesmo responsável, ainda em andamento.)
    const opp = await inOrg(s, (q) => q.one<{ id: string }>("insert into funnel_opportunities (organization_id, contact_id, stage, interest, source, created_at, updated_at) values ($1,$2,'contacted','irmao','csv',$3,$3) returning id", [s.org, s.ids.unhappy, T0]));
    await inOrg(s, (q) => transitionFunnel(q, opp!.id, "opt_out", s.user, days(1), "pediu para sair"));
    expect(await status("unhappy")).toEqual({ status: "skipped", skip_reason: "opt_out" });
    // 3. entrou na lista de não ligar sem passar pelo funil: o convite ainda está na fila, mas responder é recusado e o tira de lá.
    const phone = phoneOf(Object.keys(PEOPLE).indexOf("leaving") + 1);
    await inOrg(s, (q) => q.exec("insert into do_not_call (organization_id, e164, reason) values ($1,$2,'pediu')", [s.org, phone]));
    expect(await status("leaving")).toMatchObject({ status: "queued" });
    const late = await inOrg(s, (q) => answerSurveyInvite(q, invite("leaving").id, answers(1, true, "Quero sair"), s.user, days(2)));
    expect(late).toEqual({ feedbackId: null, signal: null, taskId: null, blocked: "do_not_call" });
    expect(await status("leaving")).toEqual({ status: "skipped", skip_reason: "do_not_call" });
    // Convite já tirado da fila não é mais respondido; e nada foi gravado para eles.
    expect(await codeOf(inOrg(s, (q) => answerSurveyInvite(q, invite("happy").id, answers(1, true), s.user, days(2))))).toBe("invalid_state");
    expect(await inOrg(s, (q) => q.one<{ f: string; t: string }>("select (select count(*) from contact_feedback) as f, (select count(*) from retention_tasks) as t"))).toEqual({ f: "0", t: "0" });
    // Quem não pediu para sair segue na fila e responde normal.
    expect((await inOrg(s, (q) => answerSurveyInvite(q, invite("neutral").id, answers(3, false), s.user, days(2)))).blocked).toBeNull();
  });

  it("opt-out por importação de CSV tira o convite da fila, e só o daquele telefone", async () => {
    const s = await school("Pesquisa opt-out por CSV");
    await launched(s);
    const status = (who: Person) => inOrg(s, (q) => q.one<{ status: string; skip_reason: string | null }>("select status, skip_reason from survey_invites where contact_id = $1", [s.ids[who]]));
    expect(await status("happy")).toMatchObject({ status: "queued" });
    const csv = [
      "nome,telefone,email,identificador,origem,estagio,interesse,ultimo_contato,base_contato,situacao,motivo_perda",
      `Responsável happy,${phoneOf(Object.keys(PEOPLE).indexOf("happy") + 1)},,id-1,site,new,curso,,consentimento,opt_out,`,
    ].join("\n");
    await inOrg(s, (q) => confirmFunnelImport(q, csv, s.user, days(1)));
    expect(await status("happy")).toEqual({ status: "skipped", skip_reason: "opt_out" });
    expect(await status("neutral")).toEqual({ status: "queued", skip_reason: null });
    // O opt-out do arquivo também vale para a ligação, que só lê a lista de não ligar.
    expect(await inOrg(s, (q) => q.one<{ n: string }>("select count(*) as n from do_not_call where e164 = $1 and reason = 'opt_out'", [phoneOf(Object.keys(PEOPLE).indexOf("happy") + 1)]))).toEqual({ n: "1" });
  });

  it("o lançamento só diz que cortou quando havia mais elegíveis que o limite", async () => {
    const LIMIT = 1500; // LAUNCH_LIMIT de surveys.ts
    const s = await school("Pesquisa no limite");
    const enroll = (n: number, tag: string) => inOrg(s, (q) => q.exec(
      `with c as (insert into funnel_contacts (organization_id, name, phone_e164, source, contact_basis, created_at)
         select $1, 'Responsável ' || $3 || g, '+55318' || $3 || lpad(g::text, 7, '0'), 'csv', 'consent', $4 from generate_series(1, $2::int) g returning id)
       insert into funnel_opportunities (organization_id, contact_id, stage, source, created_at, updated_at) select $1, id, 'enrolled', 'csv', $4, $4 from c`,
      [s.org, n, tag, T0]));
    const eligible = Object.values(PEOPLE).filter((p) => p.stage === "enrolled").length;
    await enroll(LIMIT - eligible, "1");
    const survey = await inOrg(s, (q) => createSurvey(q, SURVEY, s.user, T0));
    const total = (launch: { invited: number; skipped: Record<string, number> }) => launch.invited + Object.values(launch.skipped).reduce((a, b) => a + b, 0);
    // Exatamente o limite: todos entram e ninguém ficou de fora.
    const exact = await inOrg(s, (q) => launchSurvey(q, survey.id, T0));
    expect([total(exact), exact.truncated]).toEqual([LIMIT, false]);
    // Um a mais que o limite: entram só os do limite, e o aviso de corte aparece.
    await enroll(LIMIT + 1, "2");
    const over = await inOrg(s, (q) => launchSurvey(q, survey.id, days(1)));
    expect([total(over), over.truncated]).toEqual([LIMIT, true]);
    // Relançar convida o que sobrou, sem aviso.
    const rest = await inOrg(s, (q) => launchSurvey(q, survey.id, days(2)));
    expect([total(rest), rest.truncated]).toEqual([1, false]);
  }, 60_000);

  it("isolamento: outra escola não vê nem responde os convites desta", async () => {
    const a = await school("Pesquisa A");
    const b = await school("Pesquisa B");
    const { invite, survey } = await launched(a);
    expect(await codeOf(inOrg(b, (q) => answerSurveyInvite(q, invite("happy").id, answers(1, true), b.user, T0)))).toBe("not_found");
    expect(await codeOf(inOrg(b, (q) => surveyDetail(q, survey.id)))).toBe("not_found");
    expect((await inOrg(b, (q) => surveyOverview(q))).surveys).toEqual([]);
  });

  it("apagamento do titular remove convite, feedback e tarefa dele, e só dele", async () => {
    const s = await school("Pesquisa apagar");
    const { invite } = await launched(s);
    await inOrg(s, (q) => answerSurveyInvite(q, invite("unhappy").id, answers(1, true, "Quero sair"), s.user, T0));
    await inOrg(s, (q) => answerSurveyInvite(q, invite("leaving").id, answers(1, true, "Também"), s.user, T0));
    await inOrg(s, (q) => recordContactFeedback(q, { contactId: s.ids.unhappy, comment: "Ligou reclamando", signal: "dissatisfaction" }, s.user, T0));
    const count = (who: Person) => inOrg(s, async (q) => ({
      feedback: Number((await q.one<{ n: string }>("select count(*) as n from contact_feedback where contact_id = $1", [s.ids[who]]))?.n),
      tasks: Number((await q.one<{ n: string }>("select count(*) as n from retention_tasks where contact_id = $1", [s.ids[who]]))?.n),
      invites: Number((await q.one<{ n: string }>("select count(*) as n from survey_invites where contact_id = $1", [s.ids[who]]))?.n),
    }));
    expect(await count("unhappy")).toEqual({ feedback: 2, tasks: 2, invites: 1 });
    const phone = phoneOf(Object.keys(PEOPLE).indexOf("unhappy") + 1);
    await inOrg(s, (q) => eraseCaller(q, { dir: "/tmp/ozavo-no-recordings", phoneE164: phone, now: T0 }));
    expect(await count("unhappy")).toEqual({ feedback: 0, tasks: 0, invites: 0 });
    expect(await count("leaving")).toEqual({ feedback: 1, tasks: 1, invites: 1 });
    // Esquecer não deixa texto do titular em lugar nenhum.
    expect(Number((await inOrg(s, (q) => q.one<{ n: string }>("select count(*) as n from retention_tasks where summary ~ 'Ligou|Quero sair'")))?.n)).toBe(0);
  });
});
