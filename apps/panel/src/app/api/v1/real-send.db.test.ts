import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrg } from "@ozavo/core";
import { call, createOrganization, createUser, startPanel } from "../../../../test/kit";
import { GET, PUT } from "./real-send/route";

const panel = startPanel();
let org: string;
let owner: string;
let manager: string;
let operator: string;

beforeAll(async () => {
  org = await createOrganization(panel.app, "Real send settings school");
  owner = (await createUser(panel.app, org, "owner")).cookie;
  manager = (await createUser(panel.app, org, "manager")).cookie;
  operator = (await createUser(panel.app, org, "operator")).cookie;
});
afterAll(() => panel.close());

describe("real send settings", () => {
  it("starts disabled, blocks unauthorized roles, and records the authorized actor", async () => {
    expect((await call(GET, { cookie: owner })).data).toEqual({ enabled: false, updatedAt: null, updatedBy: null });
    expect((await call(PUT, { method: "PUT", cookie: manager, body: { enabled: true } })).status).toBe(403);
    expect((await call(PUT, { method: "PUT", cookie: operator, body: { enabled: true } })).status).toBe(403);
    expect((await call(PUT, { method: "PUT", cookie: owner, body: { enabled: true } })).data).toMatchObject({ enabled: true });
    expect(await withOrg(panel.app, org, (q) => q.one<{ kind: string; actor: string; enabled: boolean }>(
      "select kind, actor_user_id as actor, payload->>'enabled' = 'true' as enabled from organization_events where kind = 'real_send_changed' order by at desc limit 1",
    ))).toMatchObject({ kind: "real_send_changed", actor: expect.any(String), enabled: true });
  });
});
