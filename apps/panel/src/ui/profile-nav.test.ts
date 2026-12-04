import { describe, expect, it } from "vitest";
import { profileSeesItem } from "./profile-nav";

describe("menu dos perfis da escola", () => {
  it("o comercial só vê o simulador quando o servidor libera", () => {
    expect(profileSeesItem({ role: "commercial", salesSimulator: true }, "platformSimulator")).toBe(true);
    expect(profileSeesItem({ role: "commercial", salesSimulator: false }, "platformSimulator")).toBe(false);
    expect(profileSeesItem({ role: "commercial" }, "platformSimulator")).toBe(false);
  });

  it("perfil vê só as próprias telas, e nenhum outro perfil vê o simulador", () => {
    expect(profileSeesItem({ role: "auditor", salesSimulator: true }, "audit")).toBe(true);
    expect(profileSeesItem({ role: "auditor", salesSimulator: true }, "platformSimulator")).toBe(false);
    expect(profileSeesItem({ role: "finance" }, "finops")).toBe(true);
    expect(profileSeesItem({ role: "finance" }, "calls")).toBe(false);
    expect(profileSeesItem({ role: "commercial", salesSimulator: true }, "calls")).toBe(false);
  });
});
