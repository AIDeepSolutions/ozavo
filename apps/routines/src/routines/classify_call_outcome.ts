import { RUBRIC_VERSION, callAnalysisSchema, queueWebhookEventOrReport, decryptSecret, recordEvent, scoreOf, verifyAgainstTranscript, withOrg, type OrgQuery, type TranscriptTurn } from "@ozavo/core";
import {
  ANALYSIS_SETTING,
  MICROCENTS_PER_CENT,
  OUTCOME_SETTING,
  ANALYSIS_TIMEOUT_MS,
  analysisEnabledOf,
  classifyDestinationOf,
  engineClassifyTargetSetting,
  loadEngines,
  outcomeEnabledOf,
  settleOutcome,
  type CallOutcome,
  type ClassifyDestinationRefusal,
  type ClassifyFailure,
  type ClassifyResult,
  type ClassifyTarget,
} from "@ozavo/voice-engine";
import { safeFetch, UnsafeDestinationError } from "@ozavo/tools";
import type { Routine, RoutineDeps } from "../types";

/** Mesmo nome que o painel usa: a chave do motor, cifrada. */
const engineKeySetting = (engineId: string): string => `engine.${engineId}.api_key`;

/** Uma ligação longa não precisa inteira: o desfecho mora no fim da conversa. */
const TRANSCRIPT_LIMIT = 6000;

/** Por que a análise não foi pedida, ou não foi gravada. */
type AnalysisNotDoneReason = "no_speech" | "no_key" | "engine_cannot_analyze" | "cost_ceiling" | ClassifyFailure | ClassifyDestinationRefusal;

// O prazo do pedido só de desfecho; o completo, com a análise, tem o dele (`ANALYSIS_TIMEOUT_MS`).
const OUTCOME_TIMEOUT_MS = 10_000;
// A resposta da análise passa dos 16 KB que a guarda aceita por padrão para um conector.
const CLASSIFY_MAX_BYTES = 1024 * 1024;
// Status que a especificação proíbe de ter corpo num `Response`.
const NULL_BODY_STATUS = new Set([204, 205, 304]);

/**
 * O `fetch` do endpoint configurado: o pedido passa pela guarda de rede dos conectores (`safeFetch`),
 * com o DNS resolvido e cada redirecionamento conferido. `refused` marca que foi a guarda que recusou,
 * para a linha do tempo dizer isso em vez de "o provedor não respondeu".
 */
function guardedFetch(deps: RoutineDeps, timeoutMs: number): { fetch: typeof fetch; refused: () => boolean } {
  let refused = false;
  const guarded: typeof fetch = async (input, init) => {
    try {
      const response = await safeFetch(
        String(input),
        { method: init?.method ?? "GET", headers: Object.fromEntries(new Headers(init?.headers).entries()), body: typeof init?.body === "string" ? init.body : undefined },
        { fetch: deps.fetch, lookup: deps.lookup, timeoutMs, maxBytes: CLASSIFY_MAX_BYTES },
      );
      return new Response(NULL_BODY_STATUS.has(response.status) ? null : response.body, { status: response.status });
    } catch (error) {
      if (error instanceof UnsafeDestinationError) refused = true;
      throw error;
    }
  };
  return { fetch: guarded, refused: () => refused };
}

interface Pendente {
  engineId: string;
  /** A chave que vai no pedido, cifrada: a do endpoint configurado, ou a do motor sem endpoint. */
  stored: string;
  /** Endpoint e modelo da classificação gravados pelo dono; vazio é o padrão do motor. */
  target: ClassifyTarget;
  /** O desfecho foi pedido pelo dono (`calls.outcome_enabled`) e ainda não está gravado. */
  outcome: boolean;
  /** A análise foi pedida (`calls.analysis_enabled`), dá para pedir e ainda não está gravada. */
  analysis: boolean;
  /** As falas inteiras, para a checagem das citações da análise. */
  turns: TranscriptTurn[];
  transcript: string;
  tools: string[];
}

const notAnalyzed = (q: OrgQuery, callId: string, reason: AnalysisNotDoneReason, details: object, at: Date): Promise<void> =>
  recordEvent(q, callId, "analysis_not_done", { reason, ...details }, at);

