import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import en from "../../../i18n/en/visits";
import es from "../../../i18n/es/visits";
import ptBR from "../../../i18n/pt-BR/visits";
import { canConfigureVisits, canUseVisits } from "../../../ui/visits-access";
import VisitsPage from "./page";

const state = vi.hoisted(() => ({ role: "owner" as string, enabled: false }));
vi.mock("../../../ui/me", () => ({ useMe: () => ({ role: state.role }) }));
vi.mock("../../../ui/api", () => ({
  api: vi.fn(),
  ApiFailure: class extends Error {},
  useApi: (path: string | null) => ({
    data: path === "/visits" ? {
      settings: { enabled: state.enabled, reminderHours: 24 },
      visits: [{ id: "v1", opportunityId: null, guardianName: "Ana Fictícia", phone: "+5531999990500", startsAt: "2026-12-07T12:00:00Z", status: "attended", next: ["enrolled", "negotiating", "closed", "human_task"], canReschedule: false }],
      messages: [{ id: "m1", visitId: "v1", kind: "post_visit_objection", reason: "attended", dueAt: "2026-12-07T13:00:00Z", status: "simulated", guardianName: "Ana Fictícia", startsAt: "2026-12-07T12:00:00Z" }],
    } : undefined,
    reload: vi.fn(),
  }),
}));
const render = () => renderToStaticMarkup(createElement(VisitsPage));

describe("visits screen", () => {
  it("says nothing is sent and offers only the opt-in while disabled", () => {
    state.role = "owner"; state.enabled = false;
    const html = render();
    expect(html).toContain(ptBR.disclaimer);
    expect(html).toContain(ptBR.enable);
    expect(html).not.toContain(ptBR.queueTitle);
  });
  it("shows the simulated queue with the text that would be sent and the reason", () => {
    state.role = "manager"; state.enabled = true;
    const html = render();
    for (const text of [ptBR.queueTitle, ptBR.kinds.post_visit_objection, ptBR.reasons.attended, ptBR.states.simulated, "Olá, Ana. Obrigado pela visita."]) expect(html).toContain(text);
    // O gestor opera, mas não liga, desliga nem muda o lembrete.
    expect(html).not.toContain(ptBR.reminderHours);
  });
  it("offers nothing to other roles", () => {
    for (const role of ["operator", "finance", "auditor", "commercial"]) {
      state.role = role; state.enabled = true;
      const html = render();
      expect(html).toContain(ptBR.noAccess);
      expect(html).not.toContain(ptBR.queueTitle);
    }
  });
  it("decides access by an inclusion list", () => {
    expect(["owner", "admin", "manager", "operator", "attendant", "finance", "auditor", "commercial"].filter((r) => canUseVisits(r as never))).toEqual(["owner", "admin", "manager", "attendant"]);
    expect(["owner", "admin", "manager", "attendant"].filter((r) => canConfigureVisits(r as never))).toEqual(["owner", "admin"]);
    expect(canUseVisits(undefined)).toBe(false);
  });
  it("keeps the messages to the guardian free of the student's data and of any guess about the family", () => {
    for (const dict of [ptBR, en, es]) {
      for (const text of Object.values(dict.messages)) expect(text).not.toMatch(/aluno|aluna|filh|criança|student|child|son|daughter|alumno|hij|niñ|renda|income|ingreso|bolsa|scholarship|beca|desconto|discount|descuento/i);
    }
  });
});
