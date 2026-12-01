-- Custo por chamada detalhado (t498, ponto 2 da proposta t492).
-- Só acrescenta colunas anuláveis ou com padrão: nada é reescrito, e o código antigo continua funcionando.

-- 1. Extrato por componente. `null` nas linhas antigas = "não separado". A soma do extrato continua
--    sendo o custo da chamada: o medidor reparte a mesma diferença entre as partes.
alter table usage_ledger
  add column component text check (component in ('stt', 'llm', 'tts', 'realtime', 'post_call'));
comment on column usage_ledger.component is
  'Parte do custo da linha: stt (transcrição), llm (IA), tts (voz), realtime (motor de voz direta) ou post_call (rotinas depois da chamada). Nulo: linha anterior à separação.';

-- 2. Telefonia da chamada, em reais. Nulo = "não informada" (o tronco ainda não tem tarifa): nunca zero.
alter table calls
  add column telephony_cost_cents numeric(14, 4) check (telephony_cost_cents >= 0),
  add column telephony_billed_seconds integer check (telephony_billed_seconds >= 0),
  add column telephony_brl_per_minute numeric(10, 4),
  add column telephony_rounding text,
  add column usd_brl_rate numeric(10, 4);
comment on column calls.telephony_cost_cents is
  'Custo de telefonia da chamada, em centavos de real, calculado no fim: segundos cobrados (regra de arredondamento do tronco) x tarifa por minuto. Nulo: tarifa não informada.';
comment on column calls.usd_brl_rate is 'Cotação do dólar em uso quando a chamada terminou (para mostrar o valor em reais sem depender da cotação de hoje). Nulo: não informada.';

-- 3. Tarifa, arredondamento e mensalidade do tronco, informados pela tela da linha.
alter table trunks
  add column telephony_brl_per_minute numeric(10, 4) check (telephony_brl_per_minute >= 0),
  add column telephony_rounding text not null default 'minute' check (telephony_rounding in ('minute', 'second', '30_6', '6_6')),
  add column monthly_fee_brl numeric(10, 2) check (monthly_fee_brl >= 0);
comment on column trunks.telephony_brl_per_minute is 'Tarifa da operadora em reais por minuto. Nulo: não informada (vale a da organização, se houver).';
comment on column trunks.telephony_rounding is 'Como a operadora arredonda o tempo cobrado: minute (minuto cheio), second, 30_6 (30 s e depois de 6 em 6) ou 6_6.';
comment on column trunks.monthly_fee_brl is 'Mensalidade do tronco e dos números, em reais; entra no custo fixo do mês.';

create index usage_ledger_call_component_idx on usage_ledger (organization_id, call_id, component);
