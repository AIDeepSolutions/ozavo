---
impact: operator_action
section: changed
title: A área de plataforma passa a exigir o papel de plataforma
---

Ser dono ou administrador da organização que administra a instalação não basta mais para abrir a área de plataforma (empresas, planos e limites da instalação, Asaas e trilha da plataforma), nem para criar chave de API que provisiona empresas. Cada pessoa tem agora um papel de plataforma separado do papel na organização: admin lê e altera, suporte só consulta, e sem papel a área não aparece e as rotas respondem 403. Quem hoje é dono ou administrador ativo da organização da plataforma recebe o papel admin na atualização, e o dono criado numa instalação nova também, então nada muda para quem já usa. O papel só é concedido pelo papel de sistema do banco; ainda não há tela para isso. Rebaixar alguém a operador ou desativá-lo na tela de equipe tira o papel de plataforma, e reativar não o devolve. Crédito: @AIDeepSolutions.

## Requer atenção

Esta versão traz a migration 20261201T180000_papel_de_plataforma.sql (coluna users.platform_role e o preenchimento dos donos e administradores atuais da plataforma). Aplique-a com o comando de migrations da instalação, como nas versões anteriores, antes de subir o painel novo: sem ela, ninguém consegue entrar no painel.

O simulador comercial continua disponível para qualquer papel da organização de plataforma e para a demo configurada. Custos e margens internos exigem o papel de plataforma admin; suporte e usuários sem papel recebem só a visão do cliente. Reativar ou promover novamente uma pessoa não restaura o acesso revogado. A demo nunca consulta custos internos.
