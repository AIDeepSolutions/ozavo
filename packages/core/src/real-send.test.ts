import { describe, expect, it } from "vitest";
import { realSendInput, realSendRefusal } from "./real-send";

describe("real send gate", () => {
  it("accepts only the explicit boolean and explains the disabled default", () => {
    expect(realSendInput.parse({ enabled: false })).toEqual({ enabled: false });
    expect(realSendInput.safeParse({ enabled: "yes" }).success).toBe(false);
    expect(realSendRefusal()).toMatchObject({ code: "real_send_disabled" });
  });
});
