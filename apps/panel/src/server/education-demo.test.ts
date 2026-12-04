import { describe, expect, it } from "vitest";
import pt from "../i18n/pt-BR/agents";
import en from "../i18n/en/agents";
import es from "../i18n/es/agents";
import { validateEducationDemoTarget } from "./education-demo";

const ORG = "11111111-1111-4111-8111-111111111111";
describe("modelo de secretaria de matrículas", () => {
  it.each([pt, en, es])("entrega instruções completas sem provedor e sem nome de escola", (dict) => {
    const template = dict.wizard.enrollment;
    expect(template.name.length).toBeGreaterThan(5);
    for (const tool of ["agenda_horarios_livres", "agenda_marcar", "create_task", "transfer_to_human", "appointmentId", "ok=true", "confirmed=true"]) expect(template.instructions).toContain(tool);
    expect(template.instructions).not.toContain("Colégio Exemplo");
  });
  it("cobre desconhecido, vaga, desconto, humano e exceção pedagógica", () => {
    const text = pt.wizard.enrollment.instructions;
    for (const limit of ["Nunca invente série", "sem prometer preço final, desconto, vaga ou matrícula", "Se não souber ou se não houver vaga", "pedido de humano, reclamação, desconto, exceção pedagógica", "Respeite interrupção, cancelamento"]) expect(text).toContain(limit);
  });
});

describe("seed local de educação", () => {
  it.each(["postgres://localhost/ozavo_demo", "postgresql://127.0.0.1/test_t765", "postgres://[::1]/demo"])("aceita banco descartável %s", (url) => {
    expect(() => validateEducationDemoTarget(url, ORG, true)).not.toThrow();
  });
  it.each(["postgres://example.invalid/ozavo_demo", "postgres://127.0.0.1/production", "postgres://localhost/ozavo", "https://localhost/demo", "inválido"])("recusa destino %s antes de conectar", (url) => {
    expect(() => validateEducationDemoTarget(url, ORG, true)).toThrow();
  });
  it("aceita destino existente somente com opt-in explícito", () => {
    expect(() => validateEducationDemoTarget("postgres://example.invalid/ozavo", ORG, true, true)).not.toThrow();
    expect(() => validateEducationDemoTarget("https://example.invalid/ozavo", ORG, true, true)).toThrow();
  });
  it("exige opt-in e organização explícitos", () => {
    expect(() => validateEducationDemoTarget("postgres://localhost/demo", ORG, false)).toThrow();
    expect(() => validateEducationDemoTarget("postgres://localhost/demo", "", true)).toThrow();
  });
});
