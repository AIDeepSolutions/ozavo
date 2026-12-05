import { chunkText, claimKnowledgeVersion, completeKnowledgeVersion, createKnowledgeSource, encryptSecret, setAgentKnowledge, withOrg, withSystem, type ClaimedTask } from "@ozavo/core";
import { metaSignature } from "@ozavo/tools";
import { afterAll, describe, expect, it } from "vitest";
import routine from "../../../../../../routines/src/routines/whatsapp_text_reply";
import { fakeEmbedding } from "../../../../../../../packages/core/test/fake-embeddings";
import { createOrganization, startPanel } from "../../../../../test/kit";
import { POST } from "./whatsapp-meta/route";

// Ponta a ponta com a Meta falsa: webhook assinado → mensagem e tarefa na fila → a mesma tarefa
// executada pela rotina → agente com base de conhecimento → resposta enviada à Graph API falsa.
const panel = startPanel();
const secretKey = panel.deps.secretKey;
const secretOf = (phoneId: string): string => `e2e-secret-${phoneId}`;
const phone = "5511977776666";
const timestamp = String(Math.floor(panel.deps.clock.now().getTime() / 1000));
afterAll(async () => { await panel.close(); });

const TEXT = "A consulta de avaliação custa cento e cinquenta reais e dura quarenta minutos.";

async function setup(name: string, phoneId: string, knowledge: boolean): Promise<string> {
  const org = await createOrganization(panel.app, name);
  await withSystem(panel.app, (q) => q.exec("insert into real_send_settings (organization_id, enabled, updated_at) values ($1, true, now()) on conflict (organization_id) do update set enabled = true", [org]));
  await withSystem(panel.app, (q) => q.exec(
    `insert into whatsapp_meta_accounts (organization_id, business_account_id, phone_number_id, access_token_enc, verify_token_enc, app_secret_enc, enabled, message_cost_microcents, cost_ceiling_microcents, created_at, updated_at)
     values ($1, 'biz-e2e', $2, $3, $4, $5, true, 100, 100000, now(), now())`,
    [org, phoneId, encryptSecret("access-e2e", secretKey), encryptSecret("verify-e2e", secretKey), encryptSecret(secretOf(phoneId), secretKey)],
  ));
  const now = panel.deps.clock.now();
  await withOrg(panel.app, org, async (q) => {
    const agent = await q.one<{ id: string }>("insert into agents (organization_id, name, engine) values ($1, 'Agente texto', 'simulated') returning id", [org]);
    if (!knowledge || !agent) return;
    const created = await createKnowledgeSource(q, { name: "Clínica", kind: "text", text: TEXT, createdBy: null, now });
    const claimed = await claimKnowledgeVersion(q, created.versionId, now);
    if (!claimed) throw new Error("not claimed");
    const chunks = chunkText(TEXT);
    await completeKnowledgeVersion(q, { versionId: created.versionId, sourceId: created.sourceId, text: TEXT, chunks: chunks.map((c) => ({ ...c, embedding: fakeEmbedding(c.content) })), tokenCount: 20, embeddingTokens: 20, costMicrocents: 0, now });
    await setAgentKnowledge(q, agent.id, { sourceIds: [created.sourceId], mode: "rag", only: true }, now);
  });
  return org;
}

const inbound = (phoneId: string, messageId: string, text: string) => JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "biz", changes: [{ field: "messages", value: { metadata: { phone_number_id: phoneId }, messages: [{ id: messageId, from: phone, timestamp, type: "text", text: { body: text } }] } }] }] });

/** Pega da fila a tarefa que o webhook enfileirou para esta organização e a marca como reivindicada. */
async function claimQueued(org: string): Promise<ClaimedTask> {
  const row = await withSystem(panel.app, (q) => q.one<{ id: string; call_id: string | null; kind: string; payload: Record<string, unknown>; attempts: number }>(
    "update tasks set status = 'running', attempts = attempts + 1 where id = (select id from tasks where organization_id = $1 and kind = 'whatsapp_text_reply' and status = 'queued' order by created_at limit 1) returning id, call_id, kind, payload, attempts", [org]));
  if (!row) throw new Error("Nenhuma tarefa whatsapp_text_reply na fila");
  return { id: row.id, organizationId: org, callId: row.call_id, kind: row.kind, payload: row.payload, attempts: row.attempts };
}

