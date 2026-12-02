# Planos, franquia, cadência e FinOps

Este guia descreve o que a Fase 3 colocou no produto: o plano contratado por organização, a
medição da franquia em tempo real, o limite de chamadas ao mesmo tempo, a redução de cadência por
excesso de chamadas curtas, o limite de caracteres por turno e a tela de FinOps. Tudo se configura
pela tela **FinOps** do painel; nada se liga por variável de ambiente.

Organização sem plano continua exatamente como antes: nada é limitado nem alertado.

## Plano contratado

O catálogo mora no código (`PLAN_CATALOG`, em `packages/core/src/plans.ts`), e cada organização
guarda em `plan_subscriptions` a cópia dos valores em vigor.

| Plano | Mensalidade | Franquia | Chamadas ao mesmo tempo |
|---|---|---|---|
| Starter | R$ 497,00 | 300 min | 2 |
| Pro | R$ 997,00 | 750 min | 3 |
| Growth | R$ 1.497,00 | 1.500 min | 4 |
| Scale | R$ 1.997,00 | 2.500 min | 8 |
| Personalizado | informada | informada | informada |

Preço e franquia vêm da especificação comercial recebida em 2026-11-16. O número de chamadas ao
mesmo tempo **não** está na especificação: é o padrão desta versão (veja "Decisões em aberto").

O único caminho que grava o plano é `setPlanSubscription`. A tela chama por
`PUT /api/v1/finops/plan`, e só a organização que administra a instalação (`organizations.platform`)
grava: dono ou administrador de uma empresa cliente lê o plano e os limites de operação, mas recebe
403 `platform_only` ao tentar trocá-los. Sem isso, a própria empresa escolheria o Personalizado com
franquia ilimitada ou afrouxaria a cadência reduzida. O provisionamento por API (`POST /api/v1/tenants/provision`) chama a
mesma função quando o `plan.code` é do catálogo (`starter`, `pro`, `growth`, `scale`): a empresa já
nasce com a franquia, na regra de pausar as ligações de saída. Um código fora do catálogo fica só
como vínculo no perfil da empresa, e ela segue sem plano. Ainda não existe tela da plataforma para
trocar o plano de outra empresa: hoje isso se faz pelo provisionamento. A [integração nativa com o Asaas](asaas-nativo.md) também contrata e troca planos, inclusive
Personalizado, pela mesma função e sem orquestrador externo. Cada troca
grava o evento de organização `plan_changed`.

O ciclo é mensal e começa no dia de `cycle_started_on`. Quem começou no dia 31 renova no último dia
dos meses mais curtos.

## Franquia e alertas

O consumo é a duração das ligações atendidas no ciclo, do atendimento ao fim; a que está em curso
conta até agora. A chamada simulada pelo painel não consome.

- A cada medição da chamada (no máximo uma vez a cada 30 segundos) e a cada tentativa de ligação de
  saída, `checkUsageAlerts` confere a franquia.
- Ao cruzar **80%** e **100%**, sai um aviso no painel e o evento `plan_usage_alert`. Um aviso por
  limiar e por ciclo (`usage_alerts`).
- Com a franquia esgotada, vale a regra de excedente da organização:
  - `pause_outbound`: as ligações de saída são recusadas com `plan_quota_exhausted` até o próximo
    ciclo, e nenhuma cobrança de excedente é gerada;
  - `bill_overage`: as ligações continuam, e os minutos além da franquia entram como receita de
    excedente, pelo preço por minuto informado. Ao fechar o ciclo, `billClosedCycleOverage`
    (`packages/core/src/overage-billing.ts`) calcula o excedente em centavos (por minuto começado),
    valida o período canônico da assinatura atual (inclusive backfill) e gera uma única linha por
    organização/ciclo pelo gateway do Asaas (usando o Asaas falso local sem rede
    quando não há chave) e grava o estado em `overage_charges` (com RLS por organização). Se o preço
    por minuto não estiver informado, o cálculo devolve `"não informado"` e nenhuma cobrança de zero
    é gerada. Veja também [asaas-nativo.md](asaas-nativo.md).
