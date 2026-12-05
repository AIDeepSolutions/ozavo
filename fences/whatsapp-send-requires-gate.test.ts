// dono: @DeskLabs-OpenSource/maintainers
// motivo: o WAHA e o webhook mandavam mensagem para quem tinha feito opt-out (R1 do t832). Opt-out,
//   lista de não contatar e horário local moram todos em `checkSendAllowed`, e `sendWhatsApp` só
//   envia com o passe dele; um caminho novo que fale direto com o WAHA (`sendViaWaha`,
//   `wahaSendText`, `/api/sendText`) ou com o conector HTTP pula o portão sem ninguém notar.
// teto: a cerca prova que quem chama `sendWhatsApp` também cita `checkSendAllowed`, e que o envio
//   cru só existe nos conectores. O passe exigido em tempo de execução cobre a ordem e o destino.
// revisar em: 2027-06-04
import { describe, it, expect } from "vitest";
import { REPO_ROOT, expectClean, fixture, isSource, isTest, listFiles, read } from "./_lib";

/** Únicos arquivos que falam com o WhatsApp sem passe: os próprios conectores, abaixo de `sendWhatsApp`. */
const RAW_SENDERS = new Set(["packages/tools/src/connectors/whatsapp.ts", "packages/tools/src/connectors/waha.ts", "packages/tools/src/connectors/deskcomm.ts"]);
const RAW_SEND = /\b(?:sendViaWaha|wahaSendText|sendViaDeskcomm|sendViaWebhook)\s*\(|\/api\/send(?:Text|Image|File|Voice|Video|Buttons|List|Seen)?\b/;
const SENDS = /\bsendWhatsApp\s*\(/;
const CHECKS_GATE = /\bcheckSendAllowed\b/;
const DEFINITION = "packages/tools/src/connectors/whatsapp.ts";

/** Sem comentários: a documentação cita os nomes e não envia nada. O guarda `[^:"']` protege `https://`. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'])\/\/.*$/gm, "$1");
}

function check(root: string): string[] {
  const violations: string[] = [];
  const files = [...listFiles(root, "apps", isSource), ...listFiles(root, "packages", isSource)].filter((file) => !isTest(file));
  for (const file of files) {
    const source = code(read(root, file));
    if (!RAW_SENDERS.has(file) && RAW_SEND.test(source)) violations.push(`${file}: envia WhatsApp sem passar por \`sendWhatsApp\``);
    if (file !== DEFINITION && SENDS.test(source) && !CHECKS_GATE.test(source)) violations.push(`${file}: chama \`sendWhatsApp\` sem \`checkSendAllowed\``);
  }
  const definition = files.includes(DEFINITION) ? code(read(root, DEFINITION)) : "";
  if (definition && !/\bassertSendPermit\s*\(/.test(definition)) violations.push(`${DEFINITION}: \`sendWhatsApp\` não confere o passe com \`assertSendPermit\``);
  return violations;
}

describe("whatsapp-send-requires-gate", () => {
  it("nenhum envio de WhatsApp sai sem o portão checkSendAllowed", () => {
    expectClean(
      check(REPO_ROOT),
      "Envie por `sendWhatsApp` com o passe de `checkSendAllowed` (packages/core/src/send-gate.ts), obtido para o mesmo destino. Recusa não envia: registre o código do motivo, sem o telefone inteiro nem o texto.",
    );
  });

  it("reprova envio cru e envio sem portão, e aceita o caminho que confere", () => {
    expect(check(fixture("whatsapp-send-requires-gate"))).toEqual([
      "apps/routines/src/leak.ts: chama `sendWhatsApp` sem `checkSendAllowed`",
      "apps/routines/src/raw.ts: envia WhatsApp sem passar por `sendWhatsApp`",
      "packages/tools/src/connectors/whatsapp.ts: `sendWhatsApp` não confere o passe com `assertSendPermit`",
    ]);
  });
});
