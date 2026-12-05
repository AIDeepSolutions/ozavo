import { describe, expect, it } from "vitest";
import { startFakeSse, until } from "./fake-pipeline";

describe("startFakeSse.stop (t942)", () => {
  it("espera o handler em andamento terminar antes de fechar, para ele não rodar depois do teste", async () => {
    let finished = false;
    const server = await startFakeSse(async (_request, reply) => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      finished = true;
      reply.end();
    });
    const pending = fetch(server.url, { method: "POST", body: "{}" }).catch(() => undefined);
    await until(() => server.requests.length === 1);
    expect(finished).toBe(false);
    await server.stop();
    expect(finished).toBe(true);
    await pending;
  });
});
