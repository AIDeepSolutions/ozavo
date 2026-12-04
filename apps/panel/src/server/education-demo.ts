import { claimKnowledgeVersion, completeKnowledgeVersion, createKnowledgeSource, setAgentKnowledge, type OrgQuery } from "@ozavo/core";
import { z } from "zod";
import agents from "../i18n/pt-BR/agents";

export const EDUCATION_DEMO_NAME = "Secretaria de matrículas (demonstração fictícia)";
const SOURCE_NAME = "Colégio Exemplo — base fictícia v2026-12-04";

/** Por padrão só banco local descartável; destino publicado exige opt-in e identidade da demo. */
export function validateEducationDemoTarget(databaseUrl: string, organizationId: string, consent: boolean, existingDemo = false): void {
  if (!consent || !z.uuid().safeParse(organizationId).success) throw new Error("Use --local-demo e o UUID da organização de demonstração.");
  let url: URL;
  try { url = new URL(databaseUrl); } catch { throw new Error("URL de banco inválida."); }
  if (!["postgres:", "postgresql:"].includes(url.protocol)) throw new Error("URL de Postgres inválida.");
  if (existingDemo) return; // CLI exige dois usuários existentes e agente de origem no tenant.
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || !/^\/(?:ozavo_)?(?:demo|test)(?:_[a-z0-9]+)*$/.test(url.pathname)) {
    throw new Error("O seed só aceita Postgres local com banco demo/test (ou ozavo_demo/ozavo_test). Nunca use produção ou túnel de produção.");
  }
}

/** Executar em withOrg: trava por tenant torna inclusive duas execuções concorrentes idempotentes. */
export async function seedEducationDemo(q: OrgQuery, text: string, now: Date, options: { expectedEmails?: string[]; sourceAgentId?: string } = {}): Promise<{ agentId: string; sourceId: string }> {
  if (!text.startsWith("# Colégio Exemplo — BASE FICTÍCIA")) throw new Error("Use apenas o template fictício versionado.");
  await q.exec("select pg_advisory_xact_lock(hashtext($1))", [`education-demo:${q.organizationId}`]);
  const emails = options.expectedEmails ?? ["demo@ozavo.test"];
  if (new Set(emails).size !== emails.length || !emails.every(email => z.email().safeParse(email).success)) throw new Error("Usuários de demonstração inválidos.");
  const users = await q.many<{ id: string }>("select id from users where email = any($1::text[]) and disabled_at is null and role in ('owner', 'admin')", [emails]);
  if (users.length !== emails.length) throw new Error("Os usuários de demonstração devem existir e estar ativos nesta organização.");
  let agent = await q.one<{ id: string }>("select id from agents where name = $1", [EDUCATION_DEMO_NAME]);
  if (!agent) {
    const sourceAgentId = options.sourceAgentId;
    if (sourceAgentId) {
      agent = await q.one<{ id: string }>(
        `insert into agents (organization_id, name, role_label, instructions, greeting, engine, voice_id, language, tools, enabled,
                             max_call_seconds, cost_ceiling_cents, transfer_to_e164, follow_up_owner_user_id, vocabulary,
                             listening_environment, llm_profile, latency_bridge, latency_speculation)
         select organization_id, $2, $3, $4, $5, engine, voice_id, language, $6, false,
                max_call_seconds, cost_ceiling_cents, transfer_to_e164, follow_up_owner_user_id, vocabulary,
                listening_environment, llm_profile, latency_bridge, latency_speculation from agents where id = $1 returning id`,
        [sourceAgentId, EDUCATION_DEMO_NAME, agents.wizard.enrollment.name, agents.wizard.enrollment.instructions,
          "Colégio Exemplo, demonstração fictícia. Sou a assistente de IA da secretaria de matrículas. Como posso ajudar?",
          ["agenda_horarios_livres", "agenda_marcar", "agenda_remarcar", "agenda_cancelar", "create_task", "transfer_to_human", "end_call"]],
      );
    } else {
      agent = await q.one<{ id: string }>(
        `insert into agents (organization_id, name, role_label, instructions, greeting, engine, tools, enabled)
         values ($1, $2, $3, $4, $5, 'simulated', $6, false) returning id`,
        [q.organizationId, EDUCATION_DEMO_NAME, agents.wizard.enrollment.name, agents.wizard.enrollment.instructions,
          "Colégio Exemplo, demonstração fictícia. Sou a assistente de IA da secretaria de matrículas. Como posso ajudar?",
          ["agenda_horarios_livres", "agenda_marcar", "agenda_remarcar", "agenda_cancelar", "create_task", "transfer_to_human", "end_call"]],
      );
    }
  }
  if (!agent) throw new Error("Agente de demonstração não criado.");
  let source = await q.one<{ id: string }>("select id from knowledge_sources where name = $1", [SOURCE_NAME]);
  if (!source) {
    const created = await createKnowledgeSource(q, { name: SOURCE_NAME, kind: "text", text, createdBy: null, now });
    if (!await claimKnowledgeVersion(q, created.versionId, now)) throw new Error("Versão de demonstração não reivindicada.");
    // Demo offline em modo full: texto inteiro no prompt, sem embedding falso ou chamada paga.
    // A tarefa de indexação enfileirada encontra a versão pronta e termina sem provedor.
    await completeKnowledgeVersion(q, { ...created, text, chunks: [], tokenCount: Math.ceil(text.length / 4), embeddingTokens: 0, costMicrocents: 0, now });
    source = { id: created.sourceId };
  }
  await setAgentKnowledge(q, agent.id, { sourceIds: [source.id], mode: "full", only: true }, now);
  return { agentId: agent.id, sourceId: source.id };
}