async function chain(org: string, phoneId: string, messageId: string, text: string, reply: string): Promise<{ requests: Array<{ url: string; body: unknown }> }> {
  const raw = inbound(phoneId, messageId, text);
  const response = await POST(new Request("https://panel.test/api/v1/webhooks/whatsapp-meta", { method: "POST", body: raw, headers: { "x-hub-signature-256": metaSignature(raw, secretOf(phoneId)) } }));
  expect(response.status).toBe(200);
  const claimed = await claimQueued(org);
  expect(claimed.payload).toMatchObject({ messageId, text });
  const graph: Array<{ url: string; body: unknown }> = [];
  await routine.run(claimed, { db: panel.app, clock: panel.deps.clock, secretKey, lookup: async () => ["93.184.216.34"], fetch: async (input, init = {}) => { graph.push({ url: String(input), body: JSON.parse(String(init.body)) }); return new Response(JSON.stringify({ messages: [{ id: reply }] }), { status: 200 }); } });
  return { requests: graph };
}

describe("WhatsApp oficial: webhook → fila → rotina → agente → envio (Meta falsa)", () => {
  it("responde com o trecho da base, oferece visita, grava wamid, uso e eventos", async () => {
    const org = await setup("Meta E2E base", "phone-e2e-base", true);
    const { requests } = await chain(org, "phone-e2e-base", "wamid.e2e.in1", "consulta avaliação custa quanto", "wamid.e2e.out1");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toContain("/phone-e2e-base/messages");
    expect(requests[0]?.body).toMatchObject({ to: phone, type: "text", text: { body: expect.stringContaining("cento e cinquenta reais") } });
    expect(JSON.stringify(requests[0]?.body)).toContain("marcar uma visita");
    const rows = await withSystem(panel.app, (q) => q.many<{ message_id: string; direction: string; status: string }>("select message_id, direction, status from whatsapp_meta_messages where organization_id = $1 order by direction", [org]));
    expect(rows).toEqual([{ message_id: "wamid.e2e.in1", direction: "inbound", status: "received" }, { message_id: "wamid.e2e.out1", direction: "outbound", status: "sent" }]);
    const kinds = (await withSystem(panel.app, (q) => q.many<{ kind: string; payload: Record<string, unknown> }>("select kind, payload from organization_events where organization_id = $1 order by id", [org])));
    expect(kinds.map((e) => e.kind)).toEqual(["whatsapp_meta_message_received", "whatsapp_meta_message_sent"]);
    expect(kinds[1]?.payload).toMatchObject({ messageId: "wamid.e2e.out1", inReplyTo: "wamid.e2e.in1", grounded: true });
    expect(await withSystem(panel.app, (q) => q.one("select count(*)::int as n, sum(cost_microcents)::int as micro from usage_ledger where organization_id = $1 and component = 'whatsapp_meta'", [org]))).toEqual({ n: 1, micro: 100 });
  });

  it("sem trecho na base não inventa: diz que não encontrou e encaminha a uma pessoa", async () => {
    const org = await setup("Meta E2E sem fonte", "phone-e2e-nofonte", true);
    const { requests } = await chain(org, "phone-e2e-nofonte", "wamid.e2e.in2", "vocês vendem automóveis", "wamid.e2e.out2");
    const text = JSON.stringify(requests[0]?.body);
    expect(text).toContain("Não encontrei essa informação");
    expect(text).toContain("pessoa da equipe");
    expect(text).not.toContain("cento e cinquenta");
    expect(await withSystem(panel.app, (q) => q.one("select payload->>'grounded' as g from organization_events where organization_id = $1 and kind = 'whatsapp_meta_message_sent'", [org]))).toEqual({ g: "false" });
  });
});
