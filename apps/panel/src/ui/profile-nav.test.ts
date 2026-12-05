import { describe, expect, it } from "vitest";
import { PROFILE_NAV, profileSeesItem } from "./profile-nav";

describe("menu dos perfis da escola", () => {
  it("o comercial só vê o simulador quando o servidor libera", () => {
    expect(profileSeesItem({ role: "commercial", salesSimulator: true }, "platformSimulator")).toBe(true);
    expect(profileSeesItem({ role: "commercial", salesSimulator: false }, "platformSimulator")).toBe(false);
    expect(profileSeesItem({ role: "commercial" }, "platformSimulator")).toBe(false);
  });

  it("perfil vê só as próprias telas, e nenhum outro perfil vê o simulador", () => {
    expect(profileSeesItem({ role: "auditor", salesSimulator: true }, "audit")).toBe(true);
    expect(profileSeesItem({ role: "auditor", salesSimulator: true }, "platformSimulator")).toBe(false);
    expect(profileSeesItem({ role: "finance", financeEnabled: true }, "finops")).toBe(true);
    expect(profileSeesItem({ role: "finance" }, "calls")).toBe(false);
    expect(profileSeesItem({ role: "commercial", salesSimulator: true }, "calls")).toBe(false);
  });

  it("o financeiro só vê a cobrança com o perfil habilitado; nenhum outro perfil a vê", () => {
    expect(profileSeesItem({ role: "finance", financeEnabled: true }, "collection")).toBe(true);
    expect(profileSeesItem({ role: "finance", financeEnabled: false }, "collection")).toBe(false);
    expect(profileSeesItem({ role: "finance" }, "collection")).toBe(false);
    expect(profileSeesItem({ role: "finance", financeEnabled: true }, "finops")).toBe(true);
    for (const role of ["manager", "attendant", "auditor", "commercial"] as const) expect(profileSeesItem({ role, financeEnabled: true }, "collection")).toBe(false);
  });

  it("o financeiro sem o perfil habilitado não vê nenhuma tela, nem FinOps (t837)", () => {
    expect(PROFILE_NAV.finance).toEqual(["finops", "collection"]);
    for (const key of PROFILE_NAV.finance ?? []) {
      expect(profileSeesItem({ role: "finance", financeEnabled: false }, key)).toBe(false);
      expect(profileSeesItem({ role: "finance" }, key)).toBe(false);
      expect(profileSeesItem({ role: "finance", financeEnabled: true }, key)).toBe(true);
    }
  });

  it("só o gestor, entre os perfis da escola, vê a pesquisa de satisfação no menu", () => {
    expect(profileSeesItem({ role: "manager" }, "surveys")).toBe(true);
    for (const role of ["attendant", "finance", "auditor", "commercial"] as const) expect(profileSeesItem({ role }, "surveys")).toBe(false);
  });
});
