/**
 * Variáveis de ambiente que o produto pode ler. A cerca `env-vars-have-defaults` reprova qualquer
 * outra. Para entrar aqui a variável precisa de uma das duas marcas:
 *
 * - `generated`: o instalador (`install/install.sh`) gera o valor; ninguém digita.
 * - `default`: tem valor padrão (em `loadConfig` ou no ponto de leitura); a instalação sobe sem ela.
 *
 * Configuração que o operador escolhe não é variável de ambiente: mora em `settings` e tem tela.
 */
export const ENV_ALLOWLIST: Record<string, "generated" | "default"> = {
  S3_ENDPOINT: "default",
  S3_BUCKET: "default",
  S3_REGION: "default",
  S3_ACCESS_KEY_ID: "generated",
  S3_SECRET_ACCESS_KEY: "generated",
  DATABASE_URL: "generated",
  OZAVO_SECRET_KEY: "generated",
  PUBLIC_URL: "generated",
  ARI_PASSWORD: "generated",
  POSTGRES_PASSWORD: "generated",
  // Conexão do papel de sistema (login, fila, roteamento) e o token entre painel e worker de voz:
  // os dois saem de `install/_common.sh`.
  SYSTEM_DATABASE_URL: "generated",
  INTERNAL_TOKEN: "generated",
  // IP público da VPS, descoberto pelo instalador; vai no `from_domain` dos troncos gerados.
  PUBLIC_IP: "generated",
  // Senhas dos papéis `ozavo_app` e `ozavo_system`; só o comando de migrations as recebe.
  // Segredo do agente de atualização (`install/agent.sh`): só com ele a rota do agente responde.
  // Fica em `deploy/.env` e o Compose o entrega só ao painel; voz e rotinas não o recebem.
  UPDATE_AGENT_TOKEN: "generated",
  // Chave com que painel, voz e rotinas falam com o WAHA da instalação (WhatsApp por QR Code). Fica
  // em `deploy/.env`, e o Compose a entrega só a esses três serviços; o WAHA recebe só o hash.
  WAHA_API_KEY: "generated",
  // Token com que o processo de voz fala com o WaCalls (ligação pelo WhatsApp). Fica em `deploy/.env`,
  // e o Compose o entrega só à voz e ao `wacalls`; o painel nunca o recebe.
  WACALLS_API_TOKEN: "generated",
  APP_DB_PASSWORD: "generated",
  SYSTEM_DB_PASSWORD: "generated",

  ARI_URL: "default",
  ARI_APP: "default",
  ARI_USERNAME: "default",
  AUDIOSOCKET_PORT: "default",
  RTP_START: "default",
  RTP_END: "default",
  PANEL_PORT: "default",
  // Proxies confiáveis à frente do painel (padrão 0; o instalador grava 1 com o Caddy do Ozavo recebendo o visitante, 2 atrás do proxy do operador): decide de onde ler o IP do cliente.
  TRUSTED_PROXY_HOPS: "default",
  VOICE_INTERNAL_URL: "default",
  // Porta da API interna do processo de voz (8090) e arquivo de troncos que ele gera para o Asterisk.
  VOICE_INTERNAL_PORT: "default",
  // Porta do WebSocket da chamada pelo navegador (8091), só na rede interna; o Caddy do Ozavo a entrega em /voice-ws.
  VOICE_WEB_PORT: "default",
  ASTERISK_TRUNKS_FILE: "default",
  // TEMPORÁRIO (Telera, 25/11/2026): na produção, servidores cuja linha pode ficar sem TLS. O preparo de produção grava (vazio = só TLS); ausente = instalação comunitária, sem restrição. Ver docs/decisions/2026-11-25-udp-temporario-telera.md.
  OZAVO_UDP_ONLY_HOSTS: "generated",
  // Pasta das gravações de chamada (/recordings): a voz grava, o painel lê e as rotinas apagam pelo prazo de guarda.
  RECORDINGS_DIR: "default",
  // Usuário e grupo do Asterisk dentro do contêiner dele (1000): dono do arquivo de troncos.
  ASTERISK_UID: "default",
  ASTERISK_GID: "default",
  // Opcional: só o comando de migrations recebe a credencial do dono do schema.
  MIGRATION_DATABASE_URL: "default",
  // Definidas pela imagem (Dockerfile) e pelo Node; fora de contêiner valem os padrões.
  APP_VERSION: "default",
  // Exceção t509 autorizada no brief; vazio não libera nenhuma empresa. Só o simulador.
  SALES_SIMULATOR_DEMO_ORGANIZATION_ID: "default",
  NODE_ENV: "default",
  // TEMPORÁRIO (t769, 04/12/2026, pedido do dono): chaves de reserva da Cartesia no processo de voz, para a demo não
  // ficar muda quando acaba o crédito da chave do motor. Vazias (o padrão) = só a chave do motor, como antes.
  // Revisar em 2027-01-15: virar campo da chave do motor, com tela, e sair daqui.
  CARTESIA_API_KEY_BKP1: "default",
  CARTESIA_API_KEY_BKP2: "default",
};
