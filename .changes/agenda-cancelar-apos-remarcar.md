---
impact: nothing_changes
section: fixed
title: O agente consegue cancelar um horário logo depois de remarcá-lo, na mesma ligação
---

Ao remarcar, o Cal.com troca o identificador do agendamento, e a ligação não registrava o novo: quem remarcava e pedia para cancelar em seguida ouvia que o compromisso não era dela. Agora o identificador novo passa a valer para a ligação assim que a remarcação dá certo; identificador que a ligação não conhece segue recusado. Quem já instalou não precisa fazer nada. Crédito: @AIDeepSolutions.
