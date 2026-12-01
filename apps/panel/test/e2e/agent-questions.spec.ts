import { expect, test } from "@playwright/test";
import agents from "../../src/i18n/pt-BR/agents";
import common from "../../src/i18n/pt-BR/common";
import { signIn, unique } from "./session";

const w = agents.wizard;

test("norte + 6 perguntas com IA, Sugerir outra, prompt editável com 8 seções e salvar pelo POST atual", async ({ page }, testInfo) => {
  await signIn(page);

  let suggestCount = 0;
  await page.route("**/api/v1/agents/assist", async (route) => {
    const body = route.request().postDataJSON() as {
      mode: "suggest" | "compose";
      questionIndex?: number;
      refinement?: string;
      avoid?: string[];
      north: { sector: string; purpose: string };
    };
    if (body.mode === "suggest") {
      suggestCount++;
      const alt = (body.avoid?.length ?? 0) > 0;
      const text = alt
        ? `Sugestão alternativa da IA (#${suggestCount}) para ${body.north.sector}: Clínica Vida Nova no Cambuí.`
        : `Sugestão da IA (#${suggestCount}) para ${body.north.sector}: Clínica Aurora no Centro de Campinas.`;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: { text, source: "ai" } }) });
      return;
    }
    const composed = [
      `${w.sections.who}\nVocê é a recepção da Clínica Aurora (${body.refinement ?? "default"}).`,
      `${w.sections.goal}\nAgendar e remarcar horários.`,
      `${w.sections.callers}\nPacientes novos e retornos.`,
      `${w.sections.flow}\nOferecer 2 horários livres e repetir o combinado.`,
      `${w.sections.facts}\nAvaliação gratuita. Se não souber, diga que vai verificar com a equipe.`,
      `${w.sections.handoff}\nTransferir em reclamação ou dor forte.`,
      `${w.sections.limits}\nNunca dar diagnóstico nem prometer desconto.`,
      `${w.sections.style}\nAcolhedor, frases curtas e diretas.`,
    ].join("\n\n");
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: { text: composed, source: "ai" } }) });
  });

  await page.goto("/agents/new");
  await expect(page.getByRole("status")).toHaveText(w.stepNorth);
  await page.getByRole("combobox", { name: w.sectorLabel }).selectOption("health");
  await page.getByRole("combobox", { name: w.purposeLabel }).selectOption("schedule");
  await page.getByRole("combobox", { name: w.directionLabel }).selectOption("inbound");
  await page.getByRole("combobox", { name: w.toneLabel }).selectOption("warm");
  await page.screenshot({ path: testInfo.outputPath("norte.png"), fullPage: true });
  await page.getByRole("button", { name: w.startQuestions, exact: true }).click();

  // Pergunta 1: vê sugestão da IA, pede "Sugerir outra" e vê texto diferente, depois usa a sugestão.
  await expect(page.getByText(/Sugestão da IA \(#1\)/)).toBeVisible();
  await page.getByRole("button", { name: w.suggestAnother, exact: true }).click();
  await expect(page.getByText(/Sugestão alternativa da IA \(#2\)/)).toBeVisible();
  await page.getByRole("button", { name: w.useSuggestion, exact: true }).click();
  await expect(page.getByRole("textbox", { name: w.questions.company.title })).toContainText("Clínica Vida Nova");
  await page.screenshot({ path: testInfo.outputPath("pergunta.png"), fullPage: true });

  // Avança e volta sem perder a resposta.
  await page.getByRole("button", { name: w.next, exact: true }).click();
  await page.getByRole("button", { name: w.back, exact: true }).click();
  await expect(page.getByRole("textbox", { name: w.questions.company.title })).toContainText("Clínica Vida Nova");
  await page.getByRole("button", { name: w.next, exact: true }).click();

  // Responde perguntas 2 a 6 usando a sugestão da IA.
  for (let idx = 1; idx < 6; idx++) {
    await page.getByRole("button", { name: w.useSuggestion, exact: true }).click();
    await page.getByRole("button", { name: idx === 5 ? w.compose : w.next, exact: true }).click();
  }

  // Passo 7: prompt montado pela IA com 8 seções, editável e com refinamento.
  await expect(page.getByRole("status")).toHaveText(w.stepReview);
  const composedField = page.getByRole("textbox", { name: w.composedLabel });
  for (const heading of Object.values(w.sections)) {
    await expect(composedField).toContainText(heading);
  }
  await page.getByRole("button", { name: w.refineFormal, exact: true }).click();
  await expect(composedField).toContainText("(formal)");
  await page.screenshot({ path: testInfo.outputPath("prompt-montado.png"), fullPage: true });

  const edited = `${await composedField.inputValue()}\n\nConfirme o nome antes de encerrar.`;
  await composedField.fill(edited);
  await page.getByRole("button", { name: w.useInstructions, exact: true }).click();

  await expect(page.getByText(w.review, { exact: true })).toBeVisible();
  const instructions = page.getByRole("textbox", { name: agents.instructions });
  await expect(instructions).toHaveValue(edited);

  await page.getByLabel(agents.name, { exact: true }).fill(`Agente IA ${unique()}`);
  await page.getByRole("combobox", { name: agents.engine, exact: true }).selectOption("simulated");
  const request = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/api/v1/agents"));
  await page.getByRole("button", { name: common.actions.save, exact: true }).click();
  expect((await request).postDataJSON()).toMatchObject({ instructions: edited });
  await expect(page).toHaveURL(/\/agents\/(?!new)[^/]+$/);
  await page.reload();
  await expect(page.getByRole("textbox", { name: agents.instructions })).toHaveValue(edited);
});

test("falha da IA cai no modelo padrão sem travar a criação", async ({ page }) => {
  await signIn(page);
  await page.route("**/api/v1/agents/assist", async (route) => {
    await route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ ok: false, error: { code: "upstream", message: "down" } }) });
  });

  await page.goto("/agents/new");
  await page.getByRole("button", { name: w.startQuestions, exact: true }).click();
  await expect(page.getByText(w.fallbackProviderFailed)).toBeVisible();
  for (let idx = 0; idx < 6; idx++) {
    await page.getByRole("button", { name: w.useSuggestion, exact: true }).click();
    await page.getByRole("button", { name: idx === 5 ? w.compose : w.next, exact: true }).click();
  }
  await expect(page.getByRole("status")).toHaveText(w.stepReview);
  await expect(page.getByText(w.fallbackProviderFailed)).toBeVisible();
  const composedField = page.getByRole("textbox", { name: w.composedLabel });
  for (const heading of Object.values(w.sections)) {
    await expect(composedField).toContainText(heading);
  }
  await page.getByRole("button", { name: w.useInstructions, exact: true }).click();
  await expect(page.getByRole("textbox", { name: agents.instructions })).toContainText(w.sections.who);
});

test("Escrever do zero abre o formulário livre sem criar agente", async ({ page }) => {
  await signIn(page);
  await page.goto("/agents/new");
  const writes: string[] = [];
  page.on("request", (request) => { if (request.method() === "POST" && request.url().endsWith("/api/v1/agents")) writes.push(request.url()); });
  await page.getByRole("button", { name: w.scratch, exact: true }).click();
  await expect(page.getByRole("textbox", { name: agents.instructions })).toHaveValue("");
  await page.getByRole("textbox", { name: agents.instructions }).fill("Atenda com calma.");
  expect(writes).toEqual([]);
});
