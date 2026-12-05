// Só tipos: o compilador os apaga, e nada do servidor chega ao navegador.
import type { StoredCallAnalysis } from "@ozavo/core";
import type { EngineVoice, ProcessingLocation } from "@ozavo/voice-engine";
import type { KeyCheckView } from "../server/engine-key";
import type { HealthLine, HealthStatus } from "../server/health";
export type Role = "owner" | "admin" | "operator" | "manager" | "attendant" | "finance" | "auditor" | "commercial";
export interface Me {
  name: string;
  email: string;
  role: Role;
  phone?: string | null;
  whatsapp?: string | null;
  /** A organização desta pessoa administra a instalação e ela tem papel de plataforma: a área de empresas aparece na lateral. */
  platform?: boolean;
  /** Permissão específica, calculada no servidor, sem abrir a área de plataforma. */
  salesSimulator?: boolean;
  /** Perfil financeiro habilitado na organização (`profile.finance_enabled`), calculado no servidor. Só vem para o financeiro. */
  financeEnabled?: boolean;
  /** Sessão de suporte da plataforma (t954): o aviso fixo mostra a empresa e quando acaba. */
  support?: { organizationName: string; expiresAt: string };
}

export interface Agent {
  id: string;
  name: string;
  roleLabel: string | null;
  instructions: string;
  greeting: string | null;
  engine: string;
  voiceId: string | null;
  language: string;
  tools: string[];
  enabled: boolean;
  maxCallSeconds: number;
  costCeilingCents: number;
  transferTo: string | null;
  followUpOwnerUserId: string | null;
  /** Onde quem liga costuma estar. Agente gravado antes do campo existir pode chegar sem ele: vale `normal`. */
  listeningEnvironment?: ListeningEnvironment;
  /** Perfil do modelo de texto (motor em pipeline). Agente gravado antes do campo existir pode chegar sem ele: vale `a`. */
  llmProfile?: LlmProfile;
  /** Ajustes de latência do motor em pipeline. Agente gravado antes dos campos existirem pode chegar sem eles: valem ligados. */
  latencyBridge?: boolean;
  latencySpeculation?: boolean;
}

export type ListeningEnvironment = "normal" | "noisy";
export type LlmProfile = "a" | "b" | "c" | "d" | "e";

export type CallStatus = "ringing" | "in_progress" | "transferred" | "completed" | "failed" | "refused";
export interface Call {
  id: string;
  agentId: string | null;
  agentName: string | null;
  direction: "inbound" | "outbound";
  /** Por onde chegou: linha telefônica, navegador, WhatsApp ou a simulada do botão da tela de Chamadas. */
  channel: "phone" | "web" | "whatsapp" | "simulated";
  from: string | null;
  to: string | null;
  status: CallStatus;
  endReason: string | null;
  engine: string | null;
  startedAt: string;
  answeredAt: string | null;
  endedAt: string | null;
  costCents: number;
  /** O extrato por componente, em micro-centavos de dólar; `component: null` é a parte anterior à separação. */
  costBreakdown?: Array<{ component: "stt" | "llm" | "tts" | "realtime" | "post_call" | null; usdMicrocents: number; characters: number }>;
  /** Telefonia da chamada, em centavos de real; `null` = custo variável ainda não calculado. */
  telephonyCostCents?: number | null;
  telephonyMonthlyShareCents?: number | null;
  telephonyMonthlyShareProvisional?: boolean;
  telephonyBilledSeconds?: number | null;
  telephonyBrlPerMinute?: number | null;
  telephonyRounding?: string | null;
  usdBrlRate?: number | null;
  summary: string | null;
  /** O desfecho comercial, quando alguém leu a conversa. `null` = não classificado. */
  outcome: string | null;
  /** Veio do banco como `numeric`: é string, não número. */
  outcomeConfidence: string | null;
  /** A fala que sustenta o desfecho. */
  outcomeEvidence: string | null;
  /** A nota de 0 a 10, soma da régua (`scoreOf`). `null` = sem análise. */
  analysisScore: number | null;
  /** Atendida pela caixa postal (decisão 0018): não há pessoa do time na linha. */
  voicemail: boolean;
  costCeilingCents?: number | null;
}

/** O detalhe de uma chamada: a análise inteira, que a lista não traz. */
export interface CallDetail extends Call {
  /** Lida com `storedCallAnalysisSchema`; `null` também quando não pôde ser lida. */
  analysis: StoredCallAnalysis | null;
  /** Havia análise gravada, mas fora da forma: a tela diz isso em vez de mostrar a seção. */
  analysisUnreadable: boolean;
  /** O resumo saiu com o prazo de guarda (`calls.summary` virou marcador). */
  summaryPurged: boolean;
  /** O conteúdo saiu por privacidade (pedido ou prazo) (`calls.erased_at`). */
  erased: boolean;
}