/**
 * Diz o que aconteceu na ligação — o desfecho comercial, não o relato técnico — e, com a análise
 * ligada, como foi o atendimento: a nota pela régua, a temperatura e as objeções.
 *
 * Desligado de fábrica: só roda com `calls.outcome_enabled` ou `calls.analysis_enabled` ligado pelo
 * dono, porque cada ligação lida é uma chamada paga ao provedor, com a transcrição em texto. Com a
 * análise ligada, o pedido é o completo, e o desfecho é gravado junto: veio na mesma resposta, já
 * pago. Só com o desfecho ligado, o pedido é exatamente o de antes da análise. Nunca são duas
 * chamadas pagas para a mesma ligação (desenho `docs/specs/2026-11-13-analise-da-ligacao.md`).
 *
 * A leitura é do **motor do agente**: quem fala é quem lê, e a chave já está guardada. Sem motor
 * que classifique ou sem chave, o desfecho não é gravado e a próxima execução, quando a chave
 * existir, classifica. A análise que não dá para pedir vira `analysis_not_done` com o motivo.
 *
 * O destino da classificação não é fixo: `engine.<id>.classify_target` leva o pedido a um
 * provedor compatível com OpenAI (DeepSeek, Qwen, OpenRouter, Groq), com a chave própria desse
 * endpoint, nunca a do motor, e pela guarda de rede dos conectores. Endpoint sem a chave dele, ou
 * que não passa na guarda, não recebe nada, e a linha do tempo diz por quê. Sem endpoint, o pedido
 * é o de sempre, no endereço oficial do motor, com a chave do motor.
 *
 * O custo segue o caminho do custo da voz: uma linha no extrato (`usage_ledger`) e a soma em
 * `calls.cost_cents`, uma vez por chamada ao provedor. A linha guarda o micro-centavo
 * (`cost_microcents`), porque ler uma ligação custa cerca de 0,03 centavo e o centavo inteiro por
 * leitura seria trinta vezes o valor de tabela; `calls.cost_cents` é o extrato somado e arredondado
 * uma vez só. Com endpoint e modelo configurados, o preço do modelo não é conhecido pelo projeto: o
 * consumo vai ao extrato e o custo fica zero, em vez de um número errado. Sem endpoint, quem cobra é
 * o provedor do motor e só o modelo de tabela é pedido — modelo fora dela que esteja gravado cai no
 * de tabela, porque cobrar sem medir não é custo, é dívida escondida. Ligação que já atingiu o teto
 * do agente não é lida — o teto continua sendo comparado com o mesmo `calls.cost_cents`, na mesma
 * unidade de antes. Falha do provedor e teto
 * atingido viram `outcome_not_classified` (desfecho pedido) e `analysis_not_done` (análise pedida)
 * na linha do tempo, cada um com o motivo.
 *
 * Roda depois de `summarize_call`, que é quem enfileira. A chamada ao provedor acontece fora da
 * transação (leva até trinta segundos) e não lança: falha não devolve a tarefa à fila para pagar de novo.
 */
