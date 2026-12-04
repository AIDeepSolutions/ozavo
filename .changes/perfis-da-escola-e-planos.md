---
impact: operator_action
section: added
title: Perfis de gestor, atendimento, financeiro e auditor, e os planos Essencial, Crescimento e Performance
---

A equipe pode ser convidada com quatro perfis restritos: cada um vê só as próprias telas, e tudo o que não foi
liberado é recusado. A plataforma pode contratar os planos Essencial, Crescimento e Performance, com franquia de
voz, créditos de texto, envios e número de usuários; texto e envios ainda não têm canal, então só o limite aparece.
Empresas que já têm plano não mudam e não ganham limite de usuários. O preço desses planos fica "a definir" até a
plataforma informar o negociado. Crédito: @AIDeepSolutions.

## Requer atenção

Aplique a migration `20261204T150000_perfis_escola_e_planos.sql` junto com a atualização: o código novo lê as
colunas novas do plano e falha sem elas.
