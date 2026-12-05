import { createElement, type ReactNode } from "react";
import type * as ReactModule from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ptBR from "../../../i18n/pt-BR/surveys";
import type * as KitModule from "../../../ui/kit";
import { Invites } from "./invites";

// Sem DOM: o teste guarda o estado entre uma montagem e a seguinte (por ordem de chamada do `useState`)
// e aperta os botões pelo `onClick` que a tela entregou. Assim ele percorre o clique de verdade:
// abrir o formulário, registrar, e ler o que ficou na tela depois que o formulário fechou.
const screen = vi.hoisted(() => ({
  cells: [] as unknown[], cursor: 0,
  buttons: [] as { label: string; onClick?: () => unknown }[],
  sent: { taskId: null as string | null, blocked: null as "opt_out" | "do_not_call" | null },
  posted: [] as string[],
}));
vi.mock("react", async (original) => {
  const actual = await original<typeof ReactModule>();
  const useState = (initial: unknown): [unknown, (next: unknown) => void] => {
    const at = screen.cursor++;
    if (!(at in screen.cells)) screen.cells[at] = typeof initial === "function" ? (initial as () => unknown)() : initial;
    return [screen.cells[at], (next) => { screen.cells[at] = typeof next === "function" ? (next as (v: unknown) => unknown)(screen.cells[at]) : next; }];
  };
  return { ...actual, useState };
});
vi.mock("../../../ui/kit", async (original) => ({
  ...(await original<typeof KitModule>()),
  Button: ({ children, onClick }: { children: ReactNode; onClick?: () => unknown }) => {
    screen.buttons.push({ label: String(children), onClick });
    return createElement("button", null, children);
  },
}));
vi.mock("../../../ui/api", () => ({
  ApiFailure: class extends Error {},
  api: vi.fn(async (path: string) => { screen.posted.push(path); return screen.sent; }),
  useApi: () => ({ data: { invites: [{ id: "i1", name: "Ana Fictícia", status: "queued", skipReason: null }] }, reload: vi.fn() }),
}));

const QUESTIONS = [{ id: "nps", kind: "scale" as const, prompt: "Nota?", role: "satisfaction" }];
const render = (): string => {
  screen.cursor = 0; screen.buttons = [];
  return renderToStaticMarkup(createElement(Invites, { surveyId: "s1", questions: QUESTIONS, operate: true, reload: vi.fn() }));
};
const press = async (label: string): Promise<void> => { await screen.buttons.find((b) => b.label === label)?.onClick?.(); };
/** Abre o formulário do convite, preenche a nota e registra. Devolve a tela depois do clique. */
const answer = async (): Promise<string> => {
  render();
  await press(ptBR.answerTitle);
  expect(render()).toContain(ptBR.send);
  // A nota é o estado `values` do formulário: a última célula criada (o formulário é a última peça da tela).
  screen.cells[screen.cells.length - 1] = { nps: "5" };
  render();
  await press(ptBR.send);
  return render();
};

describe("survey invites screen", () => {
  beforeEach(() => { screen.cells = []; screen.posted = []; });

  for (const blocked of ["opt_out", "do_not_call"] as const) {
    it(`keeps the "${blocked}" warning on screen after the form closes`, async () => {
      screen.sent = { taskId: null, blocked };
      const html = await answer();
      expect(screen.posted).toEqual(["/surveys/invites/i1"]);
      expect(html).not.toContain(ptBR.send);
      expect(html).toContain(ptBR.blocked[blocked]);
      expect(html).not.toContain(ptBR.answered);
    });
  }
  it("says the answer was recorded, and when a task was opened", async () => {
    screen.sent = { taskId: null, blocked: null };
    expect(await answer()).toContain(ptBR.answered);
    screen.cells = [];
    screen.sent = { taskId: "t1", blocked: null };
    expect(await answer()).toContain(ptBR.answeredTask);
  });
  it("clears the previous outcome when another answer is started", async () => {
    screen.sent = { taskId: null, blocked: "opt_out" };
    await answer();
    await press(ptBR.answerTitle);
    expect(render()).not.toContain(ptBR.blocked.opt_out);
  });
});
