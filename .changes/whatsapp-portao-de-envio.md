---
impact: nothing_changes
section: fixed
title: WhatsApp não envia para quem pediu para sair, para a lista de não contatar nem fora do horário
---

Toda mensagem de WhatsApp, pelo número conectado por QR Code, pelo webhook ou pelo DeskcommCRM, passa antes por um portão único: contato que pediu para sair do funil, número na lista de não ligar e mensagem a contato fora da janela de horário da política de saída (09:00 às 20:00 no fuso da empresa, se ela nunca mudou) são recusados, sem envio. A ferramenta do agente diz ao modelo que nada foi enviado, e o aviso recusado fica como falha com o motivo, sem o telefone inteiro. Aviso interno para a equipe sai a qualquer hora, mas também respeita a lista de não ligar. Crédito: @AIDeepSolutions.
