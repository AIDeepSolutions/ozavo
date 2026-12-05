---
impact: nothing_changes
section: fixed
title: Interromper o agente não encerra mais a ligação por teto de custo antes da hora
---

Quando a pessoa fala por cima do agente, o pedido ao modelo é cortado e o provedor não informa quanto ele custou, então o custo é estimado. A estimativa contava cada byte do pedido como um token e somava a resposta inteira que não chegou a ser gerada, cerca de três vezes o gasto de entrada, e ligações curtas com interrupções eram encerradas pelo teto de custo. Agora a estimativa usa os tokens do texto enviado e o que o modelo gerou até o corte, ainda ao preço de reserva, acima do preço real. O custo continua medido e o teto do agente continua valendo. Nada a configurar. Crédito: @AIDeepSolutions.
