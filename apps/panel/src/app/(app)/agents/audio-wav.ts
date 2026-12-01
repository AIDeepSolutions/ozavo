/**
 * Converte amostras PCM mono (Float32 -1..1) em WAV PCM16 mono para envio universal aos
 * transcritores já usados pelo Ozavo (OpenAI, Gemini e Deepgram).
 */
export function encodeMonoWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const dataBytes = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const writeAscii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(offset, clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff), true);
    offset += 2;
  }
  return new Uint8Array(buffer);
}

/** Reduz qualquer taxa para 16 kHz mono com média simples para manter o arquivo leve. */
function downsampleMono(channel: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate <= toRate) return channel;
  const ratio = fromRate / toRate;
  const length = Math.max(1, Math.floor(channel.length / ratio));
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(channel.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j++) sum += channel[j] ?? 0;
    out[i] = end > start ? sum / (end - start) : 0;
  }
  return out;
}

/**
 * Converte o áudio gravado pelo `MediaRecorder` em WAV 16 kHz mono quando o navegador consegue
 * decodificá-lo (exigência dos transcritores de OpenAI e Gemini). Se a decodificação falhar,
 * devolve o blob original para que a rota ainda tente transcrevê-lo ou responda de forma limpa.
 */
export async function prepareRecordedAudio(blob: Blob): Promise<{ blob: Blob; filename: string; seconds: number }> {
  const mime = (blob.type.split(";")[0] ?? "").trim().toLowerCase();
  const fallbackExt = mime === "audio/webm" ? "webm" : mime === "audio/ogg" ? "ogg" : mime === "audio/mp4" ? "m4a" : "wav";
  if (typeof AudioContext === "undefined") {
    return { blob, filename: `resposta.${fallbackExt}`, seconds: 5 };
  }
  let ctx: AudioContext | undefined;
  try {
    ctx = new AudioContext();
    const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
    const channel = decoded.getChannelData(0);
    const targetRate = 16000;
    const mono = downsampleMono(channel, decoded.sampleRate, targetRate);
    const wavBytes = encodeMonoWav(mono, Math.min(decoded.sampleRate, targetRate));
    const wavCopy = new Uint8Array(wavBytes.byteLength);
    wavCopy.set(wavBytes);
    return {
      blob: new Blob([wavCopy], { type: "audio/wav" }),
      filename: "resposta.wav",
      seconds: Math.max(0.5, decoded.duration),
    };
  } catch {
    return { blob, filename: `resposta.${fallbackExt}`, seconds: 5 };
  } finally {
    await ctx?.close().catch(() => undefined);
  }
}
