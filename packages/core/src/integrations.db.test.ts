import { afterAll, describe, expect, it } from "vitest";
import { createOrganization, openTestDbs } from "../test/helpers";
import { discardIntegrationException, ingestIntegration, integrationEnabled, processQueuedIntegrationExceptions, listIntegrationExceptions, queueIntegrationException, receiveIntegrationEvent, recordIntegrationEvent, requeueIntegrationException, withOrg } from "./index";

const { app, owner } = openTestDbs();
afterAll(async () => { await app.close(); await owner.close(); });
const NOW = new Date("2030-01-01T12:00:00.000Z");

describe("contrato RF-12 no banco", () => {
  it("é idempotente na entrada e na saída e enfileira/reprocessa/descarta exceção", async () => {
    const org = await createOrganization(app, "rf12 idempotência");
    const input = { source: "erp:csv", event: "enrollment.updated", version: 1, externalId: "aluno-1", idempotencyKey: "rf12-1", data: { status: "enrolled" } };
    const first = await withOrg(app, org, (q) => recordIntegrationEvent(q, input, NOW));
    const replay = await withOrg(app, org, (q) => recordIntegrationEvent(q, input, NOW));
    expect(replay).toMatchObject({ id: first.id, replay: true });
    const inbound = await withOrg(app, org, (q) => receiveIntegrationEvent(q, input, NOW));
    expect(await withOrg(app, org, (q) => receiveIntegrationEvent(q, input, NOW))).toEqual({ ...inbound, replay: true });
    const exception = await withOrg(app, org, (q) => queueIntegrationException(q, { source: input.source, event: input.event, idempotencyKey: "rf12-fail", reason: "timeout" }, NOW));
    expect(await withOrg(app, org, listIntegrationExceptions)).toHaveLength(1);
    expect(await withOrg(app, org, (q) => requeueIntegrationException(q, exception, NOW))).toBe(true);
    expect((await withOrg(app, org, listIntegrationExceptions))[0]).toMatchObject({ status: "queued", attempts: 1 });
    expect(await withOrg(app, org, (q) => discardIntegrationException(q, exception, "Homologação encerrada", NOW))).toBe(true);
    expect(await withOrg(app, org, listIntegrationExceptions)).toHaveLength(0);
  });

  it("recusa versão desconhecida, começa desligada e isola empresas", async () => {
    const orgA = await createOrganization(app, "rf12 isolamento A"); const orgB = await createOrganization(app, "rf12 isolamento B");
    const input = { source: "erp:csv", event: "enrollment.updated", version: 99, externalId: "aluno-99", idempotencyKey: "rf12-99", data: {} };
    await expect(withOrg(app, orgA, (q) => recordIntegrationEvent(q, input, NOW))).rejects.toThrow("Unsupported integration event version");
    expect(await withOrg(app, orgA, (q) => integrationEnabled(q, "erp:csv"))).toBe(false);
    await withOrg(app, orgA, (q) => queueIntegrationException(q, { source: "erp:csv", event: "enrollment.updated", idempotencyKey: "org-a-only", reason: "falha" }, NOW));
    expect(await withOrg(app, orgB, listIntegrationExceptions)).toEqual([]);
  });
});

describe("fila de exceções consumida de verdade", () => {
  const enableKey = (org: string): Promise<unknown> => withOrg(app, org, (q) => q.exec("insert into settings (organization_id, key, value) values ($1, 'integration.erp:csv.enabled', 'true'::jsonb)", [org]));
  const input = { source: "erp:csv", event: "enrollment.updated", version: 1, externalId: "aluno-7", idempotencyKey: "rf12-7", data: { status: "enrolled" } };

  it("reprocessar repete a entrada guardada: sucesso resolve e grava o evento uma vez", async () => {
    const org = await createOrganization(app, "rf12 reprocesso");
    await enableKey(org);
    // exceção criada por uma falha simulada (payload completo guardado)
    const id = await withOrg(app, org, (q) => queueIntegrationException(q, { source: "erp:csv", event: input.event, idempotencyKey: "outbound:rf12-7", reason: "timeout", payload: { direction: "outbound", input } }, NOW));
    expect(await withOrg(app, org, (q) => processQueuedIntegrationExceptions(q, NOW))).toEqual({ resolved: 0, failed: 0 }); // ainda 'open': nada é consumido
    await withOrg(app, org, (q) => requeueIntegrationException(q, id, NOW));
    expect(await withOrg(app, org, (q) => processQueuedIntegrationExceptions(q, NOW))).toEqual({ resolved: 1, failed: 0 });
    expect(await withOrg(app, org, listIntegrationExceptions)).toHaveLength(0);
    expect(await withOrg(app, org, (q) => q.one<{ n: string }>("select count(*) as n from integration_events where idempotency_key = 'rf12-7'"))).toEqual({ n: "1" });
    expect(await withOrg(app, org, (q) => processQueuedIntegrationExceptions(q, NOW))).toEqual({ resolved: 0, failed: 0 }); // não reaplica
  });

  it("falha no reprocesso volta para open com o erro; descartada não é reprocessada", async () => {
    const org = await createOrganization(app, "rf12 reprocesso falha");
    await enableKey(org);
    const bad = await withOrg(app, org, (q) => ingestIntegration(q, "inbound", { ...input, version: 9 }, NOW));
    expect(bad).toMatchObject({ accepted: false });
    const id = (bad as { exceptionId: string }).exceptionId;
    await withOrg(app, org, (q) => requeueIntegrationException(q, id, NOW));
    expect(await withOrg(app, org, (q) => processQueuedIntegrationExceptions(q, NOW))).toEqual({ resolved: 0, failed: 1 });
    expect((await withOrg(app, org, listIntegrationExceptions))[0]).toMatchObject({ status: "open", attempts: 1, lastError: expect.stringContaining("Unsupported") });
    expect(await withOrg(app, org, (q) => requeueIntegrationException(q, id, NOW))).toBe(true);
    expect(await withOrg(app, org, (q) => discardIntegrationException(q, id, "encerrada", NOW))).toBe(true);
    expect(await withOrg(app, org, (q) => processQueuedIntegrationExceptions(q, NOW))).toEqual({ resolved: 0, failed: 0 });
    expect(await withOrg(app, org, (q) => requeueIntegrationException(q, id, NOW))).toBe(false);
  });

  it("sem a chave da fonte o reprocesso não grava nada", async () => {
    const org = await createOrganization(app, "rf12 reprocesso sem chave");
    const id = await withOrg(app, org, (q) => queueIntegrationException(q, { source: "erp:csv", event: input.event, idempotencyKey: "outbound:x", reason: "falha", payload: { direction: "outbound", input } }, NOW));
    await withOrg(app, org, (q) => requeueIntegrationException(q, id, NOW));
    expect(await withOrg(app, org, (q) => processQueuedIntegrationExceptions(q, NOW))).toEqual({ resolved: 0, failed: 1 });
    expect(await withOrg(app, org, (q) => q.one<{ n: string }>("select count(*) as n from integration_events"))).toEqual({ n: "0" });
  });
});
