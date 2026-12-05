---
impact: nothing_changes
section: fixed
title: Financeiro sem o perfil habilitado não vê FinOps no menu
---

O perfil financeiro só vê os itens FinOps e Cobrança no menu depois que a organização habilita o perfil (`profile.finance_enabled`). Antes disso o painel mostra um aviso pedindo que fale com o dono ou um administrador, no lugar de uma página que só devolvia erro; as rotas já recusavam com 403 `profile_disabled`. A tarefa aberta por uma contestação aparece na visão do financeiro habilitado. Crédito: @AIDeepSolutions.