- A suspensão da empresa não extingue a cobrança de excedente de um ciclo já fechado; essa cobrança continua devida na regra `bill_overage`.
- Preço fracionário é inválido (`"não informado"`); total acima de 2.147.483.647 centavos retorna `amount_out_of_range` antes do gateway.
- Ligação **recebida** nunca é recusada por franquia: quem ligou não fica sem atendimento.

O extrato (`usage_ledger`) ganhou a coluna `tts_characters`, com os caracteres mandados à síntese
de voz em cada linha.

## Chamadas ao mesmo tempo

`checkPacingAllowed` roda depois de `checkOutboundAllowed`, na mesma transação que cria a chamada.
Dois tetos seguram a ligação de saída a mais, com a recusa `concurrency_limit`:

- **da organização**: o `max_concurrent_calls` do plano;
- **da conta do provedor de síntese** (Cartesia): um número só, da instalação, o valor que a
  organização da plataforma informa em FinOps → Limites de operação (`takeProviderSlots`, em
  `packages/core/src/provider-slots.ts`). Ele conta as chamadas vivas de todas as organizações,
  recebidas e de saída, de qualquer processo de voz, porque todas dividem a mesma conta no provedor.
  O recado da caixa postal e a chamada simulada não usam o provedor e não contam. A conferência
  roda sob uma trava consultiva global (`pg_advisory_xact_lock`) na mesma transação que grava a
  chamada, então duas empresas ligando juntas não furam a última vaga. A vaga é a própria linha em
  `calls`: ela volta quando a chamada termina ou falha antes de conectar, e uma linha presa (o
  processo caiu) deixa de contar depois do maior tempo máximo de chamada dos agentes, mais 2
  minutos. Vazio é "sem limite por aqui". O valor da própria organização, se houver, só aperta o
  teto para ela.

A ligação **recebida** (operadora e WhatsApp) também passa pelas vagas do provedor. No teto, quem
liga pela operadora ouve sinal de ocupado, e a do WhatsApp continua tocando no celular; nos dois
casos a chamada fica recusada com o motivo `provider_limit_reached`, o evento `call_refused` e um
aviso no painel. Nunca uma chamada atendida e muda.

A recusa fica gravada como chamada `refused` com o evento `call_refused`, como qualquer recusa da
política de saída. Não há fila de espera: quem pediu a ligação recebe o código e tenta de novo.

## Redução de cadência por chamadas curtas

A rotina `watch_short_calls` confere, a cada 15 minutos enquanto a organização faz ligações de
saída, as ligações do dia **por linha e pela empresa inteira** (todas as linhas somadas, quando há
mais de uma). Quando mais de 1.000 ligações de saída foram feitas no dia e 75% ou mais delas foram
curtas:

- a linha entra em `cadence_breakers` para aquele dia; a empresa inteira entra com a linha `*`
  (`WHOLE_ORGANIZATION`), e então cada linha dela fica reduzida;
- sai um aviso crítico no painel e o evento `cadence_reduced`;
- até o fim do dia, a linha só faz o número de ligações por hora informado em FinOps (padrão: 60), e
  a ligação a mais é recusada com `cadence_reduced`.

A redução acaba sozinha na virada do dia, no fuso da organização.

O que conta como **curta** fica em FinOps → Limites de operação (só a plataforma grava), com o
padrão literal da especificação:

| Campo | Padrão | O que faz |
|---|---|---|
| `shortCallSeconds` | 6 | Segundos de conversa abaixo dos quais a ligação é curta |
| `shortCallInclusive` | não | Com sim, a ligação de exatamente esse tempo também conta (até, em vez de menos de) |
| `shortCallCountsUnanswered` | sim | A ligação de saída não completada conta como curta, com duração 0 |

