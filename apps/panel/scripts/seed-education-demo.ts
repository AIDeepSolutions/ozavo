// Não carrega .env, não cria usuário, não conecta agenda nem ativa linha/agente.
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { createDb, systemClock, withOrg } from "@ozavo/core";
import { z } from "zod";
import { EDUCATION_DEMO_NAME, seedEducationDemo, validateEducationDemoTarget } from "../src/server/education-demo";

const { values } = parseArgs({ options: {
  "local-demo": { type: "boolean" }, "demo-target": { type: "boolean" },
  organization: { type: "string" }, "source-agent": { type: "string" },
  "demo-email": { type: "string", multiple: true }, undo: { type: "boolean" },
} });
const organizationId = values.organization ?? "";
const databaseUrl = process.env.DATABASE_URL ?? "";
const existingDemo = values["demo-target"] === true;
if (existingDemo && (values["local-demo"] || values["demo-email"]?.length !== 2 || !z.uuid().safeParse(values["source-agent"]).success)) {
  throw new Error("--demo-target exige dois --demo-email e --source-agent (UUID) da empresa já existente.");
}
validateEducationDemoTarget(databaseUrl, organizationId, values["local-demo"] === true || existingDemo, existingDemo);
const text = await readFile(new URL("../../../examples/education/colegio-exemplo.md", import.meta.url), "utf8");
const db = createDb(databaseUrl);
try {
  const result = await withOrg(db, organizationId, async q => {
    if (values.undo) {
      const emails = values["demo-email"] ?? ["demo@ozavo.test"];
      const users = await q.many("select id from users where email = any($1::text[]) and disabled_at is null and role in ('owner', 'admin')", [emails]);
      if (new Set(emails).size !== emails.length || users.length !== emails.length) throw new Error("Usuários da demonstração não conferem.");
      const count = await q.exec("update agents set enabled = false where name = $1", [EDUCATION_DEMO_NAME]);
      return `Volta funcional: ${count} agente(s) desativado(s); dados e histórico preservados.`;
    }
    const seeded = await seedEducationDemo(q, text, systemClock.now(), { expectedEmails: values["demo-email"], sourceAgentId: values["source-agent"] });
    return `Demonstração fictícia preparada: agente ${seeded.agentId}; base ${seeded.sourceId}. Confira no painel antes de ativar; criação nasce desativada.`;
  });
  process.stdout.write(`${result}\n`);
} finally {
  await db.close();
}
