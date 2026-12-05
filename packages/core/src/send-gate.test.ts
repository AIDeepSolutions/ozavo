import { describe, expect, it } from "vitest";
import { checkSendAllowed } from "./send-gate";

const queryWith = (realSend: boolean) => ({
  organizationId: "00000000-0000-0000-0000-000000000001",
  one: async <T>(sql: string): Promise<T | null> => sql.includes("real_send_settings") ? (realSend ? ({ enabled: true } as T) : null) : sql.includes("outbound_policy") ? ({ window_start: "09:00:00", window_end: "10:00:00", timezone: "America/Sao_Paulo" } as T) : null,
  many: async <T>(): Promise<T[]> => [],
  exec: async (): Promise<number> => 0,
});
const q = queryWith(true);
const clock = { now: () => new Date("2026-01-15T15:30:00Z") };

describe("send gate inbound response", () => {
  it("does not block a reply to the person who called outside the contact window", async () => {
    const blocked = await checkSendAllowed(q, "+5531999990000", "whatsapp", clock);
    const reply = await checkSendAllowed(q, "+5531999990000", "whatsapp", clock, { inboundResponse: true });
    expect(blocked).toMatchObject({ allowed: false, code: "outside_window" });
    expect(reply).toMatchObject({ allowed: true, permit: { audience: "contact" } });
  });

  it("refuses every send while the school's real-send key is off, even a reply to an inbound call", async () => {
    const off = queryWith(false);
    expect(await checkSendAllowed(off, "+5531999990000", "whatsapp", clock, { inboundResponse: true })).toMatchObject({ allowed: false, code: "real_send_disabled" });
    expect(await checkSendAllowed(off, "+5531999990000", "whatsapp", clock, { simulated: true, inboundResponse: true })).toMatchObject({ allowed: true });
  });
});