Os números (6 s, 75%, 1.000 por dia, por tenant e por tronco) vêm da especificação do produto
recebida em 2026-11-16 (seção 6), que cita o Despacho 100/2026 da Anatel e fala em "duração inferior
a 6 segundos". O texto do despacho não foi conferido por quem escreveu este guia, inclusive se a
ligação não completada conta e se a fronteira é exclusiva: por isso os três campos acima existem.

Para o disjuntor ter efeito, o limite diário por linha da política de saída (`daily_cap_per_line`,
em Configurações → Ligações de saída) precisa passar de 1.000 ligações: com um teto menor, a linha
nunca chega ao volume que dispara a regra, e quem a protege é o próprio teto.

## Limite de caracteres por turno

No motor em pipeline (Deepgram, OpenRouter e Cartesia), o turno do agente tem alvo de 120 a 160
caracteres. A instrução pede isso ao modelo, e o limitador suave
(`packages/voice-engine/src/pipeline/turn-guard.ts`) garante:

- até 160 caracteres, o texto passa como chega;
- passou de 160, a frase em curso ainda termina, até 200;
- se não termina, o turno acaba na última palavra inteira antes de 160.

Nunca corta no meio de uma palavra. Os motores de voz direta não passam por aqui.

## Tela de FinOps

`GET /api/v1/finops` devolve o resumo do ciclo em curso: minutos usados contra a franquia,
ligações atendidas, caracteres de síntese, custo dos provedores, custo de telefonia, receita
(mensalidade mais excedente), margem bruta e custo por minuto contra a meta de R$ 0,28.

O custo dos provedores vem do extrato, que é medido em dólar. Para virar real, quem opera informa a
cotação; a tarifa variável por minuto é configurável, com padrão zero. Sem cotação, a tela mostra
"Sem dado" na margem em vez de um número errado.

## Simulador de venda

Tela **Plataforma › Simulador de venda** (`/platform/simulator`), para o comercial usar na frente
do cliente. Entra quem é da organização da plataforma, em qualquer papel, e a empresa de
demonstração configurada (somente a visão do cliente). Outras empresas são recusadas
(`platform_only`).

`POST /api/v1/platform/simulator` recebe ligações por mês, duração média, % atendidas e,
opcionais, pico ao mesmo tempo, gasto mensal de hoje do cliente, taxa de implantação e preço do
minuto excedente. A conta (`simulateSale`, em `packages/core/src/sales-simulator.ts`):

- minutos por mês = ligações × % atendidas × duração, arredondado para cima;
- para cada plano do catálogo: mensalidade + minutos além da franquia × preço do excedente;
- recomenda o menor total entre os planos que aguentam o pico; acima de todos, Personalizado;
- gasto do 1º ano = implantação + 12 × mensalidade; economia, retorno do 1º ano e prazo para a
  economia pagar a implantação.

Nada é inventado: valor que o comercial não informou fica "Não informado" (`null`), nunca zero.
Os preços são os do catálogo (especificação de 2026-11-16); a taxa de implantação é a da opção C
da proposta comercial, como item à parte, e não tem valor padrão.

Nosso custo e a margem (`internal`) só vão na resposta para dono ou administrador da plataforma,
decidido na rota: operador da plataforma e qualquer papel da demo recebem `internal: null`,
sem consultar custo. Outras empresas clientes são recusadas.
Nunca vão ao cliente; a tela os mostra num bloco fechado, "não mostrar ao cliente".

Como o custo por minuto é derivado (`costPerMinuteFromInstallation`): o simulador estima uma
venda futura, então usa a média do mês UTC em andamento da instalação inteira
(`getInstallationCosts`, a mesma conta do FinOps da plataforma):

- custo do mês = provedores (extrato em dólar × cotação) + telefonia por minuto gravada na chamada
  + mensalidade de todos os números + VPS + taxas do Asaas do mês;
- custo por minuto = custo do mês ÷ minutos falados no mês;
- custo estimado da proposta = minutos por mês da proposta × custo por minuto; margem = mensalidade
  estimada − esse custo.

