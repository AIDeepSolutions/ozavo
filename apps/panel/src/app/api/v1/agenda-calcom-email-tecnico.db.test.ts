import { withOrg } from "@ozavo/core";
import { readAgendaConnector } from "@ozavo/tools/agenda";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, createOrganization, createUser, startPanel } from "../../../../test/kit";
import { GET as getSetting, PUT as putSetting } from "./settings/[key]/route";

const panel = startPanel();
let org: string;
let owner: string;

beforeAll(async () => {
  org = await createOrganization(panel.app, "agenda-calcom-email-tecnico");
  owner = (await createUser(panel.app, org, "owner")).cookie;
});
afterAll(() => panel.close());

// Chave e e-mail inventados: nenhuma conta de verdade.
const params = { key: "agenda.connector" };
const calcom = { type: "calcom", timezone: "America/Sao_Paulo", services: [{ name: "Visita", eventTypeId: 7 }] };

describe("Cal.com: e-mail técnico da empresa para reservas sem contato", () => {
  it("grava o e-mail técnico com a agenda, devolve à tela e chega ao conector", async () => {
    const saved = await call(putSetting, { method: "PUT", cookie: owner, params, body: { value: { ...calcom, apiKey: "cal_test_falsa", fallbackEmail: " Reservas@Ozavo.test " } } });
    expect(saved.status).toBe(200);
    const read = await call(getSetting, { cookie: owner, params });
    expect(read.data).toEqual({ key: params.key, value: { ...calcom, apiKey: { configured: true }, fallbackEmail: "reservas@ozavo.test" } });
    const connector = await withOrg(panel.app, org, (q) => readAgendaConnector(q));
    expect(connector).toMatchObject({ type: "calcom", fallbackEmail: "reservas@ozavo.test" });
  });

  it("campo em branco tira o e-mail técnico e mantém a chave", async () => {
    const before = await withOrg(panel.app, org, (q) => readAgendaConnector(q));
    const saved = await call(putSetting, { method: "PUT", cookie: owner, params, body: { value: calcom } });
    expect(saved.status).toBe(200);
    const after = await withOrg(panel.app, org, (q) => readAgendaConnector(q));
    expect(after?.type === "calcom" && after.fallbackEmail).toBe(undefined);
    expect(after?.type === "calcom" && before?.type === "calcom" && after.apiKeyEnc === before.apiKeyEnc).toBe(true);
  });

  it("recusa o que não é e-mail", async () => {
    const saved = await call(putSetting, { method: "PUT", cookie: owner, params, body: { value: { ...calcom, fallbackEmail: "reservas arroba ozavo" } } });
    expect(saved.status).toBe(400);
  });
});
