# Contrato de integrações

O Ozavo usa o contrato de integração v1 para receber e enviar fatos sem duplicar efeitos. Cada
evento tem `id`, `event`, `version`, `occurredAt`, `source`, `organizationId` e `data`. Uma mudança
incompatível publica outra versão; consumidores devem aceitar a versão que declararam.

## Regras

- Entrada usa o identificador externo do provedor e uma `idempotencyKey`; a repetição devolve o mesmo recibo.
- Saída usa uma chave idempotente por fato interno (`integration_events`); o identificador externo vai em `external_id`. A tabela `external_refs` já existe com isolamento por empresa, mas ainda nenhum adaptador grava nela: ela é reservada para o mapeamento entidade ↔ id externo do primeiro ERP real.
- O adaptador declara timeout e política de retentativa em `ErpConnector` (`withErpRetries` aplica os dois). Todo adaptador deve passar em `assertErpConnectorContract`.
- Hoje vão para `integration_exceptions` as entradas e saídas recusadas pelas rotas `events` e `inbound` (versão desconhecida ou formato inválido), com a entrada completa guardada. Falha de um ERP real ainda não existe: o único adaptador é o de CSV local.
- A fila de exceções é por empresa. Gestor ou administrador pode listar, reprocessar mantendo a chave, ou descartar informando o motivo. Reprocessar muda a exceção para `queued` e cria a tarefa `reprocess_integration_exceptions`; a rotina repete a entrada guardada: sucesso marca `resolved`, falha volta para `open` com `last_error`, e sem a chave da fonte nada é gravado.
- A reconciliação grava um relatório com contagem verificada e divergências; ela não altera o ERP.
- A rotina `reconcile_integrations` é acordada por tarefa agendada, compara entradas pendentes e exceções abertas e agenda o próximo ciclo de uma hora.
- Cada integração começa desligada: sem `settings.integration.<fonte>.enabled = true`, a API recusa gravar o evento.
- Horários têm a agenda como fonte de verdade. Matrícula e pagamento têm a escola/ERP como fonte de verdade. Opt-out e conversa têm o Ozavo como fonte.

## Adaptador ERP CSV v1

O adaptador de homologação `erp-csv` implementa `ErpConnector` v1 e só lê um arquivo com o cabeçalho
`external_id,student_status,payment_status`, valida cada linha e compara o estado recebido com um
mapa local. Ele não faz rede, não grava no ERP e não liga nem envia mensagens. Um ERP real só pode
ser conectado depois de homologação e de uma chave de envio explicitamente habilitada pela escola.