/** O bloco "Este número" da tela da chamada (`GET /calls/:id/caller-history`). `phone: null`: a chamada não tem número, e o bloco não aparece. */
export interface CallerHistory {
  phone: string | null;
  callCount: number;
  simulatedCallCount: number;
  calls: Array<{
    id: string;
    startedAt: string;
    agentName: string | null;
    direction: "inbound" | "outbound";
    status: CallStatus;
    outcome: string | null;
    summary: string | null;
    summaryPurged: boolean;
    erased: boolean;
    simulated: boolean;
  }>;
  openFollowUpCount: number;
  simulatedOpenFollowUpCount: number;
  openFollowUps: Array<{ id: string; callId: string | null; title: string; dueAt: string; ownerName: string | null; simulated: boolean }>;
  noteCount: number;
  simulatedNoteCount: number;
  notes: Array<{ id: string; callId: string; text: string; createdAt: string; simulated: boolean }>;
}

export interface CallEvent {
  id: string;
  at: string;
  kind: string;
  payload: Record<string, unknown>;
}

export interface Approval {
  id: string;
  callId: string;
  question: string;
  context: Record<string, unknown>;
  status: "pending" | "approved" | "denied" | "expired";
  defaultOnTimeout: "approved" | "denied";
  expiresAt: string;
  decidedAt: string | null;
  decidedByName: string | null;
  from: string | null;
  agentName: string | null;
}

export interface Trunk {
  id: string;
  name: string;
  host: string;
  username: string | null;
  authMode: "register" | "ip";
  callerId: string | null;
  callerDisplayName?: string | null;
  sipTls?: boolean;
  /** A chave de acionamento: desligada, a linha não vai para a telefonia. */
  enabled?: boolean;
  /** Endereços extras de onde as ligações chegam, além do `host` (modo por IP). */
  matchExtra: string[];
  /** Destino das ligações de saída, quando difere do `host`; `null` vale o `host`. */
  outboundHost: string | null;
  /** Custo da operadora, em reais; `null` = não informado. */
  telephonyBrlPerMinute?: number | null;
  telephonyRounding?: "minute" | "second" | "30_6" | "6_6";
  monthlyFeeBrl?: number | null;
  status: string;
  lastCheckAt: string | null;
  lastError: string | null;
  secret: { configured: boolean };
  applied?: boolean;
}

export interface PhoneNumber {
  monthlyFeeBrl?: number | null;
  id: string;
  e164: string;
  trunkId: string;
  agentId: string | null;
  agentName?: string | null;
}

export type KeyCheck = KeyCheckView;
export type KeyCheckResult = KeyCheckView["result"];

export interface Engine {
  id: string;
  label: string;
  /** Quem processa o áudio. */
  provider: string;
  processingLocation: ProcessingLocation;
  requiresKey: boolean;
  /** Uma parte por provedor (o pipeline); vazia quando a chave é um texto só. */
  keyParts: { id: string; label: string }[];
  /** O motor aceita endpoint e modelo próprios na classificação (provedor compatível com OpenAI). */
  classifyTarget: boolean;
  /** O endpoint da classificação gravado, ou `null` para o do motor. */
  baseUrl: string | null;
  /** O modelo da classificação gravado, ou `null` para o do motor. */
  classifyModel: string | null;
  /** O modelo gravado, sem endpoint, não está na tabela de preço: a classificação usa o do motor. */
  classifyModelUnmeasured: boolean;
  /** O endpoint da classificação tem a chave dele gravada (o valor nunca chega à tela). */
  classifyKeyConfigured: boolean;
  /** Vozes do provedor; vazia quando o motor não oferece escolha (o simulado). */
  voices: EngineVoice[];
  defaultVoice: string | null;
  keyConfigured: boolean;
  /** O último teste da chave em vigor; `null` se ela nunca foi testada. */
  keyCheck: KeyCheck | null;
  priceCheckedOn: string;
  priceSource: string;
}

export interface ToolInfo {
  name: string;
  description: string;
}

export type { HealthLine, HealthStatus };
export interface HealthReport {
  worst: HealthStatus;
  checks: HealthLine[];
}

export interface PanelNotification {
  id: string;
  callId: string | null;
  body: string;
  createdAt: string;
  readAt: string | null;
  followUpId: string | null;
  followUpTitle: string | null;
  followUpStatus: FollowUpStatus | null;
}

export type FollowUpStatus = "open" | "done" | "canceled";
export interface FollowUp {
  id: string;
  callId: string | null;
  caller: string | null;
  title: string;
  details: string;
  ownerUserId: string | null;
  ownerName: string | null;
  dueAt: string;
  /** Quando ela passa a ser vencida: um dia depois do prazo (regra do núcleo, calculada no servidor). */
  overdueAt: string;
  status: FollowUpStatus;
  closedAt: string | null;
  closedBy: string | null;
  closedByName: string | null;
  closingNote: string | null;
  createdAt: string;
  /** Quem está na tela pode trocar o dono e fechar (operador: as próprias e as da equipe). */
  canChange: boolean;
}
export interface FollowUpList {
  items: FollowUp[];
  retentionDays: number | null;
  /** Só na lista de uma ligação (`?callId=`): os nomes que os eventos de pendência citam. */
  people?: Person[];
}
export interface Person {
  id: string;
  name: string;
}

