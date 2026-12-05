// dono: @DeskLabs-OpenSource/maintainers
// motivo: a captura de leads (RF-02) roda em modo teste, e a resposta rápida é só um item simulado.
//   Uma mensagem ou ligação para o responsável sem canal homologado e sem revisão expõe a escola e
//   a pessoa. Enquanto o modo teste valer, nenhum arquivo do módulo importa o que sai da instalação,
//   e nenhum outro (uma rotina, por exemplo) lê a fila simulada para "responder de verdade".
// teto: confere texto de import e de chamada, não o grafo inteiro. Um nome novo de envio exportado
//   por um dos módulos permitidos passaria; a lista de nomes aceitos do core cobre isso.
//   Exceção revisada (t944): `lead-confirmation.ts`, fora do módulo, é o único envio: o pedido de
//   confirmação (double opt-in) ao próprio contato, que só sai pelo portão de envio da escola.
// revisar em: 2027-03-05
import { describe, it, expect } from "vitest";
import { REPO_ROOT, expectClean, fixture, isSource, isTest, listFiles, read } from "./_lib";

/** Os arquivos do módulo: core, servidor, permissões, rotas e telas (painel e formulário público). */
const MODULE = /^packages\/core\/src\/leads\.ts$|^apps\/panel\/src\/server\/(leads|lead-intake)\.ts$|^apps\/panel\/src\/ui\/lead-access\.ts$|\/api\/v1\/(leads|forms)\/|\/\(app\)\/leads\/|^apps\/panel\/src\/app\/forms\//;
/** Fora do módulo, só estes podem citar os dados: apagar e exportar a pedido do titular. */
const READERS = new Set([
  "packages/core/src/erasures.ts",
  "apps/panel/src/app/api/v1/privacy/export/route.ts",
  // Campanhas (RF-06, t830): só lê se a captura foi processada, para provar a manifestação voluntária
  // de quem chegou por indicação. Não lê nem fecha a fila de resposta.
  "packages/core/src/campaigns.ts",
]);
const TOUCHES = /\blead_(capture_settings|captures|responses)\b|\b(captureLead|retryLeadCaptures|leadOverview|closeLeadResponse|saveLeadSettings)\b/;

const IMPORTS = /^(zod|react|node:crypto|\.{1,2}\/(?:.*\/)?(?:leads|lead-intake|lead-access|lead-confirmation|password|phone|types|with-org|context|api|api-auth|client-ip|rate-limit|kit|me|format|brand|errors|shell|locales|provider)|\.\.\/(?:.*\/)?i18n\/(?:pt-BR|en|es)\/leads)$/;
const CORE_NAMES = /^(Lead[A-Za-z]*|LEAD_[A-Z_]+|lead[A-Za-z]*|(capture|find|save|retry|close|confirm)Lead[A-Za-z]*|recordOrgEvent|withOrg)$/;
const OUTWARD = /\bfetch\s*\(|\bimport\s*\(|\brequire\s*\(|\.originate\s*\(|enqueueTask|recordEvent\b|WebhookEvent|sendMessage|voiceRequest|XMLHttpRequest|sendBeacon|WebSocket|window\.open|mailto:|tel:|wa\.me|pg_notify|\b(notifications|tasks|follow_ups|calls)\s*\(|\b(from|into|update|join)\s+(notifications|tasks|follow_ups|calls|approvals|webhook_[a-z_]+)\b/;

const code = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

function check(root: string): string[] {
  const violations: string[] = [];
  const files = [...listFiles(root, "apps", isSource), ...listFiles(root, "packages", isSource)].filter((file) => !isTest(file));
  for (const file of files) {
    const source = code(read(root, file));
    if (!MODULE.test(file)) {
      if (!READERS.has(file) && TOUCHES.test(source)) violations.push(`${file}: lê ou aciona a captura de leads fora do módulo`);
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

describe("leads-send-nothing", () => {
  it("a captura de leads não tem caminho de envio, e ninguém de fora lê a fila simulada", () => {
    expectClean(check(REPO_ROOT), "A resposta rápida do RF-02 é só simulada. Enviar ou ligar depende de canal homologado, de sair do modo teste e de uma revisão desta cerca.");
  });

  it("reprova envio dentro do módulo e leitura da fila por uma rotina", () => {
    expect(check(fixture("leads-send-nothing"))).toEqual([
      "apps/routines/src/routines/speed_to_lead.ts: lê ou aciona a captura de leads fora do módulo",
      "packages/core/src/leads.ts: usa algo que envia, liga, enfileira ou sai da instalação",
      'packages/core/src/leads.ts: importa "./queue"',
    ]);
  });
});
