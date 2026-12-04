import type { Clock } from "@ozavo/core";
import type { CartesiaKeyRotation } from "@ozavo/voice-engine";

export type Logger = (level: "info" | "error", message: string, fields?: Record<string, unknown>) => void;

/** Uma linha de JSON por evento, na saída padrão: é o que o `docker logs` e qualquer coletor leem. */
export function createLogger(clock: Clock, write: (line: string) => void = (line) => void process.stdout.write(line)): Logger {
  return (level, message, fields = {}) => write(`${JSON.stringify({ at: clock.now().toISOString(), level, message, ...fields })}\n`);
}

export const silentLogger: Logger = () => undefined;

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * O aviso de troca de chave da Cartesia no log do processo de voz (o que o `docker logs` e o Coolify mostram). Leva
 * só a posição (principal, backup 1, backup 2), o motivo e a hora, nunca a chave: o objeto da troca não a carrega.
 */
export const logCartesiaKeyRotation =
  (log: Logger) =>
  (rotation: CartesiaKeyRotation): void =>
    log("error", rotation.reason === "retry_primary" ? "cartesia key back to primary" : rotation.to === undefined ? "cartesia keys exhausted" : "cartesia key rotated", {
      alert: "cartesia_key_rotation",
      from: rotation.fromLabel,
      to: rotation.toLabel ?? null,
      reason: rotation.reason,
      rotatedAt: rotation.at.toISOString(),
    });
