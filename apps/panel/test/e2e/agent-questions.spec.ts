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

test("responder por áudio funciona nas 6 perguntas e a IA continua a partir do texto transcrito", async ({ page }) => {
  await signIn(page);

  await page.addInitScript(() => {
    const fakeTrack = { stop() {} };
    const fakeStream = { getTracks: () => [fakeTrack] };
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: async () => fakeStream },
    });
    class FakeMediaRecorder {
      state = "inactive";
      mimeType = "audio/webm";
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: (() => void) | null = null;
      start() {
        this.state = "recording";
      }
      stop() {
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: "audio/webm" }) });
        this.onstop?.();
      }
    }
    (window as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeMediaRecorder;
  });

  let transcribeCall = 0;
  const spokenByQuestion = [
    "Clínica Aurora no Centro de Campinas, odontologia completa.",
    "Pacientes novos e remarcações.",
    "Agendar e remarcar horários oferecendo duas opções.",
    "Avaliação gratuita e limpeza a partir de R$ 180.",
    "Passar para recepção em reclamação ou dor forte.",
    "Nunca dar diagnóstico nem prometer desconto.",
  ];
  await page.route("**/api/v1/agents/assist/transcribe", async (route) => {
    const text = spokenByQuestion[transcribeCall++] ?? "Resposta falada.";
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: { text, provider: "deepgram" } }) });
  });

  const seenAnswersInSuggest: Array<Record<string, string>> = [];
  await page.route("**/api/v1/agents/assist", async (route) => {
    const body = route.request().postDataJSON() as { mode: "suggest" | "compose"; answers?: Record<string, string> };
    if (body.mode === "suggest") {
      seenAnswersInSuggest.push(body.answers ?? {});
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: { text: "Sugestão da IA.", source: "ai" } }) });
      return;
    }
    const text = `${w.sections.who}\n${body.answers?.company ?? ""}\n\n${w.sections.limits}\n${body.answers?.never ?? ""}`;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: { text, source: "ai" } }) });
  });

  await page.goto("/agents/new");
  await page.getByRole("button", { name: w.startQuestions, exact: true }).click();

  const questionTitles = [
    w.questions.company.title,
    w.questions.callers.title,
    w.questions.autonomy.title,
    w.questions.facts.title,
    w.questions.handoff.title,
    w.questions.never.title,
  ];
  for (let i = 0; i < 6; i++) {
    await page.getByRole("button", { name: w.audioRecord, exact: true }).click();
    await expect(page.getByText(w.audioStopHint)).toBeVisible();
    await page.getByRole("button", { name: w.audioStop, exact: true }).click();
    await expect(page.getByText(w.audioDoneLead)).toBeVisible();
    await expect(page.getByRole("textbox", { name: questionTitles[i] })).toHaveValue(spokenByQuestion[i] ?? "");
    await page.getByRole("button", { name: i === 5 ? w.compose : w.next, exact: true }).click();
  }

  expect(seenAnswersInSuggest.some((ans) => ans.company === spokenByQuestion[0])).toBe(true);
  await expect(page.getByRole("textbox", { name: w.composedLabel })).toContainText("Clínica Aurora no Centro de Campinas");
});

test("falha de microfone ou transcrição mostra aviso curto e não trava a digitação", async ({ page }) => {
  await signIn(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          throw new DOMException("Permission denied", "NotAllowedError");
        },
      },
    });
  });

  await page.route("**/api/v1/agents/assist", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: { text: "Sugestão.", source: "ai" } }) });
  });

  await page.goto("/agents/new");
  await page.getByRole("button", { name: w.startQuestions, exact: true }).click();
  await page.getByRole("button", { name: w.audioRecord, exact: true }).click();
  await expect(page.getByText(w.audioPermissionDenied)).toBeVisible();

  // Continua digitando e avançando normalmente.
  await page.getByRole("textbox", { name: w.questions.company.title }).fill("Clínica Aurora");
  await expect(page.getByRole("button", { name: w.next, exact: true })).toBeEnabled();
});

for (const action of ["exit", "next", "back", "concurrent"] as const) {
  test(`permissão tardia: ${action}, starts=stops`, async ({ page }) => {
    await signIn(page);
    await page.addInitScript(() => {
      const stats = { starts: 0, stops: 0, recorderStarts: 0, pending: [] as Array<() => void> };
      (window as unknown as { micStats: typeof stats }).micStats = stats;
      Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
        getUserMedia: () => new Promise((resolve) => stats.pending.push(() => {
          stats.starts++;
          resolve({ getTracks: () => [{ stop() { stats.stops++; } }] });
        })),
      } });
      class FakeRecorder {
        state = "inactive";
        start() { stats.recorderStarts++; this.state = "recording"; }
        stop() { this.state = "inactive"; }
      }
      (window as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeRecorder;
    });
    await page.route("**/api/v1/agents/assist", (route) => route.fulfill({ json: { ok: true, data: { text: "Sugestão.", source: "ai" } } }));
    await page.goto("/agents/new");
    await page.getByRole("button", { name: w.startQuestions, exact: true }).click();
    await page.getByRole("button", { name: w.audioRecord, exact: true }).click();
    if (action === "exit") await page.getByRole("button", { name: w.scratch, exact: true }).click();
    if (action === "next") {
      await page.getByRole("textbox", { name: w.questions.company.title }).fill("Clínica Aurora");
      await page.getByRole("button", { name: w.next, exact: true }).click();
    }
    if (action === "back") await page.getByRole("button", { name: w.back, exact: true }).click();
    if (action === "concurrent") await page.getByRole("button", { name: w.audioRecord, exact: true }).click();
    await page.evaluate(() => {
      const stats = (window as unknown as { micStats: { pending: Array<() => void> } }).micStats;
      // Resolve a mais recente antes da antiga para exercitar a corrida.
      for (const resolve of stats.pending.reverse()) resolve();
    });
    if (action === "concurrent") {
      await expect(page.getByText(w.audioStopHint)).toBeVisible();
      await page.getByRole("button", { name: w.scratch, exact: true }).click();
    }
    await expect.poll(() => page.evaluate(() => {
      const { starts, stops, recorderStarts } = (window as unknown as { micStats: { starts: number; stops: number; recorderStarts: number } }).micStats;
      return { starts, stops, recorderStarts };
    })).toEqual({ starts: action === "concurrent" ? 2 : 1, stops: action === "concurrent" ? 2 : 1, recorderStarts: action === "concurrent" ? 1 : 0 });
  });
}
