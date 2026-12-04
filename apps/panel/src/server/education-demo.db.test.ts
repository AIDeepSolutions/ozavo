import { readFile } from "node:fs/promises";
import { afterAll, describe, expect, it } from "vitest";
import { getAgentKnowledge, loadKnowledgeDocuments, withOrg } from "@ozavo/core";
import { createOrganization, openTestDbs } from "../../../../packages/core/test/helpers";
import { seedEducationDemo } from "./education-demo";

const { app, owner } = openTestDbs();
afterAll(async () => { await app.close(); await owner.close(); });
const now = new Date("2026-12-04T03:00:00Z");
const text = await readFile(new URL("../../../../examples/education/colegio-exemplo.md", import.meta.url), "utf8");

describe("seed fictício de educação", () => {
  it("duas execuções e concorrência preservam IDs, uma base pronta e isolamento", async () => {
    const org = await createOrganization(app, "t765 demo");
    const email = `demo-${org}@ozavo.test`;
    await withOrg(app, org, q => q.exec("insert into users (organization_id, email, name, password_hash, role) values ($1, $2, 'Demo fictícia', 'not-a-login', 'owner')", [org, email]));
    const run = () => withOrg(app, org, q => seedEducationDemo(q, text, now, { expectedEmails: [email] }));
    const first = await run();
    expect(await run()).toEqual(first);
    expect(await Promise.all([run(), run()])).toEqual([first, first]);
    await withOrg(app, org, async q => {
      expect(await q.one("select count(*)::int as n from agents")).toEqual({ n: 1 });
      expect(await q.one("select count(*)::int as n from knowledge_versions")).toEqual({ n: 1 });
      expect(await q.one("select engine, enabled from agents where id = $1", [first.agentId])).toEqual({ engine: "simulated", enabled: false });
      expect(await getAgentKnowledge(q, first.agentId)).toMatchObject({ mode: "full", only: true, sources: [{ id: first.sourceId }] });
      expect((await loadKnowledgeDocuments(q, [first.sourceId]))[0]?.text).toContain("BASE FICTÍCIA");
    });
    const other = await createOrganization(app, "t765 isolada");
    await withOrg(app, other, async q => {
      expect(await q.one("select id from agents where id = $1", [first.agentId])).toBeNull();
      expect(await q.one("select id from knowledge_sources where id = $1", [first.sourceId])).toBeNull();
    });
    await expect(withOrg(app, other, q => seedEducationDemo(q, text, now))).rejects.toThrow("usuários de demonstração");
  });
  it("copia a configuração do agente existente sem criar usuários, ativar linha ou mudar a origem", async () => {
    const org = await createOrganization(app, "t765 demo existente");
    const emails = [`owner-${org}@ozavo.test`, `admin-${org}@ozavo.test`];
    const source = await withOrg(app, org, async q => {
      for (const [index, role] of ["owner", "admin"].entries()) await q.exec("insert into users (organization_id, email, name, password_hash, role) values ($1, $2, 'Fictício', 'not-a-login', $3)", [org, emails[index], role]);
      return q.one<{ id: string }>("insert into agents (organization_id, name, instructions, greeting, engine, voice_id, llm_profile, enabled) values ($1, 'Origem fictícia', 'Origem', 'Olá', 'gemini-live', 'voice-demo', 'b', true) returning id", [org]);
    });
    if (!source) throw new Error("fixture");
    const result = await withOrg(app, org, q => seedEducationDemo(q, text, now, { expectedEmails: emails, sourceAgentId: source.id }));
    await withOrg(app, org, async q => {
      expect(await q.one("select engine, voice_id, llm_profile, enabled from agents where id = $1", [result.agentId])).toEqual({ engine: "gemini-live", voice_id: "voice-demo", llm_profile: "b", enabled: false });
      expect(await q.one("select count(*)::int as n from users")).toEqual({ n: 2 });
      expect(await q.one("select count(*)::int as n from phone_numbers")).toEqual({ n: 0 });
      expect(await q.one("select instructions, enabled from agents where id = $1", [source.id])).toEqual({ instructions: "Origem", enabled: true });
    });
  });

});
