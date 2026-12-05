import { TEAM_ROLES, checkVocabulary, callerDisplayNameSchema, toE164, type OrgQuery } from "@ozavo/core";
import { z } from "zod";
import { DEFAULT_LLM_PROFILE, LLM_PROFILE_IDS } from "@ozavo/voice-engine/llm-profile";
import { ApiError } from "./context";
import { listEngines } from "./pieces";
import { isTrunkHost } from "./trunk-host";

/** Telefone digitado livremente; sai em E.164 ou reprova a validação. */
export const phone = z.string().transform((value, ctx) => {
  const e164 = toE164(value);
  if (e164 === null) {
    ctx.addIssue({ code: "custom", message: `"${value}" is not a valid phone number` });
    return z.NEVER;
  }
  return e164;
});
/** Nomes e termos que o agente deve esperar ouvir; a regra é a de `checkVocabulary`, a mesma da tela. */
const vocabulary = z.array(z.string()).transform((terms, ctx) => {
  const checked = checkVocabulary(terms);
  if (!checked.ok) {
    ctx.addIssue({ code: "custom", message: checked.reason });
    return z.NEVER;
  }
  return checked.terms;
});
/** Vazio ou nulo apaga o telefone. */
export const optionalPhone = z.union([z.null(), z.literal("").transform(() => null), phone]);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((value) => (value === "" ? null : value));

export const AGENT_COLUMNS = `id, name, role_label as "roleLabel", instructions, greeting, engine, voice_id as "voiceId", language, tools,
  enabled, max_call_seconds as "maxCallSeconds", cost_ceiling_cents as "costCeilingCents", transfer_to_e164 as "transferTo",
  follow_up_owner_user_id as "followUpOwnerUserId", vocabulary, listening_environment as "listeningEnvironment", llm_profile as "llmProfile", latency_bridge as "latencyBridge", latency_speculation as "latencySpeculation", created_at as "createdAt", updated_at as "updatedAt"`;

const agentFields = z.object({
  name: z.string().trim().min(1).max(80),
  roleLabel: optionalText(80),
  instructions: z.string().max(20000),
  greeting: optionalText(1000),
  engine: z.string().refine(async (id) => (await listEngines()).some((engine) => engine.id === id), "unknown voice engine"),
  voiceId: optionalText(80),
  language: z.string().min(2).max(20),
  tools: z.array(z.string().min(1)).max(50),
  enabled: z.boolean(),
  maxCallSeconds: z.number().int().min(30).max(7200),
  costCeilingCents: z.number().int().min(0).max(100000),
  transferTo: optionalPhone,
  // A pessoa que recebe as pendências que o agente abre; nula é a equipe. A rota confere que ela
  // está ativa (`requireActiveOwner`); a de outra organização nem é vista.
  followUpOwnerUserId: z.uuid().nullable(),
  vocabulary,
  // Ambiente de quem liga: `noisy` ajusta a detecção de fala do provedor para ruído de fundo.
  listeningEnvironment: z.enum(["normal", "noisy"]),
  // Perfil do modelo de texto do agente (motor em pipeline): a = padrão, b = telefonia, c = Flash (packages/voice-engine/src/pipeline/llm-profile.ts).
  llmProfile: z.enum(LLM_PROFILE_IDS),
  // Ajustes de latência do motor em pipeline (ADR 0023): nascem ligados.
  latencyBridge: z.boolean(),
  latencySpeculation: z.boolean(),
});
export type AgentValues = z.output<typeof agentFields>;
export const agentPatch = agentFields.partial();
export const agentCreate = agentPatch.required({ name: true, engine: true });

export const AGENT_DEFAULTS: Omit<AgentValues, "name" | "engine"> = {
  roleLabel: null,
  instructions: "",
  greeting: null,
  voiceId: null,
  language: "pt-BR",
  tools: [],
  enabled: true,
  maxCallSeconds: 600,
  costCeilingCents: 500,
  transferTo: null,
  followUpOwnerUserId: null,
  vocabulary: [],
  listeningEnvironment: "normal",
  llmProfile: DEFAULT_LLM_PROFILE,
  latencyBridge: true,
  latencySpeculation: true,
};

