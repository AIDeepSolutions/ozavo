import { CARTESIA_RETRY_PRIMARY_MS, createCartesiaKeyRing } from "@ozavo/voice-engine";
import { describe, expect, it } from "vitest";
import { createLogger, logCartesiaKeyRotation } from "./log";

// Chaves inventadas: o teste procura cada uma (e um pedaço dela) nas linhas de log.
const PRIMARY = "sk_car_principal_FALSA_123";
const BKP1 = "sk_car_backup1_FALSA_456";
const BKP2 = "sk_car_backup2_FALSA_789";

describe("aviso de troca de chave da Cartesia no log da voz", () => {
  it("cada troca vira uma linha com posição, motivo e hora, sem a chave nem parte dela", () => {
    let now = Date.UTC(2026, 11, 4, 6, 0, 0);
    const clock = { now: () => new Date(now) };
    const lines: string[] = [];
    const log = createLogger(clock, (line) => lines.push(line));
    const ring = createCartesiaKeyRing({ clock, reserves: [BKP1, BKP2], onRotation: logCartesiaKeyRotation(log) });

    ring.exhausted(PRIMARY, 0);
    ring.exhausted(PRIMARY, 1);
    ring.exhausted(PRIMARY, 2);
    now += CARTESIA_RETRY_PRIMARY_MS;
    ring.current(PRIMARY);

    const parsed = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(parsed.map((line) => [line.message, line.from, line.to, line.reason])).toEqual([
      ["cartesia key rotated", "principal", "backup 1", "quota_exceeded"],
      ["cartesia key rotated", "backup 1", "backup 2", "quota_exceeded"],
      ["cartesia keys exhausted", "backup 2", null, "quota_exceeded"],
      ["cartesia key back to primary", "backup 2", "principal", "retry_primary"],
    ]);
    expect(parsed[0]).toMatchObject({ level: "error", alert: "cartesia_key_rotation", rotatedAt: "2026-12-04T06:00:00.000Z" });
    const all = lines.join("");
    for (const key of [PRIMARY, BKP1, BKP2]) {
      expect(all).not.toContain(key);
      expect(all).not.toContain(key.slice(8, 20));
    }
  });
});
