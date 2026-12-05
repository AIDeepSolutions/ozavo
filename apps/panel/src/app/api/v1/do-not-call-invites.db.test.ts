import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrg } from "@ozavo/core";
import { call, createOrganization, createUser, startPanel } from "../../../../test/kit";
import { POST as addNumbers } from "./do-not-call/route";
import { POST as launch } from "./surveys/[id]/launch/route";
import { POST as create, PUT as settings } from "./surveys/route";

const panel = startPanel();
let org: string; let owner: string;
const PHONES = ["+5531999991101", "+5531999991102"];
const SURVEY = { name: "Satisfação de dezembro", questions: [{ id: "nps", kind: "scale", prompt: "Como você avalia a escola, de 1 a 5?", role: "satisfaction" }] };

beforeAll(async () => {
  org = await createOrganization(panel.app, "DNC invites school");
  owner = (await createUser(panel.app, org, "owner")).cookie;
  await withOrg(panel.app, org, async (q) => {
    for (const phone of PHONES) {
      const contact = await q.one<{ id: string }>("insert into funnel_contacts (organization_id, name, phone_e164, source, contact_basis, created_at) values ($1,'Responsável Fictício',$2,'csv','consent',$3) returning id", [org, phone, panel.clock.at]);
      await q.exec("insert into funnel_opportunities (organization_id, contact_id, stage, source, created_at, updated_at) values ($1,$2,'enrolled','csv',$3,$3)", [org, contact!.id, panel.clock.at]);
    }
  });
});
afterAll(() => panel.close());

describe("do-not-call registration cancels queued survey invites (t927 B2)", () => {
  it("takes the number out of the invite queue at once, and leaves the others queued", async () => {
    await call(settings, { method: "PUT", cookie: owner, body: { enabled: true } });
    const survey = (await call(create, { method: "POST", cookie: owner, body: SURVEY })).data as { id: string };
    expect((await call(launch, { method: "POST", cookie: owner, params: { id: survey.id }, body: {} })).status).toBe(200);
    const status = () => withOrg(panel.app, org, (q) => q.many<{ phone: string; status: string; skip: string | null }>(
      "select c.phone_e164 as phone, i.status, i.skip_reason as skip from survey_invites i join funnel_contacts c on c.id = i.contact_id order by c.phone_e164"));
    expect((await status()).map((r) => r.status)).toEqual(["queued", "queued"]);
    expect((await call(addNumbers, { method: "POST", cookie: owner, body: { numbers: [PHONES[0]!], reason: "pediu" } })).status).toBe(200);
    expect(await status()).toEqual([
      { phone: PHONES[0], status: "skipped", skip: "do_not_call" },
      { phone: PHONES[1], status: "queued", skip: null },
    ]);
  });
});
