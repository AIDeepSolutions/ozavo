import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrg } from "@ozavo/core";
import { call, createOrganization, createUser, startPanel } from "../../../../test/kit";
import { GET as overview, POST as create, PUT as settings } from "./surveys/route";
import { GET as detail, PUT as update } from "./surveys/[id]/route";
import { POST as launch } from "./surveys/[id]/launch/route";
import { POST as close } from "./surveys/[id]/close/route";
import { POST as answer } from "./surveys/invites/[id]/route";
import { POST as feedback } from "./surveys/feedback/route";
import { POST as closeTask } from "./surveys/tasks/[id]/close/route";
import { POST as erase } from "./privacy/erasure/route";
import { POST as exportData } from "./privacy/export/route";

const panel = startPanel();
let org: string; let other: string;
let owner: string; let admin: string; let manager: string; let operator: string; let attendant: string; let finance: string; let auditor: string; let commercial: string; let outsider: string;
const PHONES = ["+5531999990901", "+5531999990902", "+5531999990903"];
const SURVEY = {
  name: "Satisfação de março",
  questions: [
    { id: "nps", kind: "scale", prompt: "Como você avalia a escola, de 1 a 5?", role: "satisfaction" },
    { id: "leave", kind: "yes_no", prompt: "Pretende sair da escola no ano que vem?", role: "leaving_intent" },
    { id: "free", kind: "text", prompt: "Quer deixar um comentário?" },
  ],
};
const contactIds: string[] = [];

beforeAll(async () => {
  org = await createOrganization(panel.app, "Surveys school");
  other = await createOrganization(panel.app, "Other surveys school");
  owner = (await createUser(panel.app, org, "owner")).cookie;
  admin = (await createUser(panel.app, org, "admin")).cookie;
  manager = (await createUser(panel.app, org, "manager")).cookie;
  operator = (await createUser(panel.app, org, "operator")).cookie;
  attendant = (await createUser(panel.app, org, "attendant")).cookie;
  finance = (await createUser(panel.app, org, "finance")).cookie;
  auditor = (await createUser(panel.app, org, "auditor")).cookie;
  commercial = (await createUser(panel.app, org, "commercial")).cookie;
  outsider = (await createUser(panel.app, other, "owner")).cookie;
  await withOrg(panel.app, org, async (q) => {
    for (const phone of PHONES) {
      const contact = await q.one<{ id: string }>("insert into funnel_contacts (organization_id, name, phone_e164, source, contact_basis, created_at) values ($1,'Responsável Fictício',$2,'csv','consent',$3) returning id", [org, phone, panel.clock.at]);
      await q.exec("insert into funnel_opportunities (organization_id, contact_id, stage, source, created_at, updated_at) values ($1,$2,'enrolled','csv',$3,$3)", [org, contact!.id, panel.clock.at]);
      contactIds.push(contact!.id);
    }
  });
});
afterAll(() => panel.close());

const ids = (r: { data?: unknown }): string => (r.data as { id: string }).id;

