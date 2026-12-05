-- Chave de acionamento por linha (t921): uma linha cadastrada só entra na configuração do
-- Asterisk (registro, identificação e saída) quando está ligada. A coluna só acrescenta.
--
-- As linhas que já existem ficam LIGADAS (o padrão do banco é `true`): nada muda para quem já instalou,
-- e a Telera continua exatamente como está. A linha nova criada pela tela/API nasce DESLIGADA: o
-- padrão da API é `false`, e ligar é um ato registrado (`trunk_activation_changed`, com o ator).
--
-- Volta ensaiada: alter table trunks drop column enabled;
alter table trunks add column enabled boolean not null default true;