export interface OutboundPolicy {
  enabled: boolean;
  purpose: string | null;
  legalBasis: string | null;
  dailyCapPerLine: number;
  windowStart: string;
  windowEnd: string;
  maxAttemptsPerContact: number;
  timezone: string;
}

export interface Costs {
  from: string;
  to: string;
  totalCents: number;
  byComponent: Array<{ component: "stt" | "llm" | "tts" | "realtime" | "post_call" | null; costCents: number }>;
  telephony: { brlCents: number | null; rated: number; unrated: number };
  byDay: Array<{ day: string; costCents: number; billedSeconds: number }>;
  byAgent: Array<{ agentId: string | null; name: string | null; costCents: number; calls: number }>;
  byEngine: Array<{ engine: string; label: string; costCents: number; callSeconds: number; priceCheckedOn: string | null; priceSource: string | null }>;
}

export interface Setting<T> {
  key: string;
  value: T | null;
}

export type SchoolPlanId = "essencial" | "crescimento" | "performance";
export type PlanId = "starter" | "pro" | "growth" | "scale" | "custom" | SchoolPlanId;
export type OverageRule = "pause_outbound" | "bill_overage";

export interface PlanSubscription {
  plan: PlanId;
  monthlyPriceCents: number;
  includedMinutes: number;
  overageRule: OverageRule;
  overagePriceCentsPerMinute: number;
  maxConcurrentCalls: number;
  cycleStartedOn: string;
  includedTextCredits: number | null;
  includedSends: number | null;
  maxUsers: number | null;
}

interface SchoolPlanView {
  monthlyPriceCents: number | null;
  includedTextCredits: number;
  includedMinutes: number;
  includedSends: number;
  maxUsers: number;
}

export interface PlanState {
  subscription: PlanSubscription | null;
  /** Esta organização administra a instalação: só ela grava plano e limites. */
  platform: boolean;
  school: { catalog: Record<SchoolPlanId, SchoolPlanView>; recoveryAddon: { includedTextCredits: number; includedMinutes: number; includedSends: number } };
  seats: { used: number; max: number | null };
  consumedSeconds: number;
  messageUsage: { period: { start: string; end: string }; textCredits: number; sends: number; includedTextCredits: number | null; includedSends: number | null } | null;
  catalog: Record<Exclude<PlanId, "custom" | SchoolPlanId>, { monthlyPriceCents: number; includedMinutes: number; maxConcurrentCalls: number }>;
}

export interface OperationSettings {
  ttsConcurrencyLimit: number | null;
  reducedCallsPerHour: number;
  telephonyBrlPerMinute: number | null;
  usdBrlRate: number | null;
  shortCallSeconds: number;
  shortCallInclusive: boolean;
  shortCallCountsUnanswered: boolean;
}

export interface Finops {
  subscription: PlanSubscription | null;
  period: { start: string; end: string };
  consumedSeconds: number;
  includedSeconds: number | null;
  overageSeconds: number;
  answeredCalls: number;
  ttsCharacters: number;
  providerCostUsdCents: number;
  /** A parte do custo dos provedores que é embedding da base de conhecimento (indexação e busca de teste), em centavos de dólar. */
  knowledgeCostUsdCents: number;
  knowledgeTokens: { index: number; search: number };
  margin: {
    revenueCents: number;
    overageRevenueCents: number;
    providerCostCents: number | null;
    telephonyCostCents: number | null;
    variableCostCents: number | null;
    grossMarginCents: number | null;
    grossMarginPercent: number | null;
    costPerMinuteCents: number | null;
    withinTarget: boolean | null;
  };
  byComponent?: Array<{ component: "stt" | "llm" | "tts" | "realtime" | "post_call" | null; usdCents: number }>;
  telephony?: { recordedBrlCents: number | null; ratedCalls: number; unratedCalls: number; monthlyFeesBrlCents: number | null };
  costTargetCentsPerMinute: number;
  settings: OperationSettings;
  alerts: Array<{ threshold: number; at: string }>;
  cadenceBreakers: Array<{ lineE164: string; totalCalls: number; shortCalls: number; trippedAt: string }>;
  byDay: Array<{ day: string; seconds: number; calls: number; ttsCharacters: number; providerCostUsdCents: number }>;
}

export interface HandoffHistoryEntry { handoffId: string; kind: "human_handoff_requested" | "human_handoff_assumed" | "human_handoff_released"; at: string; actorName: string | null }
export interface Handoff {
  id: string;
  phone: string;
  status: "waiting" | "attending" | "closed";
  requestedBy: "agent" | "contact" | "staff";
  reason: string;
  summary: string;
  assignedUserId: string | null;
  assignedName: string | null;
  createdAt: string;
  assumedAt: string | null;
  closedAt: string | null;
  closingNote: string | null;
  history: HandoffHistoryEntry[];
}
export interface HandoffList { items: Handoff[]; canForceRelease: boolean; userId: string }
