import { afterAll, describe, expect, it } from "vitest";
import { getTelephonyAllocation } from "../src/telephony-allocation";
import { recordTelephonyCost } from "../src/telephony-cost";
import { getFinopsSummary } from "../src/finops";
import { withOrg } from "../src/with-org";
import { createOrganization, openTestDbs } from "./helpers";

const { app, owner } = openTestDbs();
afterAll(async () => { await app.close(); await owner.close(); });
const at = new Date("2032-02-10T12:00:00Z");

describe("mensalidade por número rateada por chamada", () => {
  it("padrão variável zero, 2 números e 2 chamadas: rateia só o número usado, sem duplicar o total mensal", async () => {
    const org = await createOrganization(app, "rateio mensal");
    await withOrg(app, org, async (q) => {
      const trunk = await q.one<{ id: string }>("insert into trunks (organization_id, name, host, auth_mode, caller_id_e164, monthly_fee_brl) values ($1, 'Teste', 'sip.example.test', 'ip', '+5531900000010', 10.99) returning id", [org]);
      await q.exec("insert into phone_numbers (organization_id, trunk_id, e164) values ($1, $2, '+5531900000001'), ($1, $2, '+5531900000002')", [org, trunk!.id]);
      const create = async (date: Date, channel = "phone") => {
        const call = await q.one<{ id: string }>("insert into calls (organization_id, direction, channel, status, from_e164, to_e164, started_at, answered_at, ended_at) values ($1, 'inbound', $2, 'completed', '+5531900000099', '+5531900000001', $3, $3, $4) returning id", [org, channel, date, new Date(date.getTime() + 31_000)]);
        await recordTelephonyCost(q, call!.id);
        return call!.id;
      };
      const first = await create(at);
      expect(await getTelephonyAllocation(q, first, at)).toMatchObject({ monthlyShareCents: 1099, calls: 1, provisional: true });
      const second = await create(at);
      await create(at, "web"); // não aumenta o divisor
      await create(new Date("2032-01-31T23:59:00Z")); // outro mês UTC
      const firstShare = await getTelephonyAllocation(q, first, at);
      const secondShare = await getTelephonyAllocation(q, second, at);
      expect(firstShare).toMatchObject({ calls: 2, provisional: true });
      expect([firstShare.monthlyShareCents, secondShare.monthlyShareCents].sort()).toEqual([549, 550]);
      expect((firstShare.monthlyShareCents ?? 0) + (secondShare.monthlyShareCents ?? 0)).toBe(1099);
      expect(await getTelephonyAllocation(q, second, new Date("2032-03-01T00:00:00Z"))).toMatchObject({ monthlyShareCents: secondShare.monthlyShareCents, calls: 2, provisional: false });
      // Só telefonia variável é persistida na chamada; a mensalidade entra uma única vez no mês.
      expect(await q.one("select telephony_cost_cents::float as cost from calls where id = $1", [first])).toEqual({ cost: 0 });
      const month = await getFinopsSummary(q, at);
      expect(month.telephony).toMatchObject({ monthlyFeesBrlCents: 2198, recordedBrlCents: 0 });
      // O número sem uso continua custando a mensalidade; mês sem chamadas também.
      expect((await getFinopsSummary(q, new Date("2032-04-10T12:00:00Z")))).toMatchObject({ answeredCalls: 0, telephony: { monthlyFeesBrlCents: 2198 } });
      await q.exec("update phone_numbers set monthly_fee_brl = 20 where e164 = '+5531900000001'");
      expect(await getTelephonyAllocation(q, first, at)).toMatchObject({ monthlyShareCents: 1000 });
      await q.exec("update phone_numbers set monthly_fee_brl = null");
      await q.exec("update trunks set monthly_fee_brl = null");
      expect(await getTelephonyAllocation(q, first, at)).toMatchObject({ monthlyShareCents: null });
      expect((await getFinopsSummary(q, at)).telephony.monthlyFeesBrlCents).toBeNull();
    });
  });
});
