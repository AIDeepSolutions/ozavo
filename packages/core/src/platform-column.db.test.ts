import { afterAll, describe, expect, it } from "vitest";
import { createOrganization, openTestDbs } from "../test/helpers";
import { withOrg, withSystem } from "./with-org";

/**
 * `organizations.platform` decide quem provisiona empresas e troca planos. Só o papel de sistema
 * (o `create-owner`) o liga; o papel de aplicação não pode mudá-lo nem com um erro de código
 * (auditoria A17).
 */
const { app, owner } = openTestDbs();
afterAll(async () => {
  await app.close();
  await owner.close();
});

const platformOf = async (id: string): Promise<boolean> =>
  (await owner.pool.query<{ platform: boolean }>("select platform from organizations where id = $1", [id])).rows[0]?.platform ?? false;

describe("coluna platform", () => {
  it("o papel de aplicação não liga platform na própria organização", async () => {
    const org = await createOrganization(app, "platform pelo app");
    await expect(withOrg(app, org, (q) => q.exec("update organizations set platform = true where id = $1", [org]))).rejects.toThrow(/platform/);
    expect(await platformOf(org)).toBe(false);
  });

  it("o papel de aplicação ainda muda o nome da organização", async () => {
    const org = await createOrganization(app, "platform nome antigo");
    await withOrg(app, org, (q) => q.exec("update organizations set name = 'platform nome novo' where id = $1", [org]));
    const row = await owner.pool.query<{ name: string }>("select name from organizations where id = $1", [org]);
    expect(row.rows[0]?.name).toBe("platform nome novo");
  });

  it("o papel de sistema liga e desliga platform", async () => {
    const org = await createOrganization(app, "platform pelo sistema");
    await withSystem(app, (q) => q.exec("update organizations set platform = true where id = $1", [org]));
    expect(await platformOf(org)).toBe(true);
    await withSystem(app, (q) => q.exec("update organizations set platform = false where id = $1", [org]));
    expect(await platformOf(org)).toBe(false);
  });
});

/** MT-15: o papel de plataforma também só muda pelo papel de sistema. */
describe("coluna users.platform_role", () => {
  const newUser = (org: string, platformRole: string | null = null) =>
    withSystem(app, async (q) => {
      const row = await q.one<{ id: string }>(
        "insert into users (organization_id, email, name, password_hash, role, platform_role) values ($1, $2, 'X', 'x', 'owner', $3) returning id",
        [org, `papel-${org}-${platformRole ?? "nenhum"}@example.test`, platformRole],
      );
      return row?.id ?? "";
    });
  const roleOf = async (id: string): Promise<string | null> =>
    (await owner.pool.query<{ platform_role: string | null }>("select platform_role from users where id = $1", [id])).rows[0]?.platform_role ?? null;

  it("o papel de aplicação não concede nem troca papel de plataforma", async () => {
    const org = await createOrganization(app, "papel pelo app");
    const plain = await newUser(org);
    await expect(withOrg(app, org, (q) => q.exec("update users set platform_role = 'admin' where id = $1", [plain]))).rejects.toThrow(/platform_role/);
    expect(await roleOf(plain)).toBeNull();
    const support = await newUser(org, "support");
    await expect(withOrg(app, org, (q) => q.exec("update users set platform_role = 'admin' where id = $1", [support]))).rejects.toThrow(/platform_role/);
    expect(await roleOf(support)).toBe("support");
    await expect(
      withOrg(app, org, (q) => q.exec("insert into users (organization_id, email, name, password_hash, role, platform_role) values ($1, 'novo-papel@example.test', 'X', 'x', 'owner', 'support')", [org])),
    ).rejects.toThrow(/platform_role/);
  });

  it("o papel de aplicação tira o papel de plataforma (revogar pela tela)", async () => {
    const org = await createOrganization(app, "papel tirado pelo app");
    const granted = await newUser(org, "admin");
    await withOrg(app, org, (q) => q.exec("update users set platform_role = null where id = $1", [granted]));
    expect(await roleOf(granted)).toBeNull();
  });

  it("virar operador ou ser desativado zera o papel; reativar não o devolve", async () => {
    const org = await createOrganization(app, "papel zerado pelo gatilho");
    const demoted = await newUser(org, "admin");
    await withOrg(app, org, (q) => q.exec("update users set role = 'operator' where id = $1", [demoted]));
    expect(await roleOf(demoted)).toBeNull();
    const disabled = await newUser(org, "support");
    await withOrg(app, org, (q) => q.exec("update users set disabled_at = now() where id = $1", [disabled]));
    expect(await roleOf(disabled)).toBeNull();
    await withOrg(app, org, (q) => q.exec("update users set disabled_at = null where id = $1", [disabled]));
    expect(await roleOf(disabled)).toBeNull();
    // O sistema ainda concede papel a um operador, de propósito (ex.: suporte que não administra a organização).
    await withSystem(app, (q) => q.exec("update users set platform_role = 'support' where id = $1", [demoted]));
    expect(await roleOf(demoted)).toBe("support");
  });

  it("o papel de aplicação ainda muda o resto da pessoa, e o sistema muda o papel", async () => {
    const org = await createOrganization(app, "papel pelo sistema");
    const id = await newUser(org, "support");
    await withOrg(app, org, (q) => q.exec("update users set name = 'Outro', role = 'admin' where id = $1", [id]));
    expect(await roleOf(id)).toBe("support");
    await withSystem(app, (q) => q.exec("update users set platform_role = 'admin' where id = $1", [id]));
    expect(await roleOf(id)).toBe("admin");
  });
});
