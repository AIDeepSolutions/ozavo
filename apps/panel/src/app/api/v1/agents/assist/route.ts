import { recordOrgEvent } from "@ozavo/core";
import { z } from "zod";
import {
  DIRECTIONS,
  PURPOSES,
  REFINEMENTS,
  SECTORS,
  TONES,
  buildFallbackSuggestion,
  buildPromptTemplate,
} from "../../../../(app)/agents/instruction-builder";
import { handle, notFound } from "../../../../../server/context";
import {
  agentsDictFor,
  buildComposeMessages,
  buildSuggestMessages,
  callAssistProvider,
  resolveAssistProvider,
  type ResolvedAssistProvider,
} from "../../../../../server/agent-assist";

const northSchema = z.object({
  sector: z.enum(SECTORS),
  purpose: z.enum(PURPOSES),
  direction: z.enum(DIRECTIONS),
  tone: z.enum(TONES),
});

const partialAnswersSchema = z.object({
  company: z.string().max(2000).optional(),
  callers: z.string().max(2000).optional(),
  autonomy: z.string().max(2000).optional(),
  facts: z.string().max(2000).optional(),
  handoff: z.string().max(2000).optional(),
  never: z.string().max(2000).optional(),
});

const fullAnswersSchema = z.object({
  company: z.string().trim().min(1).max(2000),
  callers: z.string().trim().min(1).max(2000),
  autonomy: z.string().trim().min(1).max(2000),
  facts: z.string().trim().min(1).max(2000),
  handoff: z.string().trim().min(1).max(2000),
  never: z.string().trim().min(1).max(2000),
});

const localeSchema = z.enum(["pt-BR", "en", "es"]).default("pt-BR");

const suggestBody = z.object({
  mode: z.literal("suggest"),
  locale: localeSchema,
  north: northSchema,
  questionIndex: z.number().int().min(0).max(5),
  answers: partialAnswersSchema.default({}),
  avoid: z.array(z.string().max(2000)).max(5).default([]),
  agentId: z.uuid().optional(),
});

const composeBody = z.object({
  mode: z.literal("compose"),
  locale: localeSchema,
  north: northSchema,
  answers: fullAnswersSchema,
  refinement: z.enum(REFINEMENTS).default("default"),
  currentPrompt: z.string().max(12000).optional(),
  agentId: z.uuid().optional(),
});

const assistBody = z.discriminatedUnion("mode", [suggestBody, composeBody]);

interface AssistPlan {
  provider: ResolvedAssistProvider | null;
}

/**
 * Assistente de criação de agente com IA (sugestão por pergunta e montagem/refino do prompt final).
 * Só dono e administrador (`configure: true`), mesma permissão de `POST /api/v1/agents`.
 * Lê a chave da empresa dentro de `withOrg`, chama o provedor fora da transação e registra o consumo
 * em `organization_events` (`agent_prompt_assisted`). Sem chave ou em falha do provedor, cai no
 * modelo por template para nunca travar a criação.
 */
export const POST = handle<typeof assistBody, AssistPlan>(
  {
    body: assistBody,
    configure: true,
    after: async (plan, { body, org, deps, session }) => {
      const dict = agentsDictFor(body.locale);
      const fallbackText =
        body.mode === "suggest"
          ? buildFallbackSuggestion(body.questionIndex, body.avoid, dict)
          : buildPromptTemplate(body.north, body.answers, dict, body.refinement);

      if (plan.provider === null) {
        return { text: fallbackText, source: "template" as const, fallbackReason: "no_key" as const };
      }

      const messages =
        body.mode === "suggest"
          ? buildSuggestMessages({
              locale: body.locale,
              north: body.north,
              questionIndex: body.questionIndex,
              answers: body.answers,
              avoid: body.avoid,
            })
          : buildComposeMessages({
              locale: body.locale,
              north: body.north,
              answers: body.answers,
              refinement: body.refinement,
              currentPrompt: body.currentPrompt,
            });

      const result = await callAssistProvider(plan.provider, {
        system: messages.system,
        user: messages.user,
        maxTokens: body.mode === "suggest" ? 450 : 1600,
        temperature: body.mode === "suggest" ? (body.avoid.length > 0 ? 0.9 : 0.7) : body.refinement === "redo" ? 0.85 : 0.5,
        fetch: deps.fetch,
        ...(body.mode === "compose" ? { composeLocale: body.locale } : {}),
      });

      await org((q) =>
        recordOrgEvent(
          q,
          "agent_prompt_assisted",
          {
            mode: body.mode,
            ...(body.mode === "suggest" ? { questionIndex: body.questionIndex } : { refinement: body.refinement }),
            provider: result.provider,
            model: result.model,
            inputTokens: result.usage.inputTokens,
            outputTokens: result.usage.outputTokens,
            costMicrocents: result.usage.costMicrocents,
            fallback: !result.ok,
            ...(result.ok ? {} : { failure: result.failure, status: result.status }),
          },
          deps.clock.now(),
          session.userId,
        ),
      );

      if (!result.ok) {
        return {
          text: fallbackText,
          source: "template" as const,
          fallbackReason: "provider_failed" as const,
          provider: result.provider,
          model: result.model,
          usage: result.usage,
        };
      }

      return {
        text: result.text,
        source: "ai" as const,
        provider: result.provider,
        model: result.model,
        usage: result.usage,
      };
    },
  },
  async ({ q, body, deps }) => {
    if (body.agentId !== undefined) {
      const owned = await q.one<{ id: string }>("select id from agents where id = $1", [body.agentId]);
      if (!owned) throw notFound();
    }
    const provider = await resolveAssistProvider(q, deps.secretKey);
    return { provider };
  },
);
