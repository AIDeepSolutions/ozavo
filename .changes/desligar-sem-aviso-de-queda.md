---
impact: nothing_changes
section: fixed
title: Desligar a conversa de teste não mostra mais o aviso de conexão caída
---

Em Chamadas, Falar com o agente, apertar Desligar mostrava "A conexão com o serviço de voz caiu" ao lado de "Chamada encerrada", porque o fechamento da conexão depois do desligamento era lido como queda. Agora esse fechamento conta como desligamento pela pessoa, e o aviso só aparece quando a conexão cai sem ninguém desligar. Nada a fazer em instalações existentes. Crédito: @AIDeepSolutions.
