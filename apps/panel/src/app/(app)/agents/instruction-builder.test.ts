import { describe, expect, it } from "vitest";
import pt from "../../../i18n/pt-BR/agents";
import en from "../../../i18n/en/agents";
import es from "../../../i18n/es/agents";
import { buildInstructions, canAdvance, EMPTY_ANSWERS, TONES, type InstructionAnswers } from "./instruction-builder";

const answers: InstructionAnswers = {
  company: " Aurora, odontologia ", purposes: ["other", "questions", "schedule"], other: "Confirmar retornos",
  autonomy: "Informar horários", handoff: "Urgências", never: "Prometer descontos", tone: "friendly",
};

describe("instruções por perguntas", () => {
  it.each([["pt-BR", pt], ["en", en], ["es", es]] as const)("monta as seis respostas em %s com saída fixa", (locale, dictionary) => {
    const result = buildInstructions(answers, dictionary.wizard);
    expect(result).toMatchSnapshot(locale);
    expect(result).toBe(buildInstructions({ ...answers, purposes: ["schedule", "questions", "other"] }, dictionary.wizard));
    expect(result).not.toMatch(/\{answer\}|undefined/);
  });

  it("exige cada resposta antes de seguir, inclusive Outro", () => {
    for (let step = 0; step < 5; step++) expect(canAdvance(EMPTY_ANSWERS, step)).toBe(false);
    for (let step = 0; step < 6; step++) expect(canAdvance(answers, step)).toBe(true);
    expect(canAdvance({ ...answers, other: "  " }, 1)).toBe(false);
    expect(canAdvance({ ...answers, purposes: ["schedule"], other: "" }, 1)).toBe(true);
    for (const [key, step] of [["company", 0], ["autonomy", 2], ["handoff", 3], ["never", 4]] as const) {
      expect(canAdvance({ ...answers, [key]: "  " }, step)).toBe(false);
    }
  });

  it("inclui todos os objetivos e os três tons sem aproveitar Outro desmarcado", () => {
    for (const dictionary of [pt, en, es]) {
      for (const tone of TONES) {
        const result = buildInstructions({ ...answers, tone, purposes: ["collect", "qualify", "questions", "schedule"] }, dictionary.wizard);
        for (const label of Object.values(dictionary.wizard.purposeOptions)) expect(result).toContain(label);
        expect(result).toContain(dictionary.wizard.toneTemplates[tone]);
        expect(result).not.toContain(answers.other);
      }
    }
  });

  it("preserva o texto informado sem interpretar marcadores como modelo", () => {
    expect(buildInstructions({ ...answers, company: "{answer} & <Aurora>" }, pt.wizard)).toContain("{answer} & <Aurora>");
  });

  it.each([["pt-BR", pt], ["en", en], ["es", es]] as const)("não duplica pontuação final nas respostas em %s", (_locale, dictionary) => {
    const baseline = buildInstructions(answers, dictionary.wizard);
    for (const punctuation of [".", "!", "?", ";", ":", "…", "...", "?!"]) {
      for (const key of ["company", "other", "autonomy", "handoff", "never"] as const) {
        expect(buildInstructions({ ...answers, [key]: `${answers[key].trim()}${punctuation}  ` }, dictionary.wizard)).toBe(baseline);
      }
    }
  });
});
