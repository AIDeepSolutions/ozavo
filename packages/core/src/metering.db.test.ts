import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recordMessageUsage, reachedMessageThresholds } from "./metering";
import { setPlanSubscription } from "./plans";
import { createOrganization, openTestDbs } from "../test/helpers";
import { withOrg } from "./with-org";

const { app, owner } = openTestDbs();
let org: string;
let other: string;
const at = new Date("2030-06-15T15:00:00Z");

beforeAll(async () => {
  org = await createOrganization(app, "message metering");
  other = await createOrganization(app, "message metering other");
  await withOrg(app, org, (q) => setPlanSubscription(q, { plan: "essencial", overageRule: "pause_outbound", overagePriceCentsPerMinute: 0 }, at, "2030-06-01"));
});
afterAll(async () => { await app.close(); await owner.close(); });

describe("message plan metering", () => {
  it("records text and sends once per cycle and creates 80/100 alerts", async () => {
    expect(reachedMessageThresholds(200, 250)).toEqual([80]);
    expect(reachedMessageThresholds(250, 250)).toEqual([80, 100]);
    const usage = await withOrg(app, org, (q) => recordMessageUsage(q, at, { textCredits: 250, sends: 750 }));
    expect(usage).toMatchObject({ textCredits: 250, sends: 750, includedTextCredits: 250, includedSends: 750 });
    expect(await withOrg(app, org, (q) => q.many("select metric, threshold from plan_message_usage_alerts order by metric, threshold"))).toEqual([
      { metric: "sends", threshold: 80 }, { metric: "sends", threshold: 100 }, { metric: "text_credits", threshold: 80 }, { metric: "text_credits", threshold: 100 },
    ]);
  });

  it("is isolated by organization RLS", async () => {
    expect(await withOrg(app, other, (q) => q.many("select * from plan_message_usage"))).toEqual([]);
    expect(await withOrg(app, other, (q) => q.many("select * from plan_message_usage_alerts"))).toEqual([]);
  });
});
