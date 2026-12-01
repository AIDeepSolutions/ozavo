import type { AgentsDictionary } from "../../../i18n/pt-BR/agents";
import { fill } from "../../../i18n/locales";

export const SECTORS = ["health", "real_estate", "retail", "services", "office", "education", "other"] as const;
export const PURPOSES = ["schedule", "inform", "sales", "billing", "support"] as const;
export const DIRECTIONS = ["inbound", "outbound", "both"] as const;
export const TONES = ["warm", "professional", "energetic"] as const;
export const QUESTION_KEYS = ["company", "callers", "autonomy", "facts", "handoff", "never"] as const;
export const REFINEMENTS = ["default", "shorter", "formal", "redo"] as const;

export type Sector = (typeof SECTORS)[number];
export type Purpose = (typeof PURPOSES)[number];
export type Direction = (typeof DIRECTIONS)[number];
export type Tone = (typeof TONES)[number];
export type QuestionKey = (typeof QUESTION_KEYS)[number];
export type WizardRefinement = (typeof REFINEMENTS)[number];

export interface WizardNorth {
  sector: Sector;
  purpose: Purpose;
  direction: Direction;
  tone: Tone;
}

export interface WizardAnswers {
  company: string;
  callers: string;
  autonomy: string;
  facts: string;
  handoff: string;
  never: string;
}

export const EMPTY_NORTH: WizardNorth = {
  sector: "health",
  purpose: "schedule",
  direction: "inbound",
  tone: "warm",
};

export const EMPTY_ANSWERS: WizardAnswers = {
  company: "",
  callers: "",
  autonomy: "",
  facts: "",
  handoff: "",
  never: "",
};

export function questionKeyAt(index: number): QuestionKey {
  return QUESTION_KEYS[index] ?? "company";
}

export function canAdvanceQuestion(answers: WizardAnswers, questionIndex: number): boolean {
  const key = QUESTION_KEYS[questionIndex];
  if (!key) return false;
  return answers[key].trim().length > 0;
}

export function allQuestionsAnswered(answers: WizardAnswers): boolean {
  return QUESTION_KEYS.every((key) => answers[key].trim().length > 0);
}

/** O modelo fornece a pontuação final quando a resposta entra dentro de uma frase pronta. */
export function normalizeAnswer(answer: string): string {
  return answer.trim().replace(/[.!?;:…]+$/u, "").trimEnd();
}

function cleanBlock(answer: string): string {
  return answer.trim();
}

function shortenBlock(answer: string): string {
  return answer
    .trim()
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 3)
    .join("\n");
}

/**
 * Monta as 8 seções das instruções usando apenas dicionário e templates (fallback quando a IA
 * não está disponível ou sem chave). Nunca trava a criação do agente.
 */
export function buildPromptTemplate(
  north: WizardNorth,
  answers: WizardAnswers,
  t: AgentsDictionary["wizard"],
  refinement: WizardRefinement = "default",
): string {
  const sectorLabel = t.sectors[north.sector];
  const purposeLabel = t.purposes[north.purpose];
  const directionLabel = t.directions[north.direction].toLocaleLowerCase();
  const toneLabel = t.tones[north.tone];
  const format = refinement === "shorter" ? shortenBlock : cleanBlock;

  const whoBody = fill(t.templates.whoBody, {
    sector: sectorLabel,
    answer: normalizeAnswer(answers.company),
  });
  const goalBody = fill(refinement === "shorter" ? t.templates.goalBodyShort : t.templates.goalBody, {
    purpose: purposeLabel,
    direction: directionLabel,
  });
  const factsBody = [format(answers.facts), t.templates.factsFallback].filter(Boolean).join("\n");
  const styleBody =
    refinement === "formal"
      ? t.templates.styleFormal
      : fill(t.templates.styleBody, { tone: toneLabel });

  return [
    `${t.sections.who}\n${whoBody}`,
    `${t.sections.goal}\n${goalBody}`,
    `${t.sections.callers}\n${format(answers.callers)}`,
    `${t.sections.flow}\n${format(answers.autonomy)}`,
    `${t.sections.facts}\n${factsBody}`,
    `${t.sections.handoff}\n${format(answers.handoff)}`,
    `${t.sections.limits}\n${format(answers.never)}`,
    `${t.sections.style}\n${styleBody}`,
  ].join("\n\n");
}

/**
 * Sugestão de reserva do dicionário quando a IA não responde ou não há chave cadastrada.
 * Alterna entre as variações disponíveis evitando textos já mostrados em `avoid`.
 */
export function buildFallbackSuggestion(
  questionIndex: number,
  avoid: readonly string[],
  t: AgentsDictionary["wizard"],
): string {
  const key = questionKeyAt(questionIndex);
  const options = t.fallbackSuggestions[key];
  const normalizedAvoid = new Set(avoid.map((item) => item.trim()));
  const fresh = options.find((candidate) => !normalizedAvoid.has(candidate.trim()));
  if (fresh) return fresh;
  return options[avoid.length % options.length] ?? options[0] ?? "";
}
