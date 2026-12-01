import { getTelephonyAllocation, PURGED_SUMMARY_TEXT, storedCallAnalysisSchema } from "@ozavo/core";
import { handle, notFound } from "../../../../../server/context";
import { CALL_COLUMNS } from "../../../../../server/shapes";

export const GET = handle({}, async ({ q, params, deps }) => {
  const call = await q.one<Record<string, unknown> & { analysis: unknown; summary: string | null }>(
    `select ${CALL_COLUMNS}, a.max_call_seconds as "maxCallSeconds", a.cost_ceiling_cents as "costCeilingCents",
            c.analysis, c.erased_at is not null as "erased",
            c.telephony_cost_cents::float8 as "telephonyCostCents", c.telephony_billed_seconds as "telephonyBilledSeconds", c.telephony_brl_per_minute::float8 as "telephonyBrlPerMinute",
            c.telephony_rounding as "telephonyRounding", c.usd_brl_rate::float8 as "usdBrlRate"
       from calls c left join agents a on a.id = c.agent_id where c.id = $1`,
    [params.id],
  );
  if (!call) throw notFound();
  // O extrato da chamada por componente, em micro-centavos de dólar. `component` nulo é a linha de antes da separação.
  const parts = await q.many<{ component: string | null; microcents: string; characters: number }>(
    "select component, coalesce(sum(cost_microcents), 0)::text as microcents, coalesce(sum(tts_characters), 0)::int as characters from usage_ledger where call_id = $1 group by component",
    [params.id],
  );
  // A análise é lida com o schema de `core`. Fora da forma, a tela diz que não pôde ler, e o
  // detalhe continua de pé: nada do `jsonb` cru chega à tela.
  const parsed = call.analysis === null ? null : storedCallAnalysisSchema.safeParse(call.analysis);
  // O resumo que saiu pelo prazo de guarda é um marcador no banco. A tela não mostra o marcador: ela
  // diz, no idioma de quem lê, que o resumo saiu com o prazo.
  const summaryPurged = call.summary === PURGED_SUMMARY_TEXT;
  const allocation = await getTelephonyAllocation(q, params.id!, deps.clock.now());
  return {
    ...call,
    telephonyMonthlyShareCents: allocation.monthlyShareCents,
    telephonyMonthlyShareProvisional: allocation.provisional,
    summary: summaryPurged ? null : call.summary,
    summaryPurged,
    costBreakdown: parts.map((part) => ({ component: part.component, usdMicrocents: Number(part.microcents), characters: part.characters })),
    analysis: parsed?.success ? parsed.data : null,
    analysisUnreadable: parsed !== null && !parsed.success,
  };
});
