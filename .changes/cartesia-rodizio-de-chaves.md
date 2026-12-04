---
impact: new_capability
section: added
title: A síntese de voz passa para uma chave de reserva da Cartesia quando a conta fica sem crédito
---

No motor em pipeline, quando a Cartesia responde que a conta da chave em uso ficou sem crédito ou cota (`quota_exceeded`, ou 402), a síntese passa para a chave de reserva seguinte, sem derrubar a ligação. A fala que ainda não começou a tocar sai inteira pela reserva; a que já começou não é repetida, e a seguinte já sai pela reserva. Texto de erro que só cita cota, um 503 ou uma voz inválida não trocam de chave. As reservas são opcionais, no processo de voz (`CARTESIA_API_KEY_BKP1` e `CARTESIA_API_KEY_BKP2`); a principal continua sendo a chave do motor. A chave ativa vale para as ligações seguintes, e a principal volta a ser tentada depois de uma hora ou no reinício do processo. Outros erros (rede, 5xx, voz inválida, limite de concorrência) não trocam de chave. Cada troca aparece na linha do tempo (`provider_key_rotated`, só a posição: principal, backup 1, backup 2), vira aviso no painel e uma linha de log `cartesia key rotated`; nenhuma chave aparece em log, evento ou aviso. Sem reservas, nada muda. Quem já instalou não precisa fazer nada. Crédito: @AIDeepSolutions.
