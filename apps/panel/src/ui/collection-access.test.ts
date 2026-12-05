import { describe, expect, it } from "vitest";
import { canOperateCollection, canViewCollection, seesCollection } from "./collection-access";
import type { Role } from "./types";

const ROLES: readonly Role[] = ["owner", "admin", "operator", "manager", "attendant", "finance", "auditor", "commercial"];

describe("acesso à cobrança (RF-11)", () => {
  it("vê: dono, administrador e financeiro; nenhum outro papel", () => {
    expect(ROLES.filter((role) => canViewCollection(role))).toEqual(["owner", "admin", "finance"]);
    expect(canViewCollection(undefined)).toBe(false);
  });

  it("opera: só dono e administrador; o financeiro nunca", () => {
    expect(ROLES.filter((role) => canOperateCollection(role))).toEqual(["owner", "admin"]);
    expect(canOperateCollection("finance")).toBe(false);
    expect(canOperateCollection(undefined)).toBe(false);
  });

  it("papel desconhecido não passa (lista de inclusão)", () => {
    expect(canViewCollection("platform" as Role)).toBe(false);
    expect(canOperateCollection("superadmin" as Role)).toBe(false);
  });

  it("a tela e o menu mostram ao financeiro só com o perfil habilitado", () => {
    expect(seesCollection({ role: "finance", financeEnabled: true })).toBe(true);
    expect(seesCollection({ role: "finance", financeEnabled: false })).toBe(false);
    expect(seesCollection({ role: "finance" })).toBe(false);
    expect(seesCollection({ role: "owner" })).toBe(true);
    expect(seesCollection({ role: "admin" })).toBe(true);
    for (const role of ["operator", "manager", "attendant", "auditor", "commercial"] as const) expect(seesCollection({ role, financeEnabled: true })).toBe(false);
    expect(seesCollection(null)).toBe(false);
  });
});
