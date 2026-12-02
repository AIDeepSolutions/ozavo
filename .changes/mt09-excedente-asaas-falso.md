---
impact: new_capability
section: added
title: Cálculo e cobrança local de excedente de franquia com Asaas falso (MT-09)
---

Adiciona o cálculo puro de excedente por ciclo fechado (`computeOverageCharge`, `closedBillingPeriod`), o gateway de cobrança do Asaas com implementação falsa local sem rede (`createFakeAsaasOverageGateway`, `resolveAsaasOverageGateway`) e o registro idempotente por organização em `overage_charges` (`billClosedCycleOverage`, `listOverageCharges`, evento `overage_charge_created`). Somente organizações na regra `bill_overage` com preço por minuto informado geram cobrança; sem preço informado o cálculo reporta "não informado" (nunca zero), e `pause_outbound` nunca gera cobrança. A implementação real no Asaas permanece desligada sem chave. Migration aditiva: `db/migrations/20261202T090000_cobranca_excedente.sql` (com RLS). Crédito: @AIDeepSolutions.
