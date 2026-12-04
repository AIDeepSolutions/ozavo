import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { collectionRulesSchema, COLLECTION_DISCLAIMER_VERSION } from "@ozavo/core";
import en from "../../../i18n/en/collection";
import es from "../../../i18n/es/collection";
import ptBR from "../../../i18n/pt-BR/collection";
import CollectionPage from "./page";

const state = vi.hoisted(() => ({ role: "owner" as "owner" | "operator", enabled: false }));
vi.mock("../../../ui/me", () => ({ useMe: () => ({ role: state.role }) }));
vi.mock("../../../ui/api", () => ({
  api: vi.fn(),
  ApiFailure: class extends Error {},
  useApi: (path: string | null) => ({ data: path === "/collection" ? { settings: { enabled: state.enabled, disclaimerVersion: COLLECTION_DISCLAIMER_VERSION, rules: collectionRulesSchema.parse({}) }, debts: [], tasks: [] } : undefined, reload: vi.fn() }),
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
  it("offers nothing to an operator", () => {
    state.role = "operator"; state.enabled = true;
    const html = render();
    expect(html).toContain(ptBR.noAccess);
    expect(html).not.toContain(ptBR.importTitle);
  });
  it("keeps the first message free of balance, date, link and debt words in every language", () => {
    for (const dict of [ptBR, en, es]) expect(dict.identityMessage).not.toMatch(/[\d{}$€]|R\$|http|débit|dívida|debt|deuda|atras|overdue|venc|boleto|pag|pay|valor|amount/i);
  });
});
