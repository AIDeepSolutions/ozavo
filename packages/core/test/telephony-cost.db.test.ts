import { afterAll, describe, expect, it } from "vitest";
import { recordTelephonyCost } from "../src/telephony-cost";
import { withOrg } from "../src/with-org";
import { createOrganization, openTestDbs } from "./helpers";

const { app, owner } = openTestDbs();
afterAll(async () => { await app.close(); await owner.close(); });
const at = new Date("2030-05-10T12:00:00Z");

describe("telefonia usa o tronco da chamada", () => {
  it.each([
    ["outbound", "+5531900000010", "30_6", 36, 30],
    ["outbound", "+5531900000001", "30_6", 36, 30],
    ["inbound", "+5531900000010", "6_6", 36, 30],
  ] as const)("%s caller ID %s: regra %s", async (direction, callerId, rounding, billed, cents) => {
    const org = await createOrganization(app, "custo tronco");
    await withOrg(app, org, async (q) => {
      const trunk = await q.one<{ id: string }>("insert into trunks (organization_id, name, host, auth_mode, caller_id_e164, telephony_brl_per_minute, telephony_rounding) values ($1, 'Teste', 'sip.example.test', 'ip', $2, 0.5, $3) returning id", [org, callerId, rounding]);
      await q.exec("insert into phone_numbers (organization_id, trunk_id, e164) values ($1, $2, '+5531900000001')", [org, trunk!.id]);
      const call = await q.one<{ id: string }>("insert into calls (organization_id, direction, channel, status, from_e164, to_e164, started_at, answered_at, ended_at) values ($1, $2, 'phone', 'completed', $3, $4, $5, $5, $6) returning id", [org, direction, direction === "outbound" ? callerId : "+5531900000099", direction === "inbound" ? "+5531900000001" : "+5531900000099", at, new Date(at.getTime() + 31_000)]);
      await recordTelephonyCost(q, call!.id);
      expect(await q.one("select telephony_number_e164 as number, telephony_cost_cents::float as cents, telephony_billed_seconds as billed, telephony_rounding as rounding from calls where id = $1", [call!.id])).toEqual({ cents, billed, rounding, number: "+5531900000001" });
    });
  });
});
