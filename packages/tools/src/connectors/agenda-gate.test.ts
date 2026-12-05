import { describe, expect, it } from "vitest";
import { AgendaLockBusy } from "./agenda";
import { AgendaGate } from "./agenda-reservation";

/** Uma operação que só termina quando o teste manda. */
function pendente() {
  let fim = (): void => undefined;
  const feito = new Promise<void>(resolve => { fim = resolve; });
  let comecou = (): void => undefined;
  const iniciada = new Promise<void>(resolve => { comecou = resolve; });
  return { op: async () => { comecou(); await feito; return "ok"; }, fim: () => fim(), iniciada };
}

describe("AgendaGate (t932 M1)", () => {
  it("o teto vale para todas as chaves: a 3ª chave espera a vaga, sem prazo estourado", async () => {
    const gate = new AgendaGate(2);
    const [a, b, c] = [pendente(), pendente(), pendente()];
    const ra = gate.run("org:a:primary", 60_000, a.op);
    const rb = gate.run("org:b:primary", 60_000, b.op);
    const rc = gate.run("org:c:primary", 60_000, c.op);
    await Promise.all([a.iniciada, b.iniciada]);
    expect(gate.active).toBe(2);
    let cAndou = false;
    void c.iniciada.then(() => { cAndou = true; });
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(cAndou).toBe(false);
    a.fim();
    await c.iniciada;
    expect(gate.active).toBe(2);
    b.fim();
    c.fim();
    await expect(Promise.all([ra, rb, rc])).resolves.toEqual(["ok", "ok", "ok"]);
    expect(gate.active).toBe(0);
  });

  it("mesma chave: uma por vez; quem passa do prazo recebe AgendaLockBusy e não bloqueia a fila", async () => {
    const gate = new AgendaGate(3);
    const primeira = pendente();
    const r1 = gate.run("org:a:primary", 60_000, primeira.op);
    await primeira.iniciada;
    let rodou = false;
    await expect(gate.run("org:a:primary", 20, async () => { rodou = true; })).rejects.toBeInstanceOf(AgendaLockBusy);
    expect(rodou).toBe(false);
    const terceira = gate.run("org:a:primary", 60_000, async () => "terceira");
    primeira.fim();
    await expect(r1).resolves.toBe("ok");
    await expect(terceira).resolves.toBe("terceira");
    expect(gate.active).toBe(0);
  });

  it("quem desiste esperando a vaga do teto sai da fila e a vaga não se perde", async () => {
    const gate = new AgendaGate(1);
    const ocupa = pendente();
    const r1 = gate.run("org:a:x", 60_000, ocupa.op);
    await ocupa.iniciada;
    await expect(gate.run("org:b:x", 20, async () => "nunca")).rejects.toBeInstanceOf(AgendaLockBusy);
    ocupa.fim();
    await r1;
    expect(gate.active).toBe(0);
    await expect(gate.run("org:c:x", 60_000, async () => "depois")).resolves.toBe("depois");
  });

  it("erro da operação devolve a vaga e a vez", async () => {
    const gate = new AgendaGate(1);
    await expect(gate.run("org:a:x", 60_000, async () => { throw new Error("google 500"); })).rejects.toThrow("google 500");
    expect(gate.active).toBe(0);
    await expect(gate.run("org:a:x", 60_000, async () => "segue")).resolves.toBe("segue");
  });
});
