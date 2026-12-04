---
impact: operator_action
section: added
title: Perfil comercial, que só usa o simulador de venda
---

A equipe pode convidar pessoas com o perfil Comercial, para quem só vende. Esse perfil vê apenas o simulador de
venda, com um exemplo dos planos de escola, e recebe só a vista do cliente: nenhum custo nosso, margem, motor de
voz, agente, linha telefônica ou nome de outra pessoa da equipe. Todo o resto é recusado também pela API, não só
escondido do menu. Crédito: @AIDeepSolutions.

## Requer atenção

Aplique a migration `20261204T190000_perfil_comercial.sql` junto com a atualização: sem ela, o convite com o
perfil Comercial é recusado pelo banco.
