-- Mensalidade por número; a do tronco é o padrão por número, com sobrescrita opcional.
alter table phone_numbers add column monthly_fee_brl numeric(10, 2) check (monthly_fee_brl >= 0);
alter table calls add column telephony_number_e164 text;
comment on column trunks.monthly_fee_brl is 'Mensalidade padrão por número do tronco, em reais; a mensalidade específica do número tem prioridade. Nulo: não informada.';
comment on column calls.telephony_number_e164 is 'Número da instalação usado na chamada para ratear a mensalidade no mês UTC; gravado no encerramento.';
-- A tarifa variável padrão aprovada é zero. Nulo antigo passa a significar o padrão zero na leitura.
alter table trunks alter column telephony_brl_per_minute set default 0;
alter table operation_settings alter column telephony_brl_per_minute set default 0;
