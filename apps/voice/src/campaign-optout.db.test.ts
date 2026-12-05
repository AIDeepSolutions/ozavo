import { optOutCampaignContact, withOrg, withSystem } from "@ozavo/core";
import { afterAll, describe, expect, it } from "vitest";
import { openTestDbs } from "../../../packages/core/test/helpers";
import { checkOutboundAllowed } from "./outbound-policy";
import { createOrganization, enableRealSend } from "./testing/db";

const { app, owner } = openTestDbs();
afterAll(async () => {
  await app.close();
  await owner.close();
});

// 10/05/2030 15:00 UTC = 12:00 em São Paulo, dentro da janela padrão.
const NOON_SP = { now: () => new Date("2030-05-10T15:00:00Z") };

describe("opt-out da campanha × ligação real (RF-06)", () => {
  it("depois do opt-out pela campanha, a ligação de verdade é barrada por do_not_call", async () => {
    const org = await createOrganization(app, "Opt-out voz");
    await withSystem(app, (q) => q.exec("insert into outbound_policy (organization_id, enabled) values ($1, true)", [org]));
    await enableRealSend(app, org);
    await withOrg(app, org, (q) => q.exec("insert into funnel_contacts (organization_id, name, phone_e164, source, contact_basis, created_at) values ($1, 'Pessoa Fictícia', '+5531999990777', 'csv', 'consent', now())", [org]));
    const to = "+5531999990777";
    // Antes: liberada (a política está ligada e o número não está na lista).
    expect((await withOrg(app, org, (q) => checkOutboundAllowed(q, to, NOON_SP))).allowed).toBe(true);
    await withOrg(app, org, (q) => optOutCampaignContact(q, "(31) 99999-0777", NOON_SP.now()));
    const after = await withOrg(app, org, (q) => checkOutboundAllowed(q, to, NOON_SP));
    expect(after).toMatchObject({ allowed: false, code: "do_not_call" });
    // Número desconhecido da recepção também é barrado.
    await withOrg(app, org, (q) => optOutCampaignContact(q, "(31) 98888-0001", NOON_SP.now()));
    expect(await withOrg(app, org, (q) => checkOutboundAllowed(q, "+5531988880001", NOON_SP))).toMatchObject({ allowed: false, code: "do_not_call" });
  });
});
