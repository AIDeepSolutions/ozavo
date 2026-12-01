/** Só PCM WAV validado: duração derivada dos chunks, nunca do cliente. */
export function wavDurationSeconds(audio: Uint8Array): number | null {
  const view = new DataView(audio.buffer, audio.byteOffset, audio.byteLength);
  const tag = (offset: number) => String.fromCharCode(...audio.subarray(offset, offset + 4));
  if (audio.length < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE" || view.getUint32(4, true) + 8 !== audio.length) return null;
  let byteRate = 0;
  let blockAlign = 0;
  let dataBytes = 0;
  for (let offset = 12; offset < audio.length;) {
    if (offset + 8 > audio.length) return null;
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (start + size > audio.length) return null;
    if (tag(offset) === "fmt ") {
      if (size < 16 || byteRate !== 0 || view.getUint16(start, true) !== 1) return null;
      const channels = view.getUint16(start + 2, true);
      const sampleRate = view.getUint32(start + 4, true);
      byteRate = view.getUint32(start + 8, true);
      blockAlign = view.getUint16(start + 12, true);
      const bits = view.getUint16(start + 14, true);
      if (channels < 1 || sampleRate < 1 || ![8, 16, 24, 32].includes(bits) ||
          blockAlign !== channels * bits / 8 || byteRate !== sampleRate * blockAlign) return null;
    } else if (tag(offset) === "data") {
      dataBytes += size;
    }
    offset = start + size + (size % 2);
    if (offset > audio.length) return null;
  }
  if (!byteRate || !dataBytes || dataBytes % blockAlign !== 0) return null;
  return dataBytes / byteRate;
}
