// dono: @DeskLabs-OpenSource/maintainers
// motivo: as campanhas (RF-06) rodam em modo teste: o disparo é só um toque simulado gravado em
//   `campaign_touches`. Uma mensagem ou ligação em massa para responsáveis sem canal homologado e sem
//   revisão expõe a escola e as famílias (antipadrão 16: nada de facilitar disparo em massa). Enquanto
//   o modo teste valer, nenhum arquivo do módulo importa o que sai da instalação, e nenhum outro (uma
//   rotina, por exemplo) lê a fila de campanhas para "disparar de verdade".
// teto: confere texto de import e de chamada, não o grafo inteiro. Um nome novo de envio exportado
//   por um dos módulos permitidos passaria; a lista de nomes aceitos do core cobre isso.
// revisar em: 2027-03-05
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, onTestFinished } from "vitest";
import { REPO_ROOT, expectClean, fixture, isSource, isTest, listFiles, read } from "./_lib";

/** Os arquivos do módulo: core, servidor, permissões, rotas e tela. */
const MODULE = /^packages\/core\/src\/campaigns\.ts$|^apps\/panel\/src\/server\/campaigns\.ts$|^apps\/panel\/src\/ui\/campaign-access\.ts$|\/api\/v1\/campaigns\/|\/\(app\)\/campaigns\//;
/** Fora do módulo, só estes podem citar os dados: apagar e exportar a pedido do titular. */
const READERS = new Set([
  "packages/core/src/erasures.ts",
  "apps/panel/src/app/api/v1/privacy/export/route.ts",
  // Pesquisa de satisfação (RF-07, t831): só lê o limite de frequência e os toques/itens em andamento,
  // para não pesquisar quem já foi contatado. Não cria, agenda nem dispara campanha.
  "packages/core/src/surveys.ts",
]);
// Tabela com schema (`public.tasks`) e entre aspas (`"tasks"`) também conta.
const TABLE = (names: string): string => String.raw`\b(?:from|into|update|join)\s+(?:"?\w+"?\.)?"?(?:${names})"?\b`;
const TOUCHES = new RegExp(String.raw`\bcampaign_(settings|items|touches)\b|${TABLE("campaigns")}|\b(createCampaign|updateCampaign|previewCampaign|approveCampaign|scheduleCampaign|runCampaigns|simulateCampaignEvent|optOutCampaignContact|setCampaignPause|saveCampaignSettings|campaignOverview|campaignDetail)\b`);