export const TRUNK_COLUMNS = `id, name, host, username, auth_mode as "authMode", caller_id_e164 as "callerId", caller_display_name as "callerDisplayName", sip_tls as "sipTls", enabled,
  match_extra as "matchExtra", outbound_host as "outboundHost", status,
  telephony_brl_per_minute::float8 as "telephonyBrlPerMinute", telephony_rounding as "telephonyRounding", monthly_fee_brl::float8 as "monthlyFeeBrl",
  last_check_at as "lastCheckAt", last_error as "lastError", json_build_object('configured', secret_enc is not null) as secret`;

// Host, usuário e senha acabam dentro da configuração gerada do Asterisk: nada de quebra de linha
// nem de caractere que abra seção ou comentário ali.
const trunkHost = z.string().trim().refine(isTrunkHost, "must be a host name or IP (optionally with :port), an IPv6 address or a CIDR block");
const trunkFields = z.object({
  name: z.string().trim().min(1).max(80),
  host: trunkHost,
  username: z.union([z.null(), z.literal("").transform(() => null), z.string().regex(/^[^\s;[\]]{1,80}$/, "cannot contain spaces, ';' or brackets")]),
  password: z.string().regex(/^[^\r\n]{1,200}$/, "cannot be empty or contain line breaks"),
  authMode: z.enum(["register", "ip"]),
  sipTls: z.boolean().optional(),
  // A chave de acionamento: a linha só vai para o Asterisk ligada. Ausente na criação = desligada.
  enabled: z.boolean().optional(),
  callerDisplayName: callerDisplayNameSchema.nullable().optional(),
  callerId: optionalPhone,
  // O mesmo provedor entrega a ligação por vários blocos (um por região): todos entram no
  // `identify`, e a linha antiga, sem lista, continua com o `host` sozinho.
  matchExtra: z.array(trunkHost).max(16, "at most 16 extra addresses").optional(),
  // Nome ou IP do destino das ligações de saída; vazio vale o `host`.
  outboundHost: z.union([z.null(), z.literal("").transform(() => null), trunkHost]).optional(),
  // Custo da operadora, informado pela tela: tarifa por minuto, regra de arredondamento e mensalidade, em reais. Nulo é "não informada".
  telephonyBrlPerMinute: z.number().min(0).max(100).nullable().optional(),
  telephonyRounding: z.enum(["minute", "second", "30_6", "6_6"]).optional(),
  monthlyFeeBrl: z.number().min(0).max(1_000_000).nullable().optional(),
});
export const trunkPatch = trunkFields.partial();
export const trunkCreate = trunkPatch.required({ name: true, host: true, authMode: true });

export const CALL_COLUMNS = `c.id, c.agent_id as "agentId", a.name as "agentName", c.direction, c.channel, c.from_e164 as "from", c.to_e164 as "to",
  c.status, c.end_reason as "endReason", c.engine, c.started_at as "startedAt", c.answered_at as "answeredAt", c.ended_at as "endedAt",
  c.cost_cents as "costCents", c.summary,
  c.outcome, c.outcome_confidence as "outcomeConfidence", c.outcome_evidence as "outcomeEvidence",
  c.analysis_score as "analysisScore", c.voicemail`;
export const CALL_STATUSES = ["ringing", "in_progress", "transferred", "completed", "failed", "refused"] as const;

/** O dono das pendências de um agente é uma pessoa ativa da organização; outra coisa é recusada com motivo. */
export async function requireActiveOwner(q: OrgQuery, userId: string | null | undefined): Promise<void> {
  if (userId === null || userId === undefined) return;
  if (!(await q.one("select 1 from users where id = $1 and disabled_at is null and role not in ('finance', 'auditor', 'commercial') for share", [userId]))) {
    throw new ApiError(400, "owner_unavailable", "The follow-up owner must be an active person of this team.");
  }
}

export async function requireAgent(q: OrgQuery, agentId: string): Promise<void> {
  if (!(await q.one("select 1 from agents where id = $1", [agentId]))) throw new ApiError(404, "not_found", "Agent not found.");
}

/** Mesma regra do comando que cria o primeiro dono (`create-owner`): no mínimo 10 caracteres. */
export const newPassword = z.string().min(10).max(1000);
export const roleName = z.enum(TEAM_ROLES);
