// dono: @DeskLabs-OpenSource/maintainers
// motivo: as campanhas (RF-06) rodam em modo teste: o disparo é só um toque simulado gravado em
//   `campaign_touches`. Uma mensagem ou ligação em massa para responsáveis sem canal homologado e sem
//   revisão expõe a escola e as famílias (antipadrão 16: nada de facilitar disparo em massa). Enquanto
//   o modo teste valer, nenhum arquivo do módulo importa o que sai da instalação, e nenhum outro (uma
//   rotina, por exemplo) lê a fila de campanhas para "disparar de verdade".
// teto: confere texto de import e de chamada, não o grafo inteiro. Um nome novo de envio exportado
//   por um dos módulos permitidos passaria; a lista de nomes aceitos do core cobre isso.
// revisar em: 2027-03-05
import { describe, it, expect } from "vitest";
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
const TOUCHES = /\bcampaign_(settings|items|touches)\b|\b(from|into|update|join)\s+campaigns\b|\b(createCampaign|updateCampaign|previewCampaign|approveCampaign|scheduleCampaign|runCampaigns|simulateCampaignEvent|optOutCampaignContact|setCampaignPause|saveCampaignSettings|campaignOverview|campaignDetail)\b/;

const IMPORTS = /^(zod|react|\.{1,2}\/(?:.*\/)?(?:campaigns|campaign-access|phone|types|with-org|context|api|kit|me|format|errors|locales|provider)|\.\.\/(?:.*\/)?i18n\/(?:pt-BR|en|es)\/campaigns)$/;
const CORE_NAMES = /^(Campaign[A-Za-z]*|CAMPAIGN_[A-Z_]+|campaign[A-Za-z]*|(create|update|preview|approve|schedule|run|simulate|save|set|optOut)Campaign[A-Za-z]*|withOrg)$/;
const OUTWARD = /\bfetch\s*\(|\bimport\s*\(|\brequire\s*\(|\.originate\s*\(|enqueueTask|recordEvent\b|WebhookEvent|sendMessage|voiceRequest|XMLHttpRequest|sendBeacon|WebSocket|window\.open|mailto:|tel:|wa\.me|pg_notify|\b(notifications|tasks|follow_ups|calls)\s*\(|\b(from|into|update|join)\s+(notifications|tasks|follow_ups|calls|approvals|webhook_[a-z_]+)\b/;

const code = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

function check(root: string): string[] {
  const violations: string[] = [];
  const files = [...listFiles(root, "apps", isSource), ...listFiles(root, "packages", isSource)].filter((file) => !isTest(file));
  for (const file of files) {
    const source = code(read(root, file));
    if (!MODULE.test(file)) {
      if (!READERS.has(file) && TOUCHES.test(source)) violations.push(`${file}: lê ou aciona as campanhas fora do módulo`);
      continue;
    }
    if (OUTWARD.test(source)) violations.push(`${file}: usa algo que envia, liga, enfileira ou sai da instalação`);
    for (const match of source.matchAll(/(?:import|export)\s+(?:type\s+)?(\{[^}]*\}|[\w*]+(?:\s*,\s*\{[^}]*\})?)\s+from\s+"([^"]+)"|^import\s+"([^"]+)"/gm)) {
      const from = match[2] ?? match[3] ?? "";
      if (from === "@ozavo/core") {
        const names = (match[1] ?? "").replace(/[{}]/g, "").split(",").map((n) => n.trim().replace(/^type\s+/, "")).filter(Boolean);
        for (const name of names) if (!CORE_NAMES.test(name)) violations.push(`${file}: importa \`${name}\` do core`);
      } else if (!IMPORTS.test(from)) violations.push(`${file}: importa "${from}"`);
    }
  }
  return violations;
}

describe("campaigns-send-nothing", () => {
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
