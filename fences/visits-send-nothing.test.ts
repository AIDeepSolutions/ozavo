// dono: @DeskLabs-OpenSource/maintainers
// motivo: visitas e follow-up (RF-03) estão em modo teste, com dados fictícios. O lembrete, o convite
//   depois da falta e a pergunta pós-visita só existem como fila simulada. Uma mensagem ou ligação por
//   engano chega a um responsável real sem aprovação. Enquanto o modo teste valer, nenhum arquivo do
//   módulo importa o que sai da instalação, e nenhum outro (uma rotina, por exemplo) lê a fila.
// teto: confere texto de import e de chamada, não o grafo inteiro. Um nome novo de envio exportado
//   por um dos módulos permitidos passaria; a lista de nomes aceitos do core cobre isso.
// revisar em: 2027-03-05
import { describe, it, expect } from "vitest";
import { REPO_ROOT, expectClean, fixture, isSource, isTest, listFiles, read } from "./_lib";

/** Os arquivos do módulo. */
const MODULE = /(^|\/)visits(-access)?\.tsx?$|\/api\/v1\/visits\/|\/\(app\)\/visits\//;
/** Fora do módulo, só estes podem citar os dados: apagar e exportar a pedido do titular. */
const READERS = new Set(["packages/core/src/erasures.ts", "apps/panel/src/app/api/v1/privacy/export/route.ts"]);
const TOUCHES = /\b(visit_settings|school_visits|school_visit_events|school_visit_messages)\b|\b(createVisit|reportVisit|visitOverview|saveVisitSettings)\b/;

const IMPORTS = /^(zod|react|\.{1,2}\/(?:.*\/)?(?:visits(-access)?|funnel|phone|types|context|api|api-auth|kit|live|me|locales|provider|format|send-gate|real-send)|\.\.\/(?:.*\/)?i18n\/(?:pt-BR|en|es)\/visits)$/;
const CORE_NAMES = /^(Visit[A-Za-z]*|VISIT_[A-Z_]+|visit[A-Za-z]*|(create|report|save)Visit[A-Za-z]*|nextVisitStatuses|canRescheduleVisit)$/;
const OUTWARD = /\bfetch\s*\(|\bimport\s*\(|\brequire\s*\(|\.originate\s*\(|enqueueTask|recordEvent|WebhookEvent|sendMessage|XMLHttpRequest|sendBeacon|WebSocket|window\.open|mailto:|tel:|wa\.me|pg_notify|voiceRequest|\b(notifications|tasks|follow_ups|calls)\s*\(|\b(from|into|update|join)\s+(notifications|tasks|follow_ups|calls|approvals|webhook_[a-z_]+|whatsapp_[a-z_]+|collection_[a-z_]+)\b/;

const code = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

function check(root: string): string[] {
  const violations: string[] = [];
  const files = [...listFiles(root, "apps", isSource), ...listFiles(root, "packages", isSource)].filter((file) => !isTest(file));
  for (const file of files) {
    const source = code(read(root, file));
    if (!MODULE.test(file)) {
      if (!READERS.has(file) && TOUCHES.test(source)) violations.push(`${file}: lê ou aciona as visitas fora do módulo`);
      continue;
    }
    if (OUTWARD.test(source)) violations.push(`${file}: usa algo que envia, liga, enfileira ou sai da instalação`);
    for (const match of source.matchAll(/(?:import|export)\s+(?:type\s+)?(\{[^}]*\}|\*(?:\s*as\s+[\w$]+)?|[\w$]+(?:\s*,\s*(?:\{[^}]*\}|\*\s*as\s+[\w$]+))?)\s+from\s+(["'])([^"']+)\2|^import\s+(["'])([^"']+)\4/gm)) {
      const from = match[3] ?? match[5] ?? "";
      if (from === "@ozavo/core") {
        const names = (match[1] ?? "").replace(/[{}]/g, "").split(",").map((n) => n.trim().replace(/^type\s+/, "")).filter(Boolean);
        for (const name of names) if (!CORE_NAMES.test(name)) violations.push(`${file}: importa \`${name}\` do core`);
      } else if (!IMPORTS.test(from)) violations.push(`${file}: importa "${from}"`);
    }
  }
  return violations;
}

describe("visits-send-nothing", () => {
  it("o módulo de visitas não tem caminho de envio, e ninguém de fora lê a fila simulada", () => {
    expectClean(check(REPO_ROOT), "Visitas e follow-up estão em modo teste: o que seria mandado fica na fila simulada. Enviar de verdade depende de aprovação e de uma revisão desta cerca.");
  });

  it("reprova envio dentro do módulo e leitura da fila por uma rotina", () => {
    expect(check(fixture("visits-send-nothing"))).toEqual([
      "apps/panel/src/app/api/v1/visits/collection.ts: usa algo que envia, liga, enfileira ou sai da instalação",
      "apps/panel/src/app/api/v1/visits/namespace-core.ts: importa `* as core` do core",
      'apps/panel/src/app/api/v1/visits/namespace-local.ts: importa "./queue"',
      "apps/panel/src/app/api/v1/visits/sessions.ts: usa algo que envia, liga, enfileira ou sai da instalação",
      "apps/panel/src/app/api/v1/visits/single-quotes.ts: importa `sendWhatsApp` do core",

      "apps/routines/src/routines/remind.ts: lê ou aciona as visitas fora do módulo",
      "packages/core/src/visits.ts: usa algo que envia, liga, enfileira ou sai da instalação",
      'packages/core/src/visits.ts: importa "./queue"',
    ]);
  });
});