describe("survey (RF-07) routes, test mode", () => {
  it("is off by default: creating is refused and nothing is stored", async () => {
    expect((await call(overview, { cookie: owner })).data).toMatchObject({ settings: { enabled: false }, surveys: [], tasks: [] });
    const refused = await call(create, { method: "POST", cookie: owner, body: SURVEY });
    expect([refused.status, refused.code]).toEqual([409, "module_disabled"]);
    expect((await call(settings, { method: "PUT", cookie: owner, body: { enabled: true } })).data).toMatchObject({ enabled: true, dissatisfactionMax: 2 });
  });

  it("owner and admin operate, the manager only sees, every other profile is 403", async () => {
    expect((await call(overview)).status).toBe(401);
    for (const cookie of [operator, attendant, finance, auditor, commercial]) {
      expect((await call(overview, { cookie })).status).toBe(403);
      expect((await call(create, { method: "POST", cookie, body: SURVEY })).status).toBe(403);
      expect((await call(settings, { method: "PUT", cookie, body: { enabled: false } })).status).toBe(403);
      expect((await call(feedback, { method: "POST", cookie, body: { contactId: contactIds[0], comment: "x" } })).status).toBe(403);
    }
    expect((await call(overview, { cookie: manager })).status).toBe(200);
    expect((await call(create, { method: "POST", cookie: manager, body: SURVEY })).status).toBe(403);
    expect((await call(settings, { method: "PUT", cookie: manager, body: { enabled: false } })).status).toBe(403);
    expect((await call(feedback, { method: "POST", cookie: manager, body: { contactId: contactIds[0], comment: "x" } })).status).toBe(403);
    expect((await call(create, { method: "POST", cookie: outsider, body: SURVEY })).code).toBe("module_disabled");
  });

  it("rejects questions about income or the child, and unknown fields", async () => {
    for (const prompt of ["Qual a renda da família?", "Como está a criança?"]) {
      expect((await call(create, { method: "POST", cookie: owner, body: { name: "x", questions: [{ id: "a", kind: "text", prompt }] } })).status).toBe(400);
    }
    expect((await call(create, { method: "POST", cookie: owner, body: { ...SURVEY, riskScore: 1 } })).status).toBe(400);
  });

  it("create → launch → answer → human task → manager closes it", async () => {
    const created = await call(create, { method: "POST", cookie: admin, body: SURVEY });
    expect(created.data).toMatchObject({ status: "draft" });
    const params = { id: ids(created) };
    expect((await call(update, { method: "PUT", cookie: admin, params, body: { ...SURVEY, name: "Satisfação 2" } })).data).toMatchObject({ name: "Satisfação 2" });
    expect((await call(launch, { method: "POST", cookie: manager, params })).status).toBe(403);
    expect((await call(launch, { method: "POST", cookie: outsider, params })).status).toBe(409);
    await call(settings, { method: "PUT", cookie: outsider, body: { enabled: true } });
    expect((await call(launch, { method: "POST", cookie: outsider, params })).status).toBe(404);
    const launched = await call(launch, { method: "POST", cookie: owner, params });
    expect(launched.data).toMatchObject({ invited: 3, skipped: { opt_out: 0 } });
    expect((await call(detail, { cookie: outsider, params })).status).toBe(404);
    const listed = ((await call(detail, { cookie: manager, params })).data as { invites: { id: string; contactId: string; status: string }[] }).invites;
    // O primeiro responsável (PHONES[0]) é o que responde com intenção de saída; o segundo, com nota 5.
    const invites = contactIds.map((id) => listed.find((i) => i.contactId === id)!);
    expect(listed.map((i) => i.status)).toEqual(["queued", "queued", "queued"]);
    const body = { answers: [{ question: "nps", kind: "scale", rating: 1 }, { question: "leave", kind: "yes_no", yes: true }, { question: "free", kind: "text", text: "Vou sair" }] };
    for (const cookie of [manager, operator, attendant]) expect((await call(answer, { method: "POST", cookie, params: { id: invites[0]!.id }, body })).status).toBe(403);
    expect((await call(answer, { method: "POST", cookie: outsider, params: { id: invites[0]!.id }, body })).status).toBe(404);
    expect((await call(answer, { method: "POST", cookie: owner, params: { id: invites[0]!.id }, body: { answers: [{ question: "zzz", kind: "text", text: "a" }] } })).code).toBe("invalid_answer");
    const sent = await call(answer, { method: "POST", cookie: owner, params: { id: invites[0]!.id }, body });
    expect(sent.data).toMatchObject({ signal: "leaving_intent" });
    expect((await call(answer, { method: "POST", cookie: owner, params: { id: invites[0]!.id }, body })).code).toBe("invalid_state");
    const fine = { answers: [{ question: "nps", kind: "scale", rating: 5 }] };
    expect((await call(answer, { method: "POST", cookie: admin, params: { id: invites[1]!.id }, body: fine })).data).toMatchObject({ signal: null, taskId: null });
    const tasks = (await call(overview, { cookie: manager })).data as { tasks: { id: string; kind: string; summary: string }[] };
    expect(tasks.tasks).toEqual([expect.objectContaining({ kind: "leaving_intent", questionId: "leave", rating: null, summary: "Vou sair" })]);
    // Tarefa humana: o gestor trata; perfil fora da lista não.
    for (const cookie of [operator, attendant, finance, auditor, commercial]) expect((await call(closeTask, { method: "POST", cookie, params: { id: tasks.tasks[0]!.id } })).status).toBe(403);
    expect((await call(closeTask, { method: "POST", cookie: outsider, params: { id: tasks.tasks[0]!.id } })).status).toBe(404);
    expect((await call(closeTask, { method: "POST", cookie: manager, params: { id: tasks.tasks[0]!.id } })).data).toEqual({ closed: true });
    expect((await call(closeTask, { method: "POST", cookie: manager, params: { id: tasks.tasks[0]!.id } })).code).toBe("invalid_state");
    expect(((await call(overview, { cookie: manager })).data as { tasks: unknown[] }).tasks).toEqual([]);
    expect((await call(close, { method: "POST", cookie: manager, params })).status).toBe(403);
    expect((await call(close, { method: "POST", cookie: owner, params })).data).toMatchObject({ status: "closed" });
    // A trilha diz quem lançou e quem encerrou (t831 A4), pela rota e não só pela função.
    const trail = await withOrg(panel.app, org, (q) => q.many<{ actor: string | null; action: string }>("select actor_user_id as actor, payload->>'action' as action from organization_events where kind = 'survey_lifecycle_changed' order by at, id"));
    expect(trail.map((e) => e.action)).toEqual(["launch", "close"]);
    expect(trail.every((e) => e.actor !== null)).toBe(true);
    // Nada saiu: o processo de voz não recebeu pedido algum.
    expect(panel.voice.requests).toEqual([]);
  });

  it("records explicit feedback on the contact, by hand", async () => {
    const r = await call(feedback, { method: "POST", cookie: owner, body: { contactId: contactIds[2], comment: "Reclamou do transporte", signal: "dissatisfaction" } });
    expect(r.data).toMatchObject({ signal: "dissatisfaction" });
    expect((await call(feedback, { method: "POST", cookie: owner, body: { contactId: "00000000-0000-4000-8000-000000000000", comment: "x" } })).code).toBe("unknown_contact");
    expect((await call(feedback, { method: "POST", cookie: owner, body: { contactId: contactIds[2], comment: "x", signal: "churn_risk" } })).status).toBe(400);
    expect((await call(feedback, { method: "POST", cookie: owner, body: { contactId: contactIds[2], comment: "x", score: 9 } })).status).toBe(400);
  });

  it("exports and erases the feedback, tasks and invites of the data subject", async () => {
    const exported = await call(exportData, { method: "POST", cookie: owner, body: { phone: PHONES[0] } });
    const lines = ((exported.data as { content: string }).content).trim().split("\n").map((l) => JSON.parse(l) as { type: string; retention?: { feedback: unknown[]; tasks: unknown[]; invites: unknown[] } });
    const retention = lines.find((l) => l.type === "funnel_contact")?.retention;
    expect(retention?.feedback).toEqual([expect.objectContaining({ source: "survey", survey: "Satisfação 2", signal: "leaving_intent", answers: expect.arrayContaining([expect.objectContaining({ text: "Vou sair" })]) })]);
    expect(retention?.tasks).toEqual([expect.objectContaining({ kind: "leaving_intent", status: "done" })]);
    expect(retention?.invites).toEqual([expect.objectContaining({ survey: "Satisfação 2", status: "answered" })]);
    expect((await call(erase, { method: "POST", cookie: owner, body: { phone: PHONES[0] } })).data).toMatchObject({ contacts: 1 });
    const left = await withOrg(panel.app, org, async (q) => ({
      mine: Number((await q.one<{ n: string }>("select (select count(*) from contact_feedback where contact_id = $1) + (select count(*) from retention_tasks where contact_id = $1) + (select count(*) from survey_invites where contact_id = $1) as n", [contactIds[0]]))?.n),
      others: Number((await q.one<{ n: string }>("select count(*) as n from contact_feedback"))?.n),
    }));
    expect(left).toEqual({ mine: 0, others: 2 });
    expect((await call(exportData, { method: "POST", cookie: owner, body: { phone: PHONES[0] } })).text).not.toContain("Vou sair");
  });
});
