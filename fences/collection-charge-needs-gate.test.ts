// dono: @DeskLabs-OpenSource/maintainers
// motivo: o Recupera real cobra o responsável pela escola (t949). Hoje só em sandbox e desligado, atrás
//   da chave "Recupera real" da escola e do gate jurídico. Um caminho novo que fale com o Asaas sem
//   passar por `requireCollectionReal`, ou um cliente que aceite ambiente, abre cobrança de gente real
//   sem ninguém ter confirmado o gate.
// teto: a cerca prova a forma (quem importa o cliente, que a trava vem antes da chamada, que o cliente
//   não tem produção). A ordem em tempo de execução e as três condições estão nos testes de banco.
// revisar em: 2027-06-05
import { describe, it, expect } from "vitest";
import { REPO_ROOT, expectClean, fixture, isSource, isTest, listFiles, read } from "./_lib";

const CLIENT = "packages/core/src/asaas-client.ts";
const CHARGER = "packages/core/src/collection-asaas.ts";
const code = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

function check(root: string): string[] {
  const violations: string[] = [];
  const files = [...listFiles(root, "apps", isSource), ...listFiles(root, "packages", isSource)].filter((file) => !isTest(file));
  for (const file of files) {
    const source = code(read(root, file));
    if (file === CLIENT) {
      const body = source.slice(source.indexOf("function asaasCollectionClient"));
      if (source.includes("function asaasCollectionClient") && /production|api\.asaas\.com|environment/.test(body)) violations.push(`${file}: o cliente da cobrança do Recupera só pode falar com o sandbox`);
      continue;
    }
    if (!/\basaasCollectionClient\b/.test(source)) continue;
    if (file !== CHARGER) { violations.push(`${file}: só ${CHARGER} chama o cliente da cobrança do Recupera`); continue; }
    const call = source.search(/\basaasCollectionClient\s*\(/);
    // A CHAMADA (`await requireCollectionReal(`), e não a declaração da função, que sempre vem antes.
    const gate = source.search(/\bawait\s+requireCollectionReal\s*\(/);
    if (gate === -1 || gate > call) violations.push(`${file}: chama o Asaas antes de \`requireCollectionReal\``);
  }
  return violations;
}

describe("collection-charge-needs-gate", () => {
  it("o Asaas do Recupera só é chamado atrás da chave e do gate, e só no sandbox", () => {
    expectClean(check(REPO_ROOT), "A cobrança do Recupera passa por `requireCollectionReal` (módulo ligado, chave da escola, gate jurídico vigente) antes de qualquer chamada, e o cliente não tem produção. Abrir produção é uma decisão de código e de migration.");
  });

  it("reprova cliente em outro arquivo, chamada sem a trava e cliente com produção", () => {
    expect(check(fixture("collection-charge-needs-gate"))).toEqual([
      "packages/core/src/asaas-client.ts: o cliente da cobrança do Recupera só pode falar com o sandbox",
      "packages/core/src/collection-asaas.ts: chama o Asaas antes de `requireCollectionReal`",
      "packages/core/src/outro.ts: só packages/core/src/collection-asaas.ts chama o cliente da cobrança do Recupera",
    ]);
  });
});
