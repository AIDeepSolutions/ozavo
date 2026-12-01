import { describe, expect, it } from "vitest";
import { billedSeconds, telephonyCostCents } from "./telephony-cost";

describe("billedSeconds", () => {
  it("minuto cheio", () => {
    expect([0, 1, 60, 61, 130].map((s) => billedSeconds(s, "minute"))).toEqual([0, 60, 60, 120, 180]);
  });
  it("30+6", () => {
    expect([0, 10, 30, 31, 36, 37].map((s) => billedSeconds(s, "30_6"))).toEqual([0, 30, 30, 36, 36, 42]);
  });
  it("6+6 e por segundo", () => {
    expect([0, 1, 6, 7, 61].map((s) => billedSeconds(s, "6_6"))).toEqual([0, 6, 6, 12, 66]);
    expect(billedSeconds(61.2, "second")).toBe(62);
  });
});

describe("telephonyCostCents", () => {
  it("segundos cobrados x tarifa por minuto, em centavos de real", () => {
    expect(telephonyCostCents(180, 0.3)).toBe(90);
    expect(telephonyCostCents(36, 0.1234)).toBe(7.404);
  });
});