const routine: Routine = {
  kind: "classify_call_outcome",
  async run(task, deps) {
    if (!task.callId) throw new Error("classify_call_outcome needs a task with callId");
    const callId = task.callId;
    const engines = await loadEngines();

    const pendente = await withOrg(deps.db, task.organizationId, async (q): Promise<Pendente | null> => {
      // Desligadas de fábrica. A tarefa pode ter entrado na fila antes de alguém desligar: confere de novo.
      const settings = await q.many<{ key: string; value: unknown }>("select key, value from settings where key = any($1)", [[OUTCOME_SETTING, ANALYSIS_SETTING]]);
      const outcomeOn = outcomeEnabledOf(settings.find((row) => row.key === OUTCOME_SETTING)?.value);
      const analysisOn = analysisEnabledOf(settings.find((row) => row.key === ANALYSIS_SETTING)?.value);
      if (!outcomeOn && !analysisOn) return null;

      const call = await q.one<{ agent_id: string | null; outcome: CallOutcome | null; analyzed: boolean; cost_cents: number }>(
        "select agent_id, outcome, analyzed_at is not null or analysis is not null as analyzed, cost_cents from calls where id = $1",
        [callId],
      );
      if (!call) throw new Error(`Call ${callId} not found in this organization`);
      // Já lido: chamar o provedor de novo custaria dinheiro para escrever o mesmo.
      const outcome = outcomeOn && call.outcome === null;
      let analysis = analysisOn && !call.analyzed;
      if ((!outcome && !analysis) || call.agent_id === null) return null;

      const agent = await q.one<{ engine: string; cost_ceiling_cents: number }>("select engine, cost_ceiling_cents from agents where id = $1", [call.agent_id]);
      if (!agent) return null;
      const now = deps.clock.now();

      const events = await q.many<{ kind: string; text: string | null; name: string | null }>(
        `select kind, payload->>'text' as text, payload->>'name' as name from call_events
          where call_id = $1 and kind in ('transcript_user', 'transcript_agent', 'tool_called') order by id`,
        [callId],
      );
      const turns = events.flatMap((event): TranscriptTurn[] =>
        event.kind !== "tool_called" && event.text ? [{ speaker: event.kind === "transcript_user" ? "user" : "agent", text: event.text }] : [],
      );
      const falas = turns.map((turn) => `${turn.speaker === "user" ? "Cliente" : "Agente"}: ${turn.text}`);
      const toolNames = [...new Set(events.flatMap((event) => (event.kind === "tool_called" && event.name ? [event.name] : [])))];
      // Sem fala nenhuma não há o que ler: melhor não gastar uma chamada para responder "unknown".
      if (falas.length === 0) {
        if (analysis) await notAnalyzed(q, callId, "no_speech", { engine: agent.engine }, now);
        return null;
      }

      // O motor simulado não lê conversa e não declara análise: o desfecho segue como sempre.
      const engine = engines.get(agent.engine);
      if (analysis && !(engine?.classifyOutcome && engine.analyzes)) {
        await notAnalyzed(q, callId, "engine_cannot_analyze", { engine: agent.engine }, now);
        analysis = false;
        if (!outcome) return null;
      }

      // O destino da classificação, se o dono configurou um (só o motor que declara aceita). Com
      // endpoint, a chave é a dele; sem, a do motor. O painel valida ao gravar; aqui é a segunda
      // leitura, para o banco editado à mão não virar pedido para um endereço interno.
      const alvo = engine?.classifyTarget
        ? await q.one<{ value: unknown }>("select value from settings where key = $1", [engineClassifyTargetSetting(agent.engine)])
        : null;
      const destino = classifyDestinationOf(alvo?.value);
      if (!destino.ok) {
        const details = { engine: agent.engine };
        if (outcome) await recordEvent(q, callId, "outcome_not_classified", { reason: destino.reason, ...details }, now);
        if (analysis) await notAnalyzed(q, callId, destino.reason, details, now);
        return null;
      }
      const chave = destino.endpointKey !== undefined ? { value: destino.endpointKey } : await q.one<{ value: unknown }>("select value from settings where key = $1", [engineKeySetting(agent.engine)]);
      if (typeof chave?.value !== "string") {
        if (analysis) await notAnalyzed(q, callId, "no_key", { engine: agent.engine }, now);
        return null;
      }
      const target = destino.target;

      // O mesmo teto da voz: zero é "sem teto". Chegou nele, não gasta mais nada nesta ligação.
      // ponytail: confere o que já foi gasto, não o que a leitura vai custar; ela pode passar do
      // teto pelo próprio valor (centavos). Estimar antes pede um limite de tokens de saída.
      if (agent.cost_ceiling_cents > 0 && call.cost_cents >= agent.cost_ceiling_cents) {
        const ceiling = { engine: agent.engine, costCents: call.cost_cents, ceilingCents: agent.cost_ceiling_cents };
        if (outcome) await recordEvent(q, callId, "outcome_not_classified", { reason: "cost_ceiling", ...ceiling }, now);
        if (analysis) await notAnalyzed(q, callId, "cost_ceiling", ceiling, now);
        return null;
      }

      return {
        engineId: agent.engine,
        // Decifrar fora daqui mantém o texto cifrado o tempo todo no banco; o claro vive só na memória.
        stored: chave.value,
        target,
        outcome,
        analysis,
        turns,
        // O pedido completo leva a conversa inteira, e o motor corta acima do limite dele. O só de
        // desfecho leva o fim, como sempre.
        transcript: analysis ? falas.join("\n") : falas.join("\n").slice(-TRANSCRIPT_LIMIT),
        tools: toolNames,
      };
    });
    if (!pendente) return;

    const engine = engines.get(pendente.engineId);
    if (!engine?.classifyOutcome) return;

    // Endpoint configurado vai pela guarda de rede; o endereço oficial do motor, como antes.
    const guarded = pendente.target.baseUrl !== undefined ? guardedFetch(deps, pendente.analysis ? ANALYSIS_TIMEOUT_MS : OUTCOME_TIMEOUT_MS) : undefined;
    const result: ClassifyResult = await engine.classifyOutcome(
      decryptSecret(pendente.stored, deps.secretKey),
      { transcript: pendente.transcript, tools: pendente.tools, ...(pendente.analysis ? { analyze: true } : {}) },
      { fetch: guarded?.fetch ?? deps.fetch, ...pendente.target },
    );

    const now = deps.clock.now();
    await withOrg(deps.db, task.organizationId, async (q) => {
      const { usage, costMicrocents } = result;
      // O centavo desta leitura é o arredondamento do micro-centavo, a mesma conta que a linha do
      // extrato leva: 0,034 centavo fica 0, e 8,1 ficam 8. O exato vive no extrato, não aqui.
      const costCents = Math.round(costMicrocents / MICROCENTS_PER_CENT);
      const inputTokens = (usage.inputTokens ?? 0) + (usage.textInputTokens ?? 0) + (usage.cachedInputTokens ?? 0);
      const outputTokens = (usage.outputTokens ?? 0) + (usage.textOutputTokens ?? 0);
      // O que o provedor cobrou entra no extrato e no custo da chamada, como o consumo da voz. Uma vez:
      // o desfecho e a análise vieram na mesma resposta. O extrato guarda o micro-centavo, que é a
      // unidade em que uma leitura de 0,03 centavo existe; o `cost_cents` da linha é essa medida
      // arredondada, e o da chamada é o extrato somado e arredondado **uma vez só** — cobrar um
      // centavo por leitura daria trinta vezes o valor de tabela.
      if (inputTokens > 0 || outputTokens > 0 || costMicrocents > 0) {
        await q.exec(
          "insert into usage_ledger (organization_id, call_id, engine, input_tokens, output_tokens, cost_cents, cost_microcents, at, component) values ($1, $2, $3, $4, $5, $6, $7, $8, 'post_call')",
          [q.organizationId, callId, pendente.engineId, inputTokens, outputTokens, Math.round(costCents), costMicrocents, now],
        );
        await q.exec(
          "update calls set cost_cents = round((select coalesce(sum(cost_microcents), 0) from usage_ledger where call_id = $1)::numeric / 1000000) where id = $1",
          [callId],
        );
      }

      // Sem a chave e sem o corpo do provedor: o motivo no vocabulário fechado e o status bastam.
      // Dois eventos quando as duas funções estão ligadas: cada um diz o que não aconteceu.
      const failed = async (reason: ClassifyFailure | ClassifyDestinationRefusal, status: number | null): Promise<void> => {
        // `endpoint` diz à tela que a chave do pedido era a do endpoint configurado, não a do motor.
        const details = { engine: pendente.engineId, model: result.model, status, costCents, ...(pendente.target.baseUrl !== undefined && { endpoint: true }) };
        if (pendente.outcome) await recordEvent(q, callId, "outcome_not_classified", { reason, ...details }, now);
        if (pendente.analysis) await notAnalyzed(q, callId, reason, details, now);
      };
      if (!result.ok) return failed(guarded?.refused() ? "endpoint_refused" : result.failure, result.status);

      // A análise passa pela checagem contra as falas e pelo schema de gravação antes de qualquer
      // escrita: fora da forma, ela quebraria o expurgo da organização inteira. Como veio na mesma
      // resposta do desfecho, nada é gravado.
      let analysis = null;
      if (pendente.analysis) {
        if (!result.analysis) return failed("unexpected_response", 200);
        const checked = callAnalysisSchema.safeParse(verifyAgainstTranscript({ rubricVersion: RUBRIC_VERSION, model: result.model, ...result.analysis }, pendente.turns));
        if (!checked.success) return failed("unexpected_response", 200);
        analysis = checked.data;
      }

      const decidido = settleOutcome(result.guess);
      // Se o titular pediu o apagamento enquanto o provedor respondia, o desfecho (que não é fala)
      // fica e a citação não. O `update` trava a linha e relê `erased_at` depois de o apagamento confirmar.
      const classified = await q.exec(
        "update calls set outcome = $2, outcome_confidence = $3, outcome_evidence = case when erased_at is null then $4 end, outcome_classified_at = $5 where id = $1 and outcome is null",
        [callId, decidido.outcome, decidido.confidence, decidido.evidence, now],
      );
      // O destino recebe o desfecho e a confiança; a citação da fala fica de fora, é dado de quem ligou.
      if (classified === 1) await queueWebhookEventOrReport(q, "call.outcome", { callId, outcome: decidido.outcome, confidence: decidido.confidence }, now, callId);
      if (!analysis) return;

      // A nota sai só da régua, nunca de um número do modelo. Numa chamada apagada a pedido do
      // titular, a nota (soma dos status, que não é fala) fica e o texto não: a forma expurgada não
      // teria de onde sair depois. Mesmo `update`, mesma releitura de `erased_at` do desfecho.
      const score = scoreOf(analysis.criteria);
      const written = await q.exec(
        "update calls set analysis = case when erased_at is null then $2::jsonb end, analysis_score = $3, analyzed_at = $4 where id = $1 and analysis is null and analyzed_at is null",
        [callId, JSON.stringify(analysis), score, now],
      );
      if (written === 0) return;
      await recordEvent(q, callId, "call_analyzed", { score, rubricVersion: analysis.rubricVersion, model: result.model, costCents, droppedObjections: analysis.droppedObjections }, now);
    });
  },
};

export default routine;
