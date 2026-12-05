import { integrationEnabled, reconciliationReport, scheduleIntegrationReconciliation } from "@ozavo/core";
import { z } from "zod";
import { handle } from "../../../../../server/context";

const body = z.object({ adapter: z.string().regex(/^[a-z][a-z0-9_.-]{1,79}$/), checked: z.number().int().nonnegative(), divergences: z.array(z.record(z.string(), z.unknown())).max(1000) });

/** Registra o relatório produzido por um adaptador homologado; a rota não fala com ERP nenhum. */
export const POST = handle({ configure: true, body }, async ({ q, body, deps }) => {
  if (!(await integrationEnabled(q, body.adapter))) return { disabled: true as const, adapter: body.adapter, checked: 0, divergences: 0 };
  const now = deps.clock.now();
  const id = await reconciliationReport(q, { adapter: body.adapter, checked: body.checked, divergences: body.divergences, startedAt: now, finishedAt: now });
  await scheduleIntegrationReconciliation(q, now);
  return { id, adapter: body.adapter, checked: body.checked, divergences: body.divergences.length };
});

export const GET = handle({ configure: true }, async ({ q }) => ({ reports: await q.many("select id, adapter, status, checked_count as \"checked\", divergence_count as \"divergences\", started_at as \"startedAt\", finished_at as \"finishedAt\" from integration_reconciliation_reports order by started_at desc limit 100") }));
