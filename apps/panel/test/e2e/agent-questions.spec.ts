import { expect, test } from "@playwright/test";
import agents from "../../src/i18n/pt-BR/agents";
import common from "../../src/i18n/pt-BR/common";
import { signIn, unique } from "./session";

const w = agents.wizard;

test("seis perguntas, voltar sem perder resposta, editar e criar pelo POST atual", async ({ page }, testInfo) => {
  await signIn(page);
  await page.goto("/agents/new");
  await expect(page.getByRole("status")).toHaveText("1 de 6");
  await page.screenshot({ path: testInfo.outputPath("pergunta.png"), fullPage: true });
  await expect(page.getByRole("button", { name: w.next, exact: true })).toBeDisabled();
  await page.getByRole("textbox", { name: w.company }).fill("Aurora, odontologia");
  await page.getByRole("button", { name: w.next, exact: true }).click();
  await page.getByLabel(w.purposeOptions.schedule, { exact: true }).check();
  await page.getByLabel(w.other, { exact: true }).check();
  await expect(page.getByRole("button", { name: w.next, exact: true })).toBeDisabled();
  await page.getByRole("textbox", { name: w.otherHint, exact: true }).fill("Confirmar retornos");
  await page.getByRole("button", { name: w.back, exact: true }).click();
  await expect(page.getByRole("textbox", { name: w.company })).toHaveValue("Aurora, odontologia");
  await page.getByRole("button", { name: w.next, exact: true }).click();
  await expect(page.getByRole("textbox", { name: w.otherHint, exact: true })).toHaveValue("Confirmar retornos");
  await page.getByRole("button", { name: w.next, exact: true }).click();
  for (const [question, answer] of [[w.autonomy, "Informar horários"], [w.handoff, "Urgências"], [w.never, "Prometer descontos"]] as const) {
    await page.getByRole("textbox", { name: question }).fill(answer);
    await page.getByRole("button", { name: w.next, exact: true }).click();
  }
  await page.getByLabel(w.toneOptions.formal, { exact: true }).check();
  await page.getByRole("button", { name: w.finish, exact: true }).click();
  await expect(page.getByText(w.review, { exact: true })).toBeVisible();
  const instructions = page.getByRole("textbox", { name: agents.instructions });
  await expect(instructions).toContainText("Aurora, odontologia");
  await expect(instructions).toContainText(w.toneTemplates.formal);
  await page.screenshot({ path: testInfo.outputPath("revisao.png"), fullPage: true });
  const edited = `${await instructions.inputValue()}\n\nConfirme o nome antes de encerrar.`;
  await instructions.fill(edited);
  await page.getByLabel(agents.name, { exact: true }).fill(`Perguntas ${unique()}`);
  await page.getByRole("combobox", { name: agents.engine, exact: true }).selectOption("simulated");
  const request = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/api/v1/agents"));
  await page.getByRole("button", { name: common.actions.save, exact: true }).click();
  expect((await request).postDataJSON()).toMatchObject({ instructions: edited });
  await expect(page).toHaveURL(/\/agents\/(?!new)[^/]+$/);
  await page.reload();
  await expect(page.getByRole("textbox", { name: agents.instructions })).toHaveValue(edited);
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
