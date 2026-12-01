import { describe, expect, it } from "vitest";
import en from "../../../i18n/en/agents";
import es from "../../../i18n/es/agents";
import pt from "../../../i18n/pt-BR/agents";
import {
  EMPTY_ANSWERS,
  EMPTY_NORTH,
  QUESTION_KEYS,
  TONES,
  allQuestionsAnswered,
  buildFallbackSuggestion,
  buildPromptTemplate,
  canAdvanceQuestion,
  type WizardAnswers,
  type WizardNorth,
} from "./instruction-builder";

const north: WizardNorth = {
  sector: "health",
  purpose: "schedule",
  direction: "inbound",
  tone: "warm",
};

const answers: WizardAnswers = {
  company: " Clínica Aurora, odontologia no Centro de Campinas ",
  callers: "1) Pacientes novos querendo avaliação.\n2) Pacientes remarcando.",
  autonomy: "Agendar, remarcar e cancelar consultas confirmando dia e hora.",
  facts: "Avaliação gratuita. Limpeza a partir de R$ 180.",
  handoff: "Transferir em reclamação, desconto ou dor forte.",
  never: "Nunca dar diagnóstico nem prometer desconto.",
};

describe("instruções com norte e 6 perguntas", () => {
  it.each([["pt-BR", pt], ["en", en], ["es", es]] as const)(
    "monta as oito seções em %s com saída fixa",
    (locale, dictionary) => {
      const result = buildPromptTemplate(north, answers, dictionary.wizard);
      expect(result).toMatchSnapshot(locale);
      for (const heading of Object.values(dictionary.wizard.sections)) {
        expect(result).toContain(heading);
      }
      expect(result).not.toMatch(/\{answer\}|\{sector\}|\{purpose\}|\{direction\}|\{tone\}|undefined/);
    },
  );

  it("exige resposta não vazia em cada uma das 6 perguntas", () => {
    for (let index = 0; index < QUESTION_KEYS.length; index++) {
      expect(canAdvanceQuestion(EMPTY_ANSWERS, index)).toBe(false);
      expect(canAdvanceQuestion(answers, index)).toBe(true);
    }
    expect(canAdvanceQuestion(answers, -1)).toBe(false);
    expect(canAdvanceQuestion(answers, 6)).toBe(false);
    expect(allQuestionsAnswered(EMPTY_ANSWERS)).toBe(false);
    expect(allQuestionsAnswered(answers)).toBe(true);
    for (const [index, key] of QUESTION_KEYS.entries()) {
      expect(canAdvanceQuestion({ ...answers, [key]: "   " }, index)).toBe(false);
    }
  });

  it("suporta refinamentos shorter e formal no template de reserva nos 3 idiomas", () => {
    for (const dictionary of [pt, en, es]) {
      const formal = buildPromptTemplate(north, answers, dictionary.wizard, "formal");
      expect(formal).toContain(dictionary.wizard.templates.styleFormal);
      const shorter = buildPromptTemplate(north, answers, dictionary.wizard, "shorter");
      expect(shorter.length).toBeLessThanOrEqual(buildPromptTemplate(north, answers, dictionary.wizard, "default").length);
      for (const tone of TONES) {
        const result = buildPromptTemplate({ ...EMPTY_NORTH, tone }, answers, dictionary.wizard);
        expect(result).toContain(dictionary.wizard.tones[tone]);
      }
    }
  });

  it("preserva o texto informado sem interpretar marcadores como modelo", () => {
    const result = buildPromptTemplate(north, { ...answers, company: "{answer} & <Aurora>" }, pt.wizard);
    expect(result).toContain("{answer} & <Aurora>");
  });

  it.each([["pt-BR", pt], ["en", en], ["es", es]] as const)(
    "não duplica pontuação final na empresa em %s",
    (_locale, dictionary) => {
      const baseline = buildPromptTemplate(north, answers, dictionary.wizard);
      for (const punctuation of [".", "!", "?", ";", ":", "…", "...", "?!"]) {
        expect(
          buildPromptTemplate(north, { ...answers, company: `${answers.company.trim()}${punctuation}  ` }, dictionary.wizard),
        ).toBe(baseline);
      }
    },
  );

  it("alterna sugestões de reserva quando avoid contém a sugestão anterior", () => {
    for (let index = 0; index < QUESTION_KEYS.length; index++) {
      const first = buildFallbackSuggestion(index, [], pt.wizard);
      const second = buildFallbackSuggestion(index, [first], pt.wizard);
      expect(first.length).toBeGreaterThan(20);
      expect(second.length).toBeGreaterThan(20);
      expect(second).not.toBe(first);
    }
  });
});
