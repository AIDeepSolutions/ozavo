import { loadKnowledgeDocuments, searchKnowledge } from "./knowledge";
import type { OrgQuery } from "./types";

export interface TextAgentAnswer { text: string; grounded: boolean; offeredVisit: boolean }

/** Resposta curta e conservadora para o canal de texto: sem trecho da base, não inventa. */
export async function answerTextMessage(q: OrgQuery, question: string): Promise<TextAgentAnswer> {
  const agent = await q.one<{ id: string; knowledge_mode: "auto" | "rag" | "full"; knowledge_only: boolean }>(
    "select id, knowledge_mode, knowledge_only from agents where enabled order by created_at, id limit 1",
  );
  if (!agent) return { text: "Não encontrei um agente configurado para responder agora. Posso encaminhar você para uma pessoa da equipe e também ajudar a marcar uma visita.", grounded: false, offeredVisit: true };
  const sources = await q.many<{ id: string }>("select source_id as id from agent_knowledge_sources where agent_id = $1", [agent.id]);
  const ids = sources.map((source) => source.id);
  const hits = agent.knowledge_mode === "full" ? [] : await searchKnowledge(q, { sourceIds: ids, question, k: 3 });
  if (hits.length > 0) return { text: `${hits[0]?.content}\n\nSe quiser, posso ajudar a marcar uma visita.`, grounded: true, offeredVisit: true };
  if (agent.knowledge_mode === "full") {
    const documents = await loadKnowledgeDocuments(q, ids);
    if (documents.length > 0) return { text: `${documents[0]?.text.slice(0, 900)}\n\nSe quiser, posso ajudar a marcar uma visita.`, grounded: true, offeredVisit: true };
  }
  return { text: agent.knowledge_only ? "Não encontrei essa informação na base de conhecimento. Posso encaminhar você para uma pessoa da equipe e ajudar a marcar uma visita." : "Não tenho informação suficiente para responder com segurança. Posso encaminhar você para uma pessoa da equipe e ajudar a marcar uma visita.", grounded: false, offeredVisit: true };
}
