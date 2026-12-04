---
impact: new_capability
section: added
title: Captura de leads em modo teste, com formulário da escola e resposta só simulada
---

A tela Leads liga, por empresa, um formulário público da escola (adulto, telefone, e-mail opcional, interesse, unidade e série, com autorização obrigatória na versão do aviso de privacidade, limite por endereço e armadilha para robô) e a entrada `POST /api/v1/hooks/lead`, com origem, campanha, UTM e `Idempotency-Key`. O mesmo telefone vira sempre o mesmo contato do funil, sem segunda resposta aberta. Falhas ficam registradas e são reprocessadas sem duplicar contato. A resposta rápida é só um item numa fila simulada, com prioridade e janela configuráveis: nada é enviado nem ligado. Nasce desligada; o apagamento e a exportação do titular passam a incluir o contato do funil. Crédito: @AIDeepSolutions.