É custo médio, com custo fixo: com mais clientes, o custo fixo por minuto cai. O mês em andamento
é provisório: o rateio da mensalidade dos números muda a cada ligação que termina. A tarifa de
telefonia por minuto tem padrão zero e é configurável na Linha; mensalidade de número não
informada, VPS ou Asaas do mês sem valor, cotação ausente ou mês sem minuto deixam o custo por
minuto sem número, e a tela diz qual parcela falta.

## O que ficou de fora

- **Painel consolidado de todas as organizações.** A tela é por organização. Uma visão que
  atravessa organizações precisa de um papel de administrador da plataforma, que ainda não existe.
- **Fila de espera de ligações de saída.** O teto recusa; não enfileira.
- **Prioridade de fila por plano** (Growth, Scale). Depende da fila acima.
- **Voz clonada como adicional do plano Pro.** Não há cobrança de adicional.
- **Liberar a cadência reduzida antes do fim do dia.** Hoje ela só acaba sozinha.
- **Fala do agente abaixo de 50% do tempo da chamada.** O limite de caracteres ajuda, mas a
  proporção não é medida.

## Decisões em aberto

Estes pedidos seguem o formato do [`GOVERNANCE.md`](../../GOVERNANCE.md). Enquanto ninguém
responde, vale o padrão indicado.

### Decisão: quantas chamadas ao mesmo tempo cada plano inclui?

**Quem decide:** dono do projeto
**O que está parado esperando:** nada; o padrão já está em uso.

- **A.** Starter 2, Pro 3, Growth 4, Scale 8. Custo: nenhum, é o que está no código.
- **B.** Outros números, definidos pelo comercial. Custo: uma linha em `PLAN_CATALOG`; quem já
  contratou mantém o valor gravado até trocar de plano.
- **C.** Sem teto por plano. Custo: um cliente pequeno pode ocupar a conta inteira do provedor de
  síntese.

**Recomendação:** A, até o comercial fechar os números.
**Se ninguém responder em 14 dias, vale:** A.

### Decisão: quem pode trocar o plano de uma organização?

**Quem decide:** dono do projeto
**O que está parado esperando:** a venda como serviço para vários clientes.

- **A.** Dono e administrador da própria organização, como toda configuração. Custo: num serviço
  para vários clientes, o cliente consegue trocar o próprio plano pela tela.
- **B.** Só um administrador da plataforma, ou a API de provisionamento. Custo: exige o papel de
  administrador da plataforma.
- **C.** Não fazer. Custo: o plano só mudaria por acesso direto ao banco, o que a regra de
  configuração por tela não aceita.

**Recomendação:** B, quando o papel existir; até lá, A.
**Se ninguém responder em 14 dias, vale:** A.

### Decisão: o teto da conta do provedor de síntese é um número da instalação ou de cada organização?

**Quem decide:** mantenedores
**O que está parado esperando:** nada; o padrão já está em uso.

- **A.** Cada organização informa o teto, e a conta das chamadas em curso é de todo o processo de
  voz. Custo: organizações que dividem a mesma conta precisam informar o mesmo número.
- **B.** Um número só, da instalação. Custo: precisa de uma configuração que não pertence a
  nenhuma organização, e de quem possa alterá-la.
- **C.** Não fazer. Custo: disparo em lote esbarra no limite do provedor e a chamada falha depois
  de atendida.

**Recomendação:** A agora; B junto com o papel de administrador da plataforma.
**Se ninguém responder em 14 dias, vale:** A.
**Resolvida em 16/11/2026:** B. O papel de plataforma passou a existir (só a plataforma grava os
limites), e o valor dela virou o teto da instalação. A auditoria de 16/11 mostrou o custo de A: uma
empresa sem o número informado ficava sem limite, e a ligação recebida não contava.

### Custo completo da instalação (só Plataforma › FinOps)

Informe **VPS / infraestrutura no mês** e **Taxas totais do Asaas no mês**, em reais. No Asaas,
use a soma efetiva das taxas cobradas naquele mês no extrato, não o faturamento nem um percentual.
O formulário grava o mês UTC indicado no título e mantém os meses anteriores. Vazio significa
**não informado**; escreva zero somente quando tiver confirmado que não houve custo.

