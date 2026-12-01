import { describe, expect, it } from "vitest";
import { encodeMonoWav } from "../app/(app)/agents/audio-wav";
import { wavDurationSeconds } from "./agent-assist-wav";

describe("duração WAV validada no servidor", () => {
  it.each([1, 300, 301])("mede %i segundos por bytes/byteRate", (seconds) => {
    expect(wavDurationSeconds(encodeMonoWav(new Float32Array(16000 * seconds), 16000))).toBe(seconds);
  });
  it("recusa truncamento, formato comprimido e byteRate inconsistente", () => {
    const wav = encodeMonoWav(new Float32Array(16000), 16000);
    expect(wavDurationSeconds(wav.subarray(0, wav.length - 1))).toBeNull();
    expect(wavDurationSeconds(new Uint8Array([1, 2, 3]))).toBeNull();
    new DataView(wav.buffer).setUint32(28, 999999, true);
    expect(wavDurationSeconds(wav)).toBeNull();
  });
});
