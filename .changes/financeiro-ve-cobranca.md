---
impact: new_capability
section: changed
title: O financeiro vê a cobrança, só leitura, quando a empresa habilita o perfil
---

O perfil financeiro passa a ver a tela de Cobrança (débitos, tarefas e indicadores) e as rotas `GET /api/v1/collection` e `GET /api/v1/collection/indicators`, desde que a organização tenha habilitado o perfil (`profile.finance_enabled`); sem isso o menu não mostra o item e as rotas respondem 403 `profile_disabled`. Ligar ou desligar o módulo, regras, importação, prévia da régua, registros e tarefas continuam só com dono e administrador; na tela do financeiro não há nenhum botão de escrita. Os demais perfis da escola seguem sem acesso. Nada a configurar em instalações existentes. Crédito: @AIDeepSolutions.
