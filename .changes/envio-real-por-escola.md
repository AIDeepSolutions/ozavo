---
impact: operator_action
section: added
title: Envio real por escola e confirmação do contato nos leads
---

O envio real (mensagens e ligações) agora fica atrás de uma chave por escola em Configurações, desligada por padrão, e passa a ser exigida por todo envio de WhatsApp, inclusive avisos, mensagem de teste e visitas; a captura de leads agora exige a confirmação do próprio contato por um link enviado no WhatsApp (double opt-in), e o `POST /api/v1/hooks/lead` só cria o contato na hora quando o integrador envia `confirmContact: true`. Crédito: @AIDeepSolutions.

## Requer atenção

Para que os avisos e mensagens voltem a sair, ligue "Envio real" em Configurações em cada escola. Integrações que chamam `POST /api/v1/hooks/lead` devem enviar `confirmContact: true` se o contato já confirmou no sistema delas; sem isso a captura fica aguardando a confirmação do contato.
