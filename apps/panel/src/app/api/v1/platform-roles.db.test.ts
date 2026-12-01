import { randomUUID } from "node:crypto";
import { withSystem } from "@ozavo/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  call,
  createOrganization,
  createUser,
  startPanel,
} from "../../../../test/kit";
import type { PlatformRole, Role } from "../../../server/context";
import { GET as listKeyScopes, POST as createKey } from "./api-keys/route";
import { GET as getPlan } from "./finops/plan/route";
import { GET as audit } from "./platform/audit/route";
import { PUT as setRcdName } from "./platform/tenants/[id]/rcd/route";
import { GET as getTenant } from "./platform/tenants/[id]/route";
import {
  GET as listTenants,
  POST as createTenant,
} from "./platform/tenants/route";

/**
 * MT-15: a área de plataforma exige o papel de plataforma (`users.platform_role`), separado do papel
 * na organização. `admin` lê e escreve; `support` só lê (GET, incluindo a trilha); sem papel, 403
 * `platform_role`, mesmo sendo dono da organização da plataforma. Empresa cliente segue com 403
 * `platform_only`, mesmo que alguém lhe tenha dado o papel pelo banco.
 */
const panel = startPanel();
let platform: string;
let tenant: string;
const cookies = new Map<string, string>();

interface Person {
  label: string;
  org: "platform" | "client";
  role: Role;
  platformRole: PlatformRole | null;
  read: number;
  write: number;
  code?: string;
}

const MATRIX: Person[] = [
  {
    label: "dono da plataforma, admin de plataforma",
    org: "platform",
    role: "owner",
    platformRole: "admin",
    read: 200,
    write: 200,
  },
  {
    label: "operador da plataforma, admin de plataforma",
    org: "platform",
    role: "operator",
    platformRole: "admin",
    read: 200,
    write: 200,
  },
  {
    label: "admin da plataforma, suporte",
    org: "platform",
    role: "admin",
    platformRole: "support",
    read: 200,
    write: 403,
    code: "platform_role",
  },
  {
    label: "operador da plataforma, suporte",
    org: "platform",
    role: "operator",
    platformRole: "support",
    read: 200,
    write: 403,
    code: "platform_role",
  },
  {
    label: "dono da plataforma, sem papel",
    org: "platform",
    role: "owner",
    platformRole: null,
    read: 403,
    write: 403,
    code: "platform_role",
  },
  {
    label: "admin da plataforma, sem papel",
    org: "platform",
    role: "admin",
    platformRole: null,
    read: 403,
    write: 403,
    code: "platform_role",
  },
  {
    label: "operador da plataforma, sem papel",
    org: "platform",
    role: "operator",
    platformRole: null,
    read: 403,
    write: 403,
    code: "platform_role",
  },
  {
    label: "dono de empresa cliente, sem papel",
    org: "client",
    role: "owner",
    platformRole: null,
    read: 403,
    write: 403,
    code: "platform_only",
  },
  {
    label: "dono de empresa cliente, admin de plataforma pelo banco",
    org: "client",
    role: "owner",
    platformRole: "admin",
    read: 403,
    write: 403,
    code: "platform_only",
  },
];

beforeAll(async () => {
  platform = await createOrganization(panel.app, "plataforma dos papéis");
  await withSystem(panel.app, (q) =>
    q.exec("update organizations set platform = true where id = $1", [
      platform,
    ]),
  );
  const client = await createOrganization(panel.app, "cliente dos papéis");
  for (const person of MATRIX) {
    cookies.set(
      person.label,
      (
        await createUser(
          panel.app,
          person.org === "platform" ? platform : client,
          person.role,
          person.platformRole,
        )
      ).cookie,
    );
  }
  const created = await call(createTenant, {
    method: "POST",
    cookie: cookies.get(MATRIX[0]?.label ?? ""),
    body: {
      requestId: randomUUID(),
      companyName: "Clínica Papéis",
      owner: { name: "Dona", email: `dona-${randomUUID()}@example.test` },
      plan: "pro",
      initialStatus: "active",
    },
  });
  expect(created.status).toBe(200);
  tenant = (created.data as { organizationId: string }).organizationId;
});
afterAll(async () => {
  await withSystem(panel.app, (q) =>
    q.exec("update organizations set platform = false where id = $1", [
      platform,
    ]),
  );
  await panel.close();
});

describe("matriz de papéis de plataforma", () => {
  it.each(MATRIX)("$label: leitura $read, escrita $write", async (person) => {
    const cookie = cookies.get(person.label);
    for (const read of [
      await call(listTenants, { cookie }),
      await call(getTenant, { cookie, params: { id: tenant } }),
      await call(audit, { cookie }),
    ]) {
      expect(read.status).toBe(person.read);
      if (person.read === 403)
        expect(read).toMatchObject({ code: person.code, data: undefined });
    }
    const write = await call(setRcdName, {
      method: "PUT",
      cookie,
      params: { id: tenant },
      body: { displayName: `Papel ${person.role}` },
    });
    expect(write.status).toBe(person.write);
    if (person.write === 403) expect(write.code).toBe(person.code);
  });

  it("a tela de plano só oferece gravar ao admin de plataforma", async () => {
    for (const person of MATRIX) {
      const plan = await call(getPlan, { cookie: cookies.get(person.label) });
      expect([
        person.label,
        (plan.data as { platform: boolean }).platform,
      ]).toEqual([
        person.label,
        person.org === "platform" && person.platformRole === "admin",
      ]);
    }
  });

  it("chave com escopo de provisionar empresas: só admin de plataforma; dono sem papel recebe 403", async () => {
    const admin = cookies.get("dono da plataforma, admin de plataforma");
    const noRole = cookies.get("dono da plataforma, sem papel");
    const support = cookies.get("admin da plataforma, suporte");
    expect((await call(listKeyScopes, { cookie: admin })).data).toMatchObject({
      scopes: expect.arrayContaining(["tenants:provision"]),
    });
    expect(
      (await call(listKeyScopes, { cookie: noRole })).data,
    ).not.toMatchObject({
      scopes: expect.arrayContaining(["tenants:provision"]),
    });
    const body = { name: "provisão", scopes: ["tenants:provision"] };
    expect(
      await call(createKey, { method: "POST", cookie: noRole, body }),
    ).toMatchObject({ status: 403, code: "platform_role" });
    expect(
      await call(createKey, { method: "POST", cookie: support, body }),
    ).toMatchObject({ status: 403, code: "platform_role" });
    expect(
      (await call(createKey, { method: "POST", cookie: admin, body })).status,
    ).toBe(200);
  });
});