// Um import relativo terminado em `campaigns` ou `campaign-access` só vale se resolver para um arquivo do MODULE (veja check).
const IMPORTS = /^(zod|react|\.{1,2}\/(?:.*\/)?(?:campaigns|campaign-access|phone|types|with-org|context|api|kit|me|format|errors|locales|provider)|\.\.\/(?:.*\/)?i18n\/(?:pt-BR|en|es)\/campaigns)$/;
const CORE_NAMES = /^(Campaign[A-Za-z]*|CAMPAIGN_[A-Z_]+|campaign[A-Za-z]*|(create|update|preview|approve|schedule|run|simulate|save|set|optOut)Campaign[A-Za-z]*|getPlanSubscription|recordMessageUsage|withOrg)$/;
const OUTWARD = /\bfetch\s*\(|\bimport\s*\(|\brequire\s*\(|\.originate\s*\(|enqueueTask|recordEvent\b|WebhookEvent|sendMessage|voiceRequest|XMLHttpRequest|sendBeacon|WebSocket|window\.open|mailto:|tel:|wa\.me|pg_notify|\b(notifications|tasks|follow_ups|calls)\s*\(|\b(from|into|update|join)\s+(notifications|tasks|follow_ups|calls|approvals|webhook_[a-z_]+)\b/;
const OUTWARD_TABLES = new RegExp(TABLE("notifications|tasks|follow_ups|calls|approvals|webhook_[a-z_]+"));

const code = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

/** `./outbox/campaigns` termina em `campaigns` mas não é o módulo: o caminho resolvido tem de ser um arquivo do MODULE. */
function resolvesInsideModule(file: string, from: string): boolean {
  if (!from.startsWith(".") || !/(?:^|\/)(?:campaigns|campaign-access)$/.test(from)) return true;
  if (/\/i18n\/(?:pt-BR|en|es)\/campaigns$/.test(from)) return true; // textos da tela, cobertos por IMPORTS
  const resolved = path.posix.join(path.posix.dirname(file), from);
  return [".ts", ".tsx", "/index.ts"].some((ext) => MODULE.test(resolved + ext));
}

function check(root: string): string[] {
  const violations: string[] = [];
  const files = [...listFiles(root, "apps", isSource), ...listFiles(root, "packages", isSource)].filter((file) => !isTest(file));
  for (const file of files) {
    const source = code(read(root, file));
    if (!MODULE.test(file)) {
      if (!READERS.has(file) && TOUCHES.test(source)) violations.push(`${file}: lê ou aciona as campanhas fora do módulo`);
      continue;
    }
    if (OUTWARD.test(source) || OUTWARD_TABLES.test(source)) violations.push(`${file}: usa algo que envia, liga, enfileira ou sai da instalação`);
    // Aspas simples ou duplas; `import * as q` e `export * from` entram.
    for (const match of source.matchAll(/(?:import|export)\s+(?:type\s+)?(\{[^}]*\}|\*(?:\s+as\s+\w+)?|\w+(?:\s*,\s*(?:\{[^}]*\}|\*\s+as\s+\w+))?)\s+from\s+["']([^"']+)["']|^import\s+["']([^"']+)["']/gm)) {
      const from = match[2] ?? match[3] ?? "";
      if (from === "@ozavo/core") {
        if (/\*/.test(match[1] ?? "")) {
          violations.push(`${file}: importa o core inteiro (\`* as\`)`);
          continue;
        }
        const names = (match[1] ?? "").replace(/[{}]/g, "").split(",").map((n) => n.trim().replace(/^type\s+/, "")).filter(Boolean);
        for (const name of names) if (!CORE_NAMES.test(name)) violations.push(`${file}: importa \`${name}\` do core`);
      } else if (!IMPORTS.test(from) || !resolvesInsideModule(file, from)) violations.push(`${file}: importa "${from}"`);
    }
  }
  return violations;
}

/** Uma variante por furo achado na revisão (t878/M1): cada uma tem de ser reprovada, e o controle limpo não. */
const HOLES: Record<string, Record<string, string>> = {
  "aspas simples no import": { "packages/core/src/campaigns.ts": "import { enqueue } from './queue';\nexport const go = () => enqueue({});\n" },
  "import sem nome, aspas simples": { "packages/core/src/campaigns.ts": "import './queue';\n" },
  "import namespace": { "packages/core/src/campaigns.ts": "import * as q from \"./queue\";\nexport const go = () => q.enqueue({});\n" },
  "namespace do core": { "packages/core/src/campaigns.ts": "import * as core from \"@ozavo/core\";\nexport const go = (q: any) => core.deliverWhatsapp(q);\n" },
  "tabela com schema": { "packages/core/src/campaigns.ts": "export const go = (q: any) => q.exec(\"insert into public.tasks select * from x\");\n" },
  "tabela com schema, várias linhas": { "packages/core/src/campaigns.ts": "export const go = (q: any) => q.exec(`insert into\n  public.notifications select 1`);\n" },
  "tabela entre aspas": { "packages/core/src/campaigns.ts": "export const go = (q: any) => q.exec('insert into \"tasks\" (kind) values (1)');\n" },
  "arquivo fora do módulo com nome permitido": {
    "packages/core/src/campaigns.ts": "import { go } from \"./outbox/campaigns\";\nexport const run = go;\n",
    "packages/core/src/outbox/campaigns.ts": "export const go = (q: any) => enqueueTask(q);\n",
  },
};

function tree(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ozavo-fence-campaigns-hole-"));
  onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }
  return root;
}

describe("campaigns-send-nothing", () => {
  it("o controle limpo passa e cada furo da revisão é reprovado", () => {
    expect(check(tree({ "packages/core/src/campaigns.ts": "import { z } from \"zod\";\nimport { toE164 } from \"./phone\";\nexport const ok = [z, toE164];\n" }))).toEqual([]);
    for (const [name, files] of Object.entries(HOLES)) expect(check(tree(files)), name).not.toEqual([]);
  });

  it("as campanhas não têm caminho de envio, e ninguém de fora lê a fila delas", () => {
    expectClean(check(REPO_ROOT), "As campanhas do RF-06 só simulam o disparo. Enviar ou ligar depende de canal homologado, de sair do modo teste e de uma revisão desta cerca.");
  });

  it("reprova envio dentro do módulo e leitura da fila por uma rotina", () => {
    expect(check(fixture("campaigns-send-nothing"))).toEqual([
      "apps/routines/src/routines/campaign_dispatch.ts: lê ou aciona as campanhas fora do módulo",
      "packages/core/src/campaigns.ts: usa algo que envia, liga, enfileira ou sai da instalação",
      'packages/core/src/campaigns.ts: importa "./queue"',
    ]);
  });
});
