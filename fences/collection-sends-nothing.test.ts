// dono: @DeskLabs-OpenSource/maintainers
// motivo: a cobrança é demonstração com dados de teste, sem aprovação jurídica e de privacidade. Um
//   envio, ligação ou cobrança por engano expõe dívida a quem não devia. Enquanto o gate não passar,
//   nenhum arquivo do módulo importa o que sai da instalação, e nenhum outro lê os dados dele.
// teto: confere texto de import e de chamada, não o grafo inteiro. Um nome novo de envio exportado
//   por um dos módulos permitidos passaria; a lista de nomes aceitos do core cobre isso.
//   t949: o Recupera real (collection-asaas.ts e o webhook) entra no módulo com exceção NOMEADA: só ele
//   importa o cliente do Asaas (sandbox), e a cerca `collection-charge-needs-gate` cobra a chave e o gate.
//   Nenhum arquivo do módulo importa envio de mensagem, ligação ou fila.
// revisar em: 2027-03-04
import { describe, it, expect } from "vitest";
import { REPO_ROOT, expectClean, fixture, isSource, isTest, listFiles, read } from "./_lib";

/** Os arquivos do módulo: o que é novo aqui entra pela primeira expressão. */
const MODULE = /(^|\/)collection(-rules|-access|-asaas)?\.tsx?$|\/api\/v1\/collection\/|\/api\/v1\/webhooks\/asaas-recupera\/|\/\(app\)\/collection\//;
/** Fora do módulo, só estes podem citar os dados: apagar e exportar a pedido do titular, e o índice. */
const READERS = new Set(["packages/core/src/erasures.ts", "apps/panel/src/app/api/v1/privacy/export/route.ts"]);
const TOUCHES = /\bcollection_(settings|imports|debts|events|tasks|charges|real_settings|asaas_events)\b|\b(previewCollectionPlan|collectionOverview|previewCollectionImport|confirmCollectionImport|recordCollectionAction)\b/;

const IMPORTS = /^(zod|react|\.{1,2}\/(?:.*\/)?(?:collection(-rules|-access|-link)?|funnel|phone|types|context|api|kit|live|me|locales|provider)|\.\.\/(?:.*\/)?i18n\/(?:pt-BR|en|es)\/collection)$/;
const CORE_NAMES = /^(Collection[A-Za-z]*|COLLECTION_[A-Z_]+|collection[A-Za-z]*|(save|preview|confirm|record|close|generate|handle)Collection[A-Za-z]*)$/;
/** A única exceção de import: o arquivo do Recupera real fala com o Asaas (sandbox), grava evento e decifra segredo. */
const ASAAS_FILE = /(^|\/)collection-asaas\.ts$/;
const ASAAS_IMPORTS = /^(node:crypto|\.\/(asaas-client|events|secrets|with-org))$/;
const OUTWARD = /\bfetch\s*\(|\bimport\s*\(|\brequire\s*\(|\.originate\s*\(|enqueueTask|recordEvent|WebhookEvent|sendMessage|XMLHttpRequest|sendBeacon|WebSocket|window\.open|mailto:|tel:|wa\.me|pg_notify|\b(notifications|tasks|follow_ups|calls)\s*\(|\b(from|into|update|join)\s+(notifications|tasks|follow_ups|calls|approvals|webhook_[a-z_]+)\b/;

const code = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

function check(root: string): string[] {
  const violations: string[] = [];
  const files = [...listFiles(root, "apps", isSource), ...listFiles(root, "packages", isSource)].filter((file) => !isTest(file));
  for (const file of files) {
    const source = code(read(root, file));
    if (!MODULE.test(file)) {
      if (!READERS.has(file) && TOUCHES.test(source)) violations.push(`${file}: lê ou aciona a cobrança fora do módulo`);
      continue;
    }
    if (OUTWARD.test(source)) violations.push(`${file}: usa algo que envia, liga, enfileira ou sai da instalação`);
    for (const match of source.matchAll(/(?:import|export)\s+(?:type\s+)?(\{[^}]*\}|[\w*]+(?:\s*,\s*\{[^}]*\})?)\s+from\s+"([^"]+)"|^import\s+"([^"]+)"/gm)) {
      const from = match[2] ?? match[3] ?? "";
      if (from === "@ozavo/core") {
        const names = (match[1] ?? "").replace(/[{}]/g, "").split(",").map((n) => n.trim().replace(/^type\s+/, "")).filter(Boolean);
        for (const name of names) if (!CORE_NAMES.test(name)) violations.push(`${file}: importa \`${name}\` do core`);
      } else if (!IMPORTS.test(from) && !(ASAAS_FILE.test(file) && ASAAS_IMPORTS.test(from))) violations.push(`${file}: importa "${from}"`);
    }
  }
  return violations;
}

describe("collection-sends-nothing", () => {
  it("o módulo de cobrança não tem caminho de envio, e ninguém de fora lê os dados dele", () => {
    expectClean(check(REPO_ROOT), "A cobrança só mostra prévia e registra o que uma pessoa fez. Enviar, ligar ou cobrar depende do gate jurídico e de privacidade e de uma revisão desta cerca.");
  });

  it("reprova envio dentro do módulo e leitura dos débitos por uma rotina", () => {
    expect(check(fixture("collection-sends-nothing"))).toEqual([
      "apps/routines/src/routines/dun.ts: lê ou aciona a cobrança fora do módulo",
      'packages/core/src/collection-asaas.ts: importa "./send-gate"',
      "packages/core/src/collection.ts: usa algo que envia, liga, enfileira ou sai da instalação",
      'packages/core/src/collection.ts: importa "./queue"',
    ]);
  });
});
