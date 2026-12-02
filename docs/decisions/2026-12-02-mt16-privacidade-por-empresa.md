# MT-16: política de privacidade por empresa e vedação de biometria de voz

## Escopo e padrões

Esta é uma decisão de produto, não uma interpretação jurídica. Preserva os prazos existentes e
expõe o que acontece sem configuração. Nenhum prazo abaixo é apresentado como exigência legal.

| Dado | Padrão | Configuração por empresa |
|---|---|---|
| Áudio cifrado | 90 dias | 90–3650 dias |
| Transcrição e derivados | Sem expurgo automático | 30–3650 dias ou sem prazo |
| Notas pessoais do agente | 90 dias | 30–365 dias; nunca mais que a transcrição |
| Dados pessoais adicionais das chamadas | Expurgo adicional desligado | 30–3650 dias ou desligado |

O padrão sem prazo da transcrição e o expurgo adicional desligado evitam iniciar uma exclusão
nova silenciosamente numa instalação existente. O dono/administrador escolhe pela tela, com
confirmação explícita antes de ativar ou reduzir um prazo que apaga.

O prazo pessoal é contado do **fim da chamada**, somente em chamadas encerradas. Ele usa o
apagamento já existente, limitado aos ids das chamadas vencidas: retira o telefone do interlocutor,
contexto de entrada, transcrição, resumo, evidências, textos da análise, dados de ferramentas,
aprovações, avisos, pendências e notas vinculadas às chamadas. Também remove o áudio local/remoto
pela fila existente; portanto pode encurtar os prazos próprios do áudio e da transcrição.
As pendências ligadas às chamadas vencidas perdem seu texto mesmo se abertas. Chamadas recentes
do mesmo telefone e notas/pendências sem ligação com as chamadas vencidas não são apagadas por
esse filtro; as notas conservam seu prazo próprio.

Continuam os fatos do serviço (horário, duração, custo, indicadores), a lista de não ligar e a
auditoria da organização. Backups já feitos e dados enviados a terceiros ficam fora do alcance
do expurgo. Não é uma promessa de apagar todo dado pessoal da instalação. Contas de usuários,
configuração, documentos da base de conhecimento e cadastros externos não entram nesta política
de chamadas. A exclusão a pedido da pessoa permanece disponível e tem alcance próprio.

## Integração e isolamento

`privacy.personal_data_retention_days` e `privacy.declared_legal_basis` usam `settings`, com
`organization_id`, RLS habilitada/forçada e acesso via `withOrg`. Não existe mudança de schema.
As rotas só aceitam dono/administrador da empresa da sessão; não recebem organization_id do
corpo. A rota genérica de settings não conhece estas chaves. Os testes usam o papel de aplicação
sujeito a RLS e outra empresa como controle.

A declaração é texto editável de até 500 caracteres, vazio até a empresa declarar. O produto
registra o que o controlador declarou sobre a base legal (art. 7º), sem catálogo que aprove uma
escolha nem validação jurídica. A auditoria guarda apenas quem atualizou e se há declaração;
não copia texto livre para o registro imutável. A responsabilidade pela base e pelos avisos segue
com o controlador, conforme a decisão da Fase 4.

O expurgo roda pela fila, sem polling: imediato ao configurar, depois diário; uma trava por
empresa/tipo evita duplicar correntes. O bootstrap na partida recupera expurgos pessoais e de
transcrição com prazo configurado. A marca `erased_at` e as travas existentes impedem que
processamento posterior recoloque texto; a marca também invalida os links de áudio.

## Cerca contra biometria

Continua proibido extrair impressão vocal, embedding biométrico ou identificar/verificar uma
pessoa pela voz, conforme a decisão de produção da Fase 4. Transcrição, síntese e embeddings de
texto da base de conhecimento continuam permitidos.

`fences/no-voice-biometrics.test.ts` examina código, scripts, SQL e manifestos/locks de dependências,
incluindo caminhos, normalizando caixa, acentos e separadores. Reprova marcadores conhecidos
(voiceprint, speaker identification/verification/recognition/embedding, voice biometrics e
identificação por voz, entre outros) e bibliotecas com capacidade de identificar locutores
(resemblyzer, speechbrain, pyannote). Não permite introduzi-las sob pretexto de outro uso.
A fixture contém implementação e dependência proibidas e um exemplo permitido de transcrição/TTS.
Dicionários, documentação em Markdown e a própria cerca/fixtures não são implementação de
biometria e ficam fora da varredura. Novas grafias, código ofuscado e serviços genéricos exigem
revisão humana: a cerca é uma proteção mecânica, não prova semântica completa.


### Revisão MT-16 (rodada 2)

Pendências expurgadas por prazo podem ser fechadas, mas não recebem nova nota de fechamento.
A trava reconhece os marcadores de apagamento (inclusive o legado) e `calls.erased_at`.
Pendências, avisos, aprovações e payloads de tarefas usam um marcador neutro de dados pessoais;
o resumo da chamada mantém o marcador específico de resumo. No histórico, prazo pessoal vazio
é apresentado como expurgo adicional desligado, coerente com os demais prazos independentes.

A cerca também inspeciona `Dockerfile` e suas variantes, nomes de caminhos e formas usuais de
identificação, verificação, reconhecimento e cadastro de voz/interlocutor, além dos modelos
conhecidos. Fixtures negativas cobrem esses grupos; o healthcheck com `awk` segue permitido.
Continua sendo uma cerca lexical: novos marcadores e serviços genéricos exigem revisão humana.
