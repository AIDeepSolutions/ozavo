import { withOrg } from "@ozavo/core";
import { afterAll, expect, it } from "vitest";
import { call, createOrganization, createUser, startPanel } from "../../../../test/kit";
import { PUT as putLegal } from "./privacy/legal-basis/route";
import { PUT as putPersonal } from "./privacy/personal-data-retention/route";
import { PUT as putSetting } from "./settings/[key]/route";
import { GET } from "./privacy/route";

const panel = startPanel();
afterAll(() => panel.close());

it("expõe os padrões explícitos da política de uma empresa sem alterar os prazos existentes", async () => {
  const org = await createOrganization(panel.app, "LGPD defaults");
  const owner = await createUser(panel.app, org, "owner", null);
  const result = await call(GET, { cookie: owner.cookie });
  expect(result.data).toMatchObject({
    retentionDays: null,
    defaultTranscriptDays: null,
    personalDataRetentionDays: null,
    defaultPersonalDataDays: null,
    legalBasis: "",
    notesRetention: { days: 90 },
  });
  expect(await withOrg(panel.app, org, q => q.many("select key from settings"))).toEqual([]);
});


it("registra a declaração literal sem julgar a base e isola leitura/escrita por organização", async () => {
  const org = await createOrganization(panel.app, "LGPD company");
  const other = await createOrganization(panel.app, "LGPD other");
  const owner = await createUser(panel.app, org, "owner", null);
  const admin = await createUser(panel.app, org, "admin", null);
  const operator = await createUser(panel.app, org, "operator", null);
  const foreign = await createUser(panel.app, other, "owner", null);
  expect((await call(GET, { cookie: operator.cookie })).status).toBe(403);
  expect((await call(putLegal, { method: "PUT", cookie: operator.cookie, body: { declaration: "texto" } })).status).toBe(403);
  const declaration = "Art. 7º: base declarada pelo controlador, a revisar internamente";
  expect((await call(putLegal, { method: "PUT", cookie: admin.cookie, body: { declaration } })).data).toEqual({ declaration });
  expect((await call(GET, { cookie: owner.cookie })).data).toMatchObject({ legalBasis: declaration });
  expect((await call(GET, { cookie: foreign.cookie })).data).toMatchObject({ legalBasis: "" });
  for (const value of [null, 7, "a".repeat(501)]) expect((await call(putLegal, { method: "PUT", cookie: owner.cookie, body: { declaration: value } })).status).toBe(400);
  expect((await call(putLegal, { method: "PUT", cookie: owner.cookie, body: { declaration, organizationId: other } })).status).toBe(400);
  const history = await withOrg(panel.app, org, q => q.many<{ payload: unknown; actor_user_id: string }>("select payload, actor_user_id from organization_events where kind = 'legal_basis_declared'"));
  expect(history).toEqual([{ payload: { declared: true }, actor_user_id: admin.id }]);
  expect((await call(putLegal, { method: "PUT", cookie: owner.cookie, body: { declaration: "" } })).data).toEqual({ declaration: "" });
});

it("configura e desativa expurgo pessoal, valida limites, mantém uma corrente e bloqueia o atalho genérico", async () => {
  const org = await createOrganization(panel.app, "LGPD retention");
  const other = await createOrganization(panel.app, "LGPD foreign retention");
  const owner = await createUser(panel.app, org, "owner", null);
  const operator = await createUser(panel.app, org, "operator", null);
  const foreign = await createUser(panel.app, other, "owner", null);
  expect((await call(putPersonal, { method: "PUT", cookie: operator.cookie, body: { days: 30 } })).status).toBe(403);
  for (const days of [29, 3651, 30.5, "30"]) expect((await call(putPersonal, { method: "PUT", cookie: owner.cookie, body: { days } })).status).toBe(400);
  for (const days of [90, 30, 30]) expect((await call(putPersonal, { method: "PUT", cookie: owner.cookie, body: { days } })).data).toEqual({ days });
  expect((await call(GET, { cookie: owner.cookie })).data).toMatchObject({ personalDataRetentionDays: 30 });
  expect((await call(GET, { cookie: foreign.cookie })).data).toMatchObject({ personalDataRetentionDays: null });
  expect(await withOrg(panel.app, org, q => q.many("select kind from tasks where kind = 'purge_personal_data' and status = 'queued'"))).toEqual([{ kind: "purge_personal_data" }]);
  expect((await call(putPersonal, { method: "PUT", cookie: owner.cookie, body: { days: null } })).data).toEqual({ days: null });
  for (const key of ["privacy.personal_data_retention_days", "privacy.declared_legal_basis"]) {
    expect((await call(putSetting, { method: "PUT", cookie: owner.cookie, params: { key }, body: { value: 1 } })).status).toBe(400);
  }
  expect(await withOrg(panel.app, other, q => q.many("select key from settings"))).toEqual([]);
});
