// dono: @DeskLabs-OpenSource/maintainers
// motivo: a guarda do modo suporte (dado pessoal e envio real recusados, ação registrada antes de rodar)
//   morava só em `handle`, e a gravação da chamada e o SSE pegavam sessão sem `handle` e escapavam
//   (achados A1 e A2 da revisão t952). Hoje ela mora em `requireSession`, e quem chama `findSession`
//   direto (que só acha a sessão, sem guarda) precisa estar nesta lista, com o motivo de não precisar.
// teto: lê o texto do código. Chamar `findSession` por outro nome, ou pegar o cookie e consultar `sessions`
//   à mão, não é visto: `sessions` fora de `context.ts` é assunto da cerca de acesso ao banco.
// revisar em: 2027-06-05
import { describe, it, expect } from "vitest";
import { REPO_ROOT, expectClean, fixture, isSource, isTest, listFiles, read } from "./_lib";

const CONTEXT = "apps/panel/src/server/context.ts";

/** Quem pode chamar `findSession` sem passar pela guarda do suporte, e por quê. */
export const FIND_SESSION_ALLOWLIST: Readonly<Record<string, string>> = {
  "apps/panel/src/app/(app)/layout.tsx": "página: só decide o menu e o redirecionamento; os dados vêm da API, que passa pela guarda",
  "apps/panel/src/app/(app)/platform/simulator/page.tsx": "página: confere o papel de plataforma, que a sessão de suporte não tem; os dados vêm da API",
  "apps/panel/src/app/api/v1/support/exit/route.ts": "lê o cookie GUARDADO da plataforma (não a sessão de suporte) para devolvê-la; a rota passa por `handle`",
  "apps/panel/src/app/api/v1/system/health/route.ts": "pública: só devolve linhas de saúde, nenhum dado pessoal; a sessão só escolhe o escopo",
  "apps/panel/src/app/api/v1/connectors/google/callback/route.ts": "volta do OAuth: o início do OAuth é negado ao suporte, então a volta não fecha",
};

const code = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

function check(root: string): string[] {
  const violations: string[] = [];
  const context = code(read(root, CONTEXT));
  const start = context.indexOf("function requireSession");
  const body = start === -1 ? "" : context.slice(start, context.indexOf("\n}\n", start));
  if (!/\bguardSupport\s*\(/.test(body)) violations.push(`${CONTEXT}: \`requireSession\` não chama \`guardSupport\`: rota fora de \`handle\` escapa da guarda do suporte`);
  for (const file of listFiles(root, "apps/panel/src", (f) => isSource(f) && !isTest(f) && f !== CONTEXT)) {
    if (/\bfindSession\s*\(/.test(code(read(root, file))) && !(file in FIND_SESSION_ALLOWLIST)) {
      violations.push(`${file}: chama \`findSession\` sem guarda; use \`requireSession\` ou liste o arquivo em FIND_SESSION_ALLOWLIST com o motivo`);
    }
  }
  return violations;
}

describe("session-callers-are-guarded", () => {
  it("toda rota que pega sessão passa pela guarda do suporte", () => {
    expectClean(check(REPO_ROOT), "A guarda do modo suporte mora em `requireSession`. `findSession` só acha a sessão: arquivo novo que o chame entra em FIND_SESSION_ALLOWLIST com o motivo, ou usa `requireSession`.");
  });

  it("a lista de permissão não guarda arquivo que já não chama findSession", () => {
    const stale = Object.keys(FIND_SESSION_ALLOWLIST).filter((file) => !/\bfindSession\s*\(/.test(code(read(REPO_ROOT, file))));
    expect(stale).toEqual([]);
  });

  it("reprova requireSession sem guarda e findSession fora da lista", () => {
    expect(check(fixture("session-callers-are-guarded"))).toEqual([
      "apps/panel/src/server/context.ts: `requireSession` não chama `guardSupport`: rota fora de `handle` escapa da guarda do suporte",
      "apps/panel/src/app/api/v1/novo/route.ts: chama `findSession` sem guarda; use `requireSession` ou liste o arquivo em FIND_SESSION_ALLOWLIST com o motivo",
    ]);
  });
});
