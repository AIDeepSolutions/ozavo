import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createOrganization, openTestDbs } from "../test/helpers";
import { setPlanSubscription } from "./plans";
import { setPlatformSchoolPlanPrice } from "./platform-tenants";
import { withOrg, withSystem } from "./with-org";

/** A escola contrata sem informar valor: vale o preço que a plataforma gravou, que a RLS esconde da escola. */
const { app, owner } = openTestDbs();
afterAll(async () => {
  await app.close();
  await owner.close();
});

const at = new Date(Date.UTC(2030, 5, 3, 15));
let platform: string;
let school: string;

beforeAll(async () => {
  platform = await createOrganization(app, "plataforma preço escolar");
  await withSystem(app, (q) => q.exec("update organizations set platform = true where id = $1", [platform]));
  const user = await withSystem(app, async (q) => (await q.one<{ id: string }>("insert into users (organization_id, email, name, role, password_hash) values ($1, $2, 'Admin', 'owner', 'h') returning id", [platform, `admin-${platform}@example.test`]))?.id ?? "");
  school = await createOrganization(app, "escola contratante");
  await setPlatformSchoolPlanPrice(app, platform, user, "crescimento", 34500, at);
});

describe("preço do plano escolar sob RLS", () => {
  it("a escola contrata sem monthlyPriceCents e recebe o preço configurado pela plataforma", async () => {
    const saved = await withOrg(app, school, (q) => setPlanSubscription(q, { plan: "crescimento", overageRule: "pause_outbound", overagePriceCentsPerMinute: 0 }, at, "2030-06-03", null, {}, app));
    expect(saved.monthlyPriceCents).toBe(34500);
  });
  it("preço informado na contratação continua valendo sobre o da plataforma", async () => {
    const saved = await withOrg(app, school, (q) => setPlanSubscription(q, { plan: "crescimento", overageRule: "pause_outbound", overagePriceCentsPerMinute: 0, monthlyPriceCents: 1000 }, at, "2030-06-03", null, {}, app));
    expect(saved.monthlyPriceCents).toBe(1000);
  });
});
