import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CallEnd, startVoiceCall } from "./call";

// Dublês mínimos do navegador: só o que startVoiceCall toca. Nada de áudio nem rede de verdade.
class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static last: FakeSocket | undefined;
  readyState = FakeSocket.OPEN;
  binaryType = "blob";
  sent: string[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.last = this;
  }
  send(data: unknown): void {
    if (typeof data === "string") this.sent.push(data);
  }
  close(): void {
    this.drop(1000);
  }
  /** O outro lado fechou (ou a rede caiu) com este código. */
  drop(code: number): void {
    if (this.readyState === FakeSocket.CLOSED) return;
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.({ code });
  }
}

const node = () => ({ connect: (next: unknown) => next, gain: { value: 1 }, port: { onmessage: null } });
class FakeAudioContext {
  state = "running";
  sampleRate = 48000;
  currentTime = 0;
  destination = {};
  audioWorklet = { addModule: () => Promise.resolve() };
  resume = () => Promise.resolve();
  close = () => {
    this.state = "closed";
    return Promise.resolve();
  };
  createGain = node;
  createMediaStreamSource = node;
}

const stream = { getTracks: () => [{ stop: () => undefined }] } as unknown as MediaStream;

async function start(): Promise<{ socket: FakeSocket; ends: CallEnd[]; hangup: () => void }> {
  const ends: CallEnd[] = [];
  const call = await startVoiceCall(stream, "wss://exemplo.invalid/voz", { onReady: () => undefined, onEnded: (end) => ends.push(end), onMeter: () => undefined });
  const socket = FakeSocket.last;
  if (!socket) throw new Error("socket não aberto");
  return { socket, ends, hangup: () => call.hangup() };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal("AudioWorkletNode", class {
    port = { onmessage: null };
    connect = (next: unknown) => next;
  });
  vi.stubGlobal("window", { addEventListener: () => undefined, removeEventListener: () => undefined });
  vi.stubGlobal("URL", Object.assign(Object.create(URL) as object, { createObjectURL: () => "blob:x", revokeObjectURL: () => undefined }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  FakeSocket.last = undefined;
});

describe("startVoiceCall: fim da chamada", () => {
  it("a pessoa desliga e o servidor fecha sem mandar 'ended': encerra como desligada, sem aviso de queda", async () => {
    const { socket, ends, hangup } = await start();
    hangup();
    expect(socket.sent).toContain(JSON.stringify({ type: "hangup" }));
    socket.drop(1000);
    vi.runAllTimers();
    expect(ends).toEqual([{ status: "completed", reason: "caller_hangup" }]);
  });

  it("a pessoa desliga e o servidor confirma com 'ended': vale o que o servidor disse", async () => {
    const { socket, ends, hangup } = await start();
    hangup();
    socket.onmessage?.({ data: JSON.stringify({ type: "ended", status: "completed", reason: "caller_hangup" }) });
    socket.drop(1000);
    vi.runAllTimers();
    expect(ends).toEqual([{ status: "completed", reason: "caller_hangup" }]);
  });

  it("a conexão cai sem a pessoa desligar: continua avisando a queda", async () => {
    const { socket, ends } = await start();
    socket.drop(1006);
    vi.runAllTimers();
    expect(ends).toEqual([{ problem: "connection_lost" }]);
  });

  it("o convite venceu (4401): avisa sessão expirada", async () => {
    const { socket, ends } = await start();
    socket.drop(4401);
    expect(ends).toEqual([{ problem: "session_expired" }]);
  });
});