O bloco soma provedores (pela cotação da plataforma), telefonia gravada nas chamadas do mês,
mensalidades dos troncos, VPS e taxas do Asaas. Divide pelos minutos falados da instalação inteira,
incluindo uso da própria plataforma. Mensalidades são integrais, sem proporção pelos dias decorridos.
Sem minutos, sem cotação ou com qualquer parcela ausente, não calcula o custo real por minuto.
Número sem mensalidade informada deixa a parcela não informada. Chamada antiga sem custo
gravado só impede o total quando existe tarifa variável não zero configurada. Um mês sem chamadas telefônicas tem custo de telefonia zero por
não haver consumo; isso não preenche nem supõe uma tarifa. Provedores continuam usando os preços
de tabela, não uma conferência automática com faturas. Compare com a meta de R$ 0,28/min.

Esse bloco usa o mês do calendário UTC. A tabela por empresa logo abaixo mantém o ciclo de
assinatura de cada uma e a margem variável, por isso seus totais podem ter cortes diferentes.
VPS e Asaas só aparecem na plataforma, sem campos novos nas respostas de FinOps do cliente.

**Transição do custo de telefonia por chamada:** no FinOps do ciclo da empresa, basta uma chamada
telefônica sem custo gravado para a estimativa do ciclo inteiro usar minutos × tarifa da organização
(ou da plataforma, na visão administrativa). As tarifas individuais dos troncos voltam a valer
quando todas tiverem custo gravado. O bloco de instalação preserva os custos gravados e deixa o
total desconhecido se faltarem chamadas, em vez de substituir o mês pela tarifa única.

#### Telefonia por número e rateio no detalhe (decisão de 01/12/2026)

A tarifa **variável** por minuto tem padrão zero e continua configurável em Linha. A mensalidade
não tem valor padrão: informe a mensalidade por número na linha, ou um valor específico em
**Corrigir número**. Vazio no número herda o da linha; ambos vazios permanecem não informados.
O número de canais não multiplica a mensalidade. O custo do mês soma cada número uma vez,
incluindo números sem uso; o padrão da linha não é uma segunda mensalidade a somar.

O detalhe mostra o rateio fixo = mensalidade do número ÷ chamadas telefônicas atendidas e encerradas
do número no mês UTC do atendimento. Outras mídias, recusadas e chamadas em andamento não entram
no divisor. Durante o mês, o rateio é provisório e muda com novas chamadas. Depois do mês, deixa de ser marcado como provisório, mas encerramentos tardios
ainda podem alterar o divisor. O valor continua usando a configuração atual da mensalidade, sem congelamento de fatura.
Números removidos não têm mais mensalidade consultável no detalhe histórico. A parcela não é gravada
como custo variável e não é somada outra vez no total mensal. Sem chamadas, mantém a mensalidade no
mês, com rateio por chamada e custo por minuto indisponíveis.

A regra anterior "tarifa não informada" foi substituída pelo padrão zero somente para a tarifa
variável. A mensalidade continua desconhecida quando não preenchida. Chamadas antigas sem custo
variável gravado contam zero se não há tarifa não zero configurada na organização/troncos; se há,
o custo mensal da instalação permanece desconhecido até haver medição suficiente.

O rateio distribui os centavos restantes na ordem de atendimento e id da chamada, de modo que
a soma dos valores exibidos feche exatamente com a mensalidade do número.

### Empresa de demonstração

A exceção comercial usa `SALES_SIMULATOR_DEMO_ORGANIZATION_ID` no ambiente do
**processo do painel**. Padrão vazio ou UUID inválido não libera ninguém. Informe
somente o UUID da empresa de demonstração já existente e reinicie o painel.
Nenhuma migration, login novo ou papel de plataforma é necessário. Para desligar,
remova a variável e reinicie. Somente o simulador é liberado; a demo nunca consulta
custos da instalação e sempre recebe `internal: null`, em todos os papéis.
