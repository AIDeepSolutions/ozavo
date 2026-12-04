---
impact: new_capability
section: added
title: Modelo de secretaria de matrículas e demonstração fictícia de escola
---

A criação de agente oferece o modelo Secretaria de matrículas, com consulta à base aprovada, convite para visita e encaminhamento humano. O template fictício Colégio Exemplo e o seed idempotente servem à demonstração fictícia, local ou na empresa de demonstração existente, sem criar usuários ou ativar linha. A reserva valida o ID antes de confirmar e registra pendência humana em falhas de gravação. O Google consulta novamente a disponibilidade antes de gravar, com operações serializadas por calendário no banco. A trava protege as operações feitas por esta instalação; alterações externas ao Ozavo ainda exigem homologação do provedor. Crédito: @AIDeepSolutions.
