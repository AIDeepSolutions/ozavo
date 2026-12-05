// dono: @DeskLabs-OpenSource/maintainers
// motivo: a pesquisa de satisfação e a retenção (RF-07) rodam em modo teste: o convite é um item de
//   fila simulada e a resposta é informada à mão. Mensagem ou ligação em massa para responsáveis sem
//   canal homologado expõe a escola e as famílias, e o PDF proíbe risco preditivo, perfilar criança e
//   inferir situação socioeconômica. Enquanto o modo teste valer, nenhum arquivo do módulo importa o
//   que sai da instalação, nenhum outro lê a fila, e nada nele fala em pontuação, risco, previsão,
//   criança ou renda: o sinal vem só do que o responsável respondeu.
// teto: confere texto de import, de chamada e de nome, não o grafo inteiro. Um conceito novo com outro
//   nome ("propensão" escrito de outro jeito) passaria; a lista de termos abaixo cobre os usuais.
// revisar em: 2027-03-05
import { describe, it, expect } from "vitest";
import { REPO_ROOT, expectClean, fixture, isSource, isTest, listFiles, read } from "./_lib";

/** Os arquivos do módulo: core, servidor, permissões e rotas. A lista de assuntos proibidos fica de fora de propósito. */
const MODULE = /^packages\/core\/src\/surveys\.ts$|^apps\/panel\/src\/server\/surveys\.ts$|^apps\/panel\/src\/ui\/survey-access\.ts$|\/api\/v1\/surveys\//;
/** Fora do módulo, só estes podem citar os dados: exportar a pedido do titular (o apagamento é a cascata do contato) e cancelar o convite no opt-out. */
const READERS = new Set([
  "apps/panel/src/app/api/v1/privacy/export/route.ts",
  // Opt-out: tira da fila simulada o convite pendente do responsável que pediu para sair (RF-07, t922).
  // Só um `update` de convite `queued` para `skipped`; nenhum desses arquivos cria, envia ou lê a fila.
  "packages/core/src/campaigns.ts",
  "packages/core/src/funnel.ts",
]);
const TOUCHES = /\b(survey_(settings|invites)|contact_feedback|retention_tasks)\b|\b(from|into|update|join)\s+surveys\b|\b(createSurvey|updateSurvey|closeSurvey|launchSurvey|answerSurveyInvite|recordContactFeedback|closeRetentionTask|saveSurveySettings|surveyOverview|surveyDetail|retentionTasks)\b/;

const IMPORTS = /^(zod|\.{1,2}\/(?:.*\/)?(?:surveys|surveys-audit|survey-access|survey-topics|campaigns|types|context|errors)|\.{1,2}\/(?:.*\/)?ui\/survey-access)$/;
const CORE_NAMES = /^(Survey[A-Za-z]*|survey[A-Za-z]*|(create|update|close|launch|save)Survey[A-Za-z]*|answerSurveyInvite|recordContactFeedback|manualFeedbackSchema|closeRetentionTask|retentionTasks|RetentionTask)$/;
/** Só lê as campanhas (limite de frequência e itens em andamento); criar, agendar ou alterar item de campanha é proibido aqui. */
const OUTWARD = /\bfetch\s*\(|\bimport\s*\(|\brequire\s*\(|\.originate\s*\(|enqueueTask|recordEvent\b|WebhookEvent|sendMessage|voiceRequest|XMLHttpRequest|sendBeacon|WebSocket|window\.open|mailto:|tel:|wa\.me|pg_notify|\b(notifications|tasks|follow_ups|calls)\s*\(|\b(from|into|update|join)\s+(notifications|tasks|follow_ups|calls|approvals|webhook_[a-z_]+)\b|\b(into|update)\s+(campaigns|campaign_[a-z_]+)\b/;
/** Sem pontuação, risco, previsão, criança nem situação socioeconômica, em nome de campo, coluna ou rota. */
const FORBIDDEN_TERMS = /\b(score|scoring|risk|risco|churn|evasao|predict\w*|previs\w*|propens\w*|probabilit\w*|likelihood|child|children|crianca|criança|student|aluno|aluna|income|renda|socioecon\w*|salary|salario|salário)\b/i;

const code = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1").replace(/^\s*--.*$/gm, "");

function check(root: string): string[] {
  const violations: string[] = [];
  const files = [...listFiles(root, "apps", isSource), ...listFiles(root, "packages", isSource)].filter((file) => !isTest(file));
  for (const file of files) {
    const source = code(read(root, file));
    if (!MODULE.test(file)) {
      if (!READERS.has(file) && TOUCHES.test(source)) violations.push(`${file}: lê ou aciona a pesquisa fora do módulo`);
      continue;
    }
    if (OUTWARD.test(source)) violations.push(`${file}: usa algo que envia, liga, enfileira ou sai da instalação`);
    const term = FORBIDDEN_TERMS.exec(source);
    if (term) violations.push(`${file}: fala em "${term[0]}" (sem pontuação, risco, previsão, criança nem renda)`);
    for (const match of source.matchAll(/(?:import|export)\s+(?:type\s+)?(\{[^}]*\}|[\w*]+(?:\s*,\s*\{[^}]*\})?)\s+from\s+"([^"]+)"|^import\s+"([^"]+)"/gm)) {
      const from = match[2] ?? match[3] ?? "";
      if (from === "@ozavo/core") {
        const names = (match[1] ?? "").replace(/[{}]/g, "").split(",").map((n) => n.trim().replace(/^type\s+/, "")).filter(Boolean);
        for (const name of names) if (!CORE_NAMES.test(name)) violations.push(`${file}: importa \`${name}\` do core`);
      } else if (!IMPORTS.test(from)) violations.push(`${file}: importa "${from}"`);
    }
  }
  // As tabelas novas: o esquema não tem coluna de pontuação, risco, criança nem renda.
  for (const file of listFiles(root, "db/migrations", (f) => /_pesquisa_de_satisfacao\.sql$/.test(f))) {
    const term = FORBIDDEN_TERMS.exec(code(read(root, file)));
    if (term) violations.push(`${file}: coluna ou tabela fala em "${term[0]}"`);
  }
  return violations;
}

describe("retention-send-nothing", () => {
  it("a pesquisa não tem caminho de envio, não calcula risco nem toca em criança ou renda, e ninguém de fora lê a fila dela", () => {
    expectClean(check(REPO_ROOT), "A pesquisa de satisfação do RF-07 só simula o convite e só age sobre o que o responsável respondeu. Enviar, ligar ou pontuar depende de sair do modo teste e de uma revisão desta cerca.");
  });

  it("reprova envio, pontuação preditiva e leitura da fila por uma rotina", () => {
    expect(check(fixture("retention-send-nothing"))).toEqual([
      "apps/routines/src/routines/survey_dispatch.ts: lê ou aciona a pesquisa fora do módulo",
      "packages/core/src/surveys.ts: usa algo que envia, liga, enfileira ou sai da instalação",
      'packages/core/src/surveys.ts: fala em "predictedChurn" (sem pontuação, risco, previsão, criança nem renda)',
      'packages/core/src/surveys.ts: importa "./queue"',
    ]);
  });
});
