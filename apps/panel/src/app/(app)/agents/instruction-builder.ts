import type { AgentsDictionary } from "../../../i18n/pt-BR/agents";
import { fill } from "../../../i18n/locales";

export const PURPOSES = ["schedule", "questions", "qualify", "collect", "other"] as const;
export const TONES = ["formal", "friendly", "casual"] as const;
export type Purpose = (typeof PURPOSES)[number];
export type Tone = (typeof TONES)[number];
export interface InstructionAnswers {
  company: string;
  purposes: Purpose[];
  other: string;
  autonomy: string;
  handoff: string;
  never: string;
  tone: Tone;
}
export const EMPTY_ANSWERS: InstructionAnswers = {
  company: "", purposes: [], other: "", autonomy: "", handoff: "", never: "", tone: "friendly",
};

export function canAdvance(answers: InstructionAnswers, step: number): boolean {
  switch (step) {
    case 0: return answers.company.trim().length > 0;
    case 1: return answers.purposes.length > 0 && (!answers.purposes.includes("other") || answers.other.trim().length > 0);
    case 2: return answers.autonomy.trim().length > 0;
    case 3: return answers.handoff.trim().length > 0;
    case 4: return answers.never.trim().length > 0;
    case 5: return TONES.includes(answers.tone);
    default: return false;
  }
}

/** O modelo fornece a pontuação que encerra cada resposta. */
function normalizeAnswer(answer: string): string {
  return answer.trim().replace(/[.!?;:…]+$/u, "").trimEnd();
}

/** Só texto e dicionário: a ordem das escolhas nunca depende da ordem dos cliques. */
export function buildInstructions(answers: InstructionAnswers, t: AgentsDictionary["wizard"]): string {
  const purposes = PURPOSES.filter((purpose) => answers.purposes.includes(purpose))
    .map((purpose) => purpose === "other" ? normalizeAnswer(answers.other) : t.purposeOptions[purpose]);
  return [
    fill(t.companyTemplate, { answer: normalizeAnswer(answers.company) }),
    fill(t.purposesTemplate, { answer: purposes.join("; ") }),
    t.flowTemplate,
    fill(t.autonomyTemplate, { answer: normalizeAnswer(answers.autonomy) }),
    fill(t.handoffTemplate, { answer: normalizeAnswer(answers.handoff) }),
    fill(t.neverTemplate, { answer: normalizeAnswer(answers.never) }),
    t.toneTemplates[answers.tone],
  ].join("\n\n");
}
