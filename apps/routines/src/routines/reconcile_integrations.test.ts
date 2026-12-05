import { describe, expect, it } from "vitest";
import routine from "./reconcile_integrations";

describe("rotina de reconciliação", () => {
  it("é uma rotina agendada, não um laço de polling", () => {
    expect(routine.kind).toBe("reconcile_integrations");
    expect(routine.run).toBeTypeOf("function");
  });
});
