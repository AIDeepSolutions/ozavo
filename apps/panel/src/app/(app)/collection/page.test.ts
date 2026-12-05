import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { collectionRulesSchema, COLLECTION_DISCLAIMER_VERSION } from "@ozavo/core";
import en from "../../../i18n/en/collection";
import es from "../../../i18n/es/collection";
import ptBR from "../../../i18n/pt-BR/collection";
import CollectionPage from "./page";

const state = vi.hoisted(() => ({ role: "owner" as "owner" | "operator" | "finance", enabled: false, financeEnabled: false as boolean | undefined, debts: [] as unknown[], tasks: [] as unknown[] }));
vi.mock("../../../ui/me", () => ({ useMe: () => ({ role: state.role, financeEnabled: state.financeEnabled }) }));
vi.mock("../../../ui/api", () => ({
  api: vi.fn(),
  ApiFailure: class extends Error {},
  useApi: (path: string | null) => ({ data: path === "/collection" ? { settings: { enabled: state.enabled, disclaimerVersion: COLLECTION_DISCLAIMER_VERSION, rules: collectionRulesSchema.parse({}) }, debts: state.debts, tasks: state.tasks } : undefined, reload: vi.fn() }),
}));
const render = () => renderToStaticMarkup(createElement(CollectionPage));

describe("collection screen", () => {
  it("shows the test-data notice and only the opt-in while disabled", () => {
    state.role = "owner"; state.enabled = false;
    const html = render();
    expect(html).toContain("Demonstração com dados de teste — depende de aprovação jurídica e de privacidade.");
    expect(html).toContain(ptBR.enable);
    expect(html).not.toContain(ptBR.importTitle);
  });
  it("shows import, preview, indicators and the six events when enabled", () => {
    state.role = "owner"; state.enabled = true;
    const html = render();
    for (const text of [ptBR.disclaimer, ptBR.importTitle, ptBR.planTitle, ptBR.indicatorsTitle, ...[ptBR.events.before_due, ptBR.events.early_overdue, ptBR.events.persistent_overdue, ptBR.events.agreement_request, ptBR.events.payment_promise]]) expect(html).toContain(text);
  });
  it("turning off only opens the confirmation: the first render never shows the button that deletes", () => {
    state.role = "owner"; state.enabled = true;
    const html = render();
    expect(html).toContain(ptBR.disable);
    expect(html).not.toContain(ptBR.disableConfirm);
    for (const dict of [ptBR, en, es]) expect(dict.disableWarning).toContain("{count}");
  });
  it("offers nothing to an operator", () => {
    state.role = "operator"; state.enabled = true;
    const html = render();
    expect(html).toContain(ptBR.noAccess);
    expect(html).not.toContain(ptBR.importTitle);
  });
  it("shows finance, when enabled, debts, tasks and indicators without any write action", () => {
    state.role = "finance"; state.financeEnabled = true; state.enabled = true;
    state.debts = [{ id: "d1", reference: "T-1", name: "Pessoa fictícia", dueOn: "2026-02-20", amountCents: 10000, status: "open", suspension: null }];
    state.tasks = [{ id: "k1", reference: "T-1", reason: "contested" }];
    const html = render();
    for (const text of [ptBR.readOnly, ptBR.debtsTitle, "T-1", ptBR.tasksTitle, ptBR.indicatorsTitle]) expect(html).toContain(text);
    // Nenhum botão ou formulário que escreva: ligar, importar, prévia, registro, tarefas, regras, desligar.
    for (const text of [ptBR.enable, ptBR.importTitle, ptBR.template, ptBR.planTitle, ptBR.planRun, ptBR.record, ptBR.close, ptBR.release, ptBR.rulesTitle, ptBR.save, ptBR.disable]) expect(html).not.toContain(text);
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("<select");
    // Os únicos botões seriam de escrita: a tela do financeiro não tem nenhum.
    expect(html).not.toContain("<button");
    state.debts = []; state.tasks = [];
  });
  it("shows finance the off notice instead of the opt-in while disabled", () => {
    state.role = "finance"; state.financeEnabled = true; state.enabled = false;
    const html = render();
    expect(html).toContain(ptBR.offReadOnly);
    expect(html).not.toContain(ptBR.enable);
    expect(html).not.toContain("<button");
  });
  it("offers nothing to finance while the profile is not enabled", () => {
    state.role = "finance"; state.financeEnabled = false; state.enabled = true;
    const html = render();
    expect(html).toContain(ptBR.noAccess);
    expect(html).not.toContain(ptBR.tasksTitle);
    expect(html).not.toContain(ptBR.readOnly);
    expect(html).not.toContain(ptBR.indicatorsTitle);
  });
  it("keeps the first message free of balance, date, link and debt words in every language", () => {
    for (const dict of [ptBR, en, es]) expect(dict.identityMessage).not.toMatch(/[\d{}$€]|R\$|http|débit|dívida|debt|deuda|atras|overdue|venc|boleto|pag|pay|valor|amount/i);
  });

  it("only renders a charge link that is https on the Asaas sandbox host", () => {
    state.role = "owner"; state.enabled = true;
    const debt = (id: string, chargeUrl: string) => ({ id, reference: id, name: "Pessoa fictícia", phone: "+5531999990000", dueOn: "2026-12-01", amountCents: 100, status: "open", suspension: null, chargeStatus: "pending", chargeUrl });
    state.debts = [debt("OK-1", "https://sandbox.asaas.com/i/1"), debt("BAD-1", "javascript:alert(1)"), debt("BAD-2", "http://sandbox.asaas.com/i/2")];
    const html = render();
    expect(html).toContain('href="https://sandbox.asaas.com/i/1"');
    expect(html).not.toContain("javascript:"); expect(html).not.toContain("http://sandbox");
    state.debts = [];
  });
});
