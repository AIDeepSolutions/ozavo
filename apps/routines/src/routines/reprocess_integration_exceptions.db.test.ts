import { queueIntegrationException, requeueIntegrationException, withOrg } from "@ozavo/core";
import { afterAll, describe, expect, it } from "vitest";
import { createOrganization, depsFor, openTestDbs, t0, task } from "../../test/helpers";
import reconcile from "./reconcile_integrations";
import routine from "./reprocess_integration_exceptions";

const { app, owner } = openTestDbs();
afterAll(async () => { await app.close(); await owner.close(); });

describe("rotinas de integração RF-12", () => {
  it("reprocess_integration_exceptions consome a exceção queued e grava o evento", async () => {
    const org = await createOrganization(app, "rf12 rotina");
    const input = { source: "erp:csv", event: "payment.updated", version: 1, externalId: "p-1", idempotencyKey: "r-1", data: {} };
    await withOrg(app, org, async (q) => {
      await q.exec("insert into settings (organization_id, key, value) values ($1, 'integration.erp:csv.enabled', 'true'::jsonb)", [org]);
      const id = await queueIntegrationException(q, { source: "erp:csv", event: input.event, idempotencyKey: "outbound:r-1", reason: "timeout", payload: { direction: "outbound", input } }, t0);
      await requeueIntegrationException(q, id, t0);
    });
    await routine.run(task(org, routine.kind), depsFor(app));
    const state = await withOrg(app, org, (q) => q.one<{ s: string; n: string }>("select (select status from integration_exceptions limit 1) as s, (select count(*) from integration_events) as n"));
    expect(state).toEqual({ s: "resolved", n: "1" });
  });

  it("reconcile_integrations grava o relatório com as divergências e agenda o próximo ciclo de 1 h", async () => {
    const org = await createOrganization(app, "rf12 reconcilia");
    await withOrg(app, org, (q) => queueIntegrationException(q, { source: "erp:csv", event: "payment.updated", idempotencyKey: "o-1", reason: "falha" }, t0));
    const deps = depsFor(app);
    await reconcile.run(task(org, reconcile.kind), deps);
    const report = await withOrg(app, org, (q) => q.one<{ checked_count: number; divergence_count: number; status: string }>("select checked_count, divergence_count, status from integration_reconciliation_reports"));
    expect(report).toEqual({ checked_count: 1, divergence_count: 1, status: "completed" });
    const next = await withOrg(app, org, (q) => q.one<{ run_at: Date }>("select run_at from tasks where kind = 'reconcile_integrations'"));
    expect(next?.run_at.getTime()).toBe(deps.clock.now().getTime() + 3_600_000);
  });
});
