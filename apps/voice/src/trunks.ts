// Endereço de provedor repetido entre organizações: a decisão e o custo assumido.
//
// O Asterisk reconhece a chamada recebida de um tronco em modo `ip` só pelo endereço de origem, e
// não há como provar de quem é o endereço de uma operadora. Então, quando linhas de organizações
// DIFERENTES usam endereços que se sobrepõem, ninguém recebe `identify` por endereço: as linhas em
// modo `ip` ficam de fora (com erro no painel) e as em modo `register` seguem, reconhecidas pelo
// `line` do registro. Na ambiguidade, recusar a ligação é melhor do que entregá-la à organização
// errada. O custo: uma organização pode tirar do ar a linha em modo `ip` de outra cadastrando o
// mesmo endereço. Ele é aceito porque criar uma segunda organização na instalação exige acesso à
// VPS (comando `create-owner`): quem pode provocar o conflito é quem administra o servidor.
// Não existe precedência por antiguidade nem estado guardado ao lado do arquivo.
import { randomUUID } from "node:crypto";
import { chmod, chown, mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { decryptSecret, toE164, withSystem, type Clock, type Db } from "@ozavo/core";
import { trunkEndpointName, type AriClient } from "./ari";
import { messageOf, type Logger } from "./log";
import { realSchedule, type Schedule } from "./transport";
import { hostsOverlap, isBlockTooWide, parseTrunkHost, type TrunkHost } from "./trunk-host";

export const DEFAULT_TRUNKS_FILE = "/asterisk-generated/pjsip_trunks.conf";

export interface TrunkConfig {
  sipTls?: boolean;
  callerId?: string | null;
  callerDisplayName?: string | null;
  id: string;
  host: string;
  username: string | null;
  /** Já decifrada. */
  password: string | null;
  authMode: "register" | "ip";
  /** IP público da instalação, para o `from_domain`. */
  publicIp: string | null;
  /** De quem é a linha: endereço repetido só é tolerado dentro da mesma organização. */
  organizationId: string;
  /**
   * Mais endereços de onde as ligações chegam, além do `host` (modo `ip`): a operadora que entrega
   * por vários blocos, um por região. Vazio na linha que sempre teve um endereço só.
   */
  matchExtra?: string[];
  /**
   * Destino das ligações de saída, quando difere do `host` (modo `ip`). Nome ou IP: é saída, não
   * entra no `identify`.
   */
  outboundHost?: string | null;
}

export type TrunkHealth = { id: string; status: "ok" | "warn" | "fail"; detail: string };

/** Situação gravada de uma linha desligada pela chave: não é falha, e fica fora da saúde. */
export const TRUNK_OFF = "off";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USERNAME = /^[A-Za-z0-9._+@-]{1,80}$/;
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
// Caracteres de controle e separadores de linha: nenhum deles cabe numa linha do arquivo.
const LINE_BREAKERS = new Set([0x7f, 0x85, 0x2028, 0x2029]);
const hasControl = (text: string): boolean => [...text].some((char) => (char.codePointAt(0) ?? 0) < 0x20 || LINE_BREAKERS.has(char.codePointAt(0) ?? 0));

/**
 * O que vem do banco nunca pode mudar a forma do arquivo: um valor com quebra de linha criaria
 * uma seção nova no pjsip do Asterisk. Host e usuário só passam se forem feitos dos caracteres que
 * um host e um usuário SIP têm. A senha aceita símbolos, menos os que o formato não representa.
 * Devolve o motivo da recusa, ou `null`.
 */
export function trunkProblem(trunk: TrunkConfig): string | null {
  if (trunk.callerDisplayName && !/^[A-Za-z0-9 .&()+_\/-]{1,32}$/.test(trunk.callerDisplayName)) return "caller display name must be safe ASCII, at most 32 characters";
  if (!UUID.test(trunk.id)) return "the line id is not a uuid";
  const host = parseTrunkHost(trunk.host);
  if (!host) return "the host is not a server name, an IP address or an address block";
  if (trunk.username !== null && !USERNAME.test(trunk.username)) return "the user has characters that a SIP user cannot have";
  if (trunk.password !== null) {
    if (trunk.password.length > 128 || hasControl(trunk.password)) return "the password has a line break or a control character, or is longer than 128 characters";
    // `password=>x` é lido pelo Asterisk como `password=x`, e as bordas em branco são cortadas:
    // essas senhas não chegariam inteiras ao provedor.
    if (trunk.password.startsWith(">") || trunk.password !== trunk.password.trim()) return "the password starts with '>' or has spaces at the edges, which the Asterisk file cannot represent";
  }
  if (trunk.authMode === "register" && (!trunk.username || !trunk.password)) return "a line that registers needs user and password";
  if (trunk.authMode === "register" && host.uri === null) return "a line that registers needs the address of one server, not an address block";
  if (trunk.authMode === "ip" && host.kind === "name") return NAME_IN_IP_MODE_REASON;
  if (trunk.authMode === "ip" && isBlockTooWide(host)) return BLOCK_TOO_WIDE_REASON;
  const extras = trunk.matchExtra ?? [];
  if (trunk.authMode !== "ip" && (extras.length > 0 || trunk.outboundHost != null)) return EXTRA_ONLY_IN_IP_MODE_REASON;
  for (const [index, extra] of extras.entries()) {
    const parsed = parseTrunkHost(extra);
    if (!parsed) return extraAddressReason(index + 1);
    if (parsed.kind === "name") return extraNameReason(index + 1);
    if (isBlockTooWide(parsed)) return extraTooWideReason(index + 1);
  }
  if (trunk.outboundHost != null) {
    const outbound = parseTrunkHost(trunk.outboundHost);
    if (!outbound) return "the outbound address is not a server name, an IP address or an address block";
    if (outbound.uri === null) return OUTBOUND_BLOCK_REASON;
  }
  return null;
}

// No arquivo do Asterisk `;` começa comentário; `\;` é o ponto e vírgula literal.
const value = (text: string): string => text.replaceAll(";", "\\;");

/**
 * Seções PJSIP de um tronco. Portadas do `pjsip.conf.example` do DeskcommCRM (MIT, mesmo autor;
 * ver CREDITS.md), com as lições de lá: `from_domain` com o IP público (sem ele o cabeçalho From
 * leva o IP privado do contêiner e há provedor que derruba a ligação) e `ulaw`/`alaw`, que casam
 * com o AudioSocket sem transcodificar. Na linha TLS por nome o `from_domain` é o da operadora
 * (ver `fromDomain`).
 */
function tlsDestination(uri: string): string {
  // A 5060 é a porta do SIP sem cifra: escrita numa linha TLS, é engano de cadastro, e o TLS
  // nunca abriria nela. Vira a porta TLS padrão. Outra porta explícita é da operadora e fica.
  const plain = uri.replace(/(\]|^[^:]+):5060$/, "$1");
  // Nome/IPv4 sem porta e IPv6 entre colchetes usam a porta TLS padrão.
  return /\]:\d+$|^[^:]+:\d+$/.test(plain) ? plain : `${plain}:5061`;
}

/**
 * O domínio do `From` e do P-Asserted-Identity. Na linha TLS com endereço por nome é o domínio
 * da operadora (o PAI sai `sip:+E164@sip.operadora`, como pede a identidade de chamada); nos
 * demais casos, o IP público, para o `From` não levar o IP privado do contêiner.
 */
function fromDomain(trunk: TrunkConfig, publicIp: string | null): string | null {
  const host = parseTrunkHost(trunk.host);
  if (trunk.sipTls !== false && host?.kind === "name") return host.uri.replace(/:\d+$/, "");
  return publicIp;
}

function renderTrunk(trunk: TrunkConfig, inbound: Inbound, identify: boolean): string {
  const name = trunkEndpointName(trunk.id);
  const withAuth = trunk.username !== null && trunk.password !== null;
  const publicIp = trunk.publicIp !== null && IPV4.test(trunk.publicIp) ? trunk.publicIp : null;
  const domain = fromDomain(trunk, publicIp);
  const lines = [
    `[${name}]`,
    "type=endpoint",
    `transport=${trunk.sipTls === false ? "transport-udp" : "transport-tls"}`,
    "context=from-trunk",
    "disallow=all",
    "allow=ulaw",
    "allow=alaw",
    `aors=${name}`,
    ...(withAuth ? [`outbound_auth=${name}-auth`, `from_user=${value(trunk.username ?? "")}`] : []),
    ...(domain ? [`from_domain=${domain}`] : []),
    "send_pai=yes",
    "send_rpid=no",
    "trust_id_inbound=no",
    "trust_id_outbound=yes",
    ...(trunk.sipTls === false ? [] : ["media_encryption=sdes", "media_encryption_optimistic=no"]),
    ...(trunk.callerId && toE164(trunk.callerId) === trunk.callerId ? [
      `set_var=__OZAVO_CALLER_E164=${trunk.callerId}`,
      `set_var=__OZAVO_CALLER_NAME=${trunk.callerDisplayName ?? ""}`,
    ] : []),
    "direct_media=no",
    "rtp_symmetric=yes",
    "force_rport=yes",
    "rewrite_contact=yes",
    "",
    `[${name}]`,
    "type=aor",
    // Bloco de endereços não é destino: a linha só recebe. Um `outbound_host` dá destino à linha
    // que recebe por bloco (a Twilio recebe por /30 e atende pelo nome da conta).
    ...(inbound.destination === null ? [] : [`contact=sip:${trunk.sipTls === false ? inbound.destination.uri : `${tlsDestination(inbound.destination.uri ?? "")};transport=tls`}`]),
    "qualify_frequency=30",
  ];
  // O `identify` casa a chamada recebida pelo endereço de origem. Só sai com endereço numérico
  // (nome resolve para endereços que mudam) e só para a linha que é dona dele: com o endereço
  // repetido, o Asterisk entregaria a chamada de uma organização ao tronco de outra. Uma linha
  // pode ter vários blocos: cada um vira uma linha `match=` do mesmo `identify`.
  if (identify && inbound.matches.length > 0) {
    lines.push("", `[${name}-identify]`, "type=identify", `endpoint=${name}`);
    for (const match of inbound.matches) lines.push(`match=${match}`);
  }
  if (withAuth) {
    lines.push("", `[${name}-auth]`, "type=auth", "auth_type=userpass", `username=${value(trunk.username ?? "")}`, `password=${value(trunk.password ?? "")}`);
  }
  if (trunk.authMode === "register") {
    lines.push(
      "",
      `[${name}-registration]`,
      "type=registration",
      `transport=${trunk.sipTls === false ? "transport-udp" : "transport-tls"}`,
      `outbound_auth=${name}-auth`,
      `server_uri=sip:${trunk.sipTls === false ? inbound.host.uri : `${tlsDestination(inbound.host.uri ?? "")};transport=tls`}`,
      `client_uri=sip:${value(trunk.username ?? "")}@${trunk.sipTls === false ? inbound.host.uri : `${tlsDestination(inbound.host.uri ?? "")};transport=tls`}`,
      // O Asterisk põe um parâmetro `line` único no Contact do registro e casa a chamada recebida
      // com este endpoint por ele: é o que separa duas contas na mesma operadora.
      "line=yes",
      `endpoint=${name}`,
      "retry_interval=60",
    );
  }
  return lines.join("\n");
}

/**
 * TEMPORÁRIO (Telera, 25/11/2026): na produção, a linha sem TLS só é escrita se o servidor dela
 * estiver na lista `OZAVO_UDP_ONLY_HOSTS`, que o preparo de produção grava (vazia por padrão: só
 * TLS). `null` é a instalação comunitária, onde UDP vale para qualquer linha. Para voltar ao TLS
 * puro, ver docs/decisions/2026-11-25-udp-temporario-telera.md.
 */
export const UDP_NOT_ALLOWED_REASON =
  "this installation only accepts a line without TLS for the provider addresses allowed as an exception; turn on TLS for this line, or ask the administrator";

/** Servidor da linha sem a porta: `sip.telera.com.br:5060` vira `sip.telera.com.br`. */
const hostOnly = (host: string): string => host.trim().toLowerCase().replace(/^\[(.+)\](?::\d+)?$/, "$1").replace(/:\d+$/, "");

export function udpAllowed(trunk: TrunkConfig, udpOnlyHosts: string[] | null): boolean {
  if (trunk.sipTls !== false || udpOnlyHosts === null) return true;
  return udpOnlyHosts.map(hostOnly).includes(hostOnly(trunk.host));
}

/** Lê `OZAVO_UDP_ONLY_HOSTS` (nomes separados por vírgula). Ausente: `null`, sem restrição. */
export function parseUdpOnlyHosts(raw: string | undefined): string[] | null {
  if (raw === undefined) return null;
  return raw.split(",").map((part) => part.trim()).filter((part) => part !== "");
}

// Não diz de quem é a outra linha, nem qual é o endereço: pode ser de outra organização.
export const SHARED_HOST_REASON =
  "this provider address is already used by another line of this installation, and a line recognized only by its address cannot share it; change this line to registration (user and password) to fix it";
export const NAME_IN_IP_MODE_REASON =
  "a line recognized by IP needs the numeric address of the provider (an IP or an address block), not a name; with a name, change this line to registration (user and password)";
export const BLOCK_TOO_WIDE_REASON =
  "a line recognized by IP accepts an address block of at most /16 (IPv4) or /32 (IPv6); enter the smaller blocks the provider publishes, or its IP";
export const OUTBOUND_BLOCK_REASON = "the outbound address must be one server (a name or an IP), not an address block";
export const EXTRA_ONLY_IN_IP_MODE_REASON =
  "extra inbound addresses and an outbound address belong to a line recognized by IP; with registration the provider finds the line by the user and password";
/** A posição diz qual item recusar sem repetir a lista inteira. */
export const extraAddressReason = (position: number): string => `the extra inbound address ${position} is not an IP address or an address block`;
export const extraNameReason = (position: number): string =>
  `the extra inbound address ${position} is a name; inbound addresses must be numeric (an IP or an address block), and a provider name goes in the outbound address`;
export const extraTooWideReason = (position: number): string => `the extra inbound address ${position} is a block wider than /16 (IPv4) or /32 (IPv6); enter the smaller blocks the provider publishes`;

interface Inbound {
  /** O `host` da linha, como foi lido: manda no registro e no destino padrão. */
  host: TrunkHost;
  /** Blocos canônicos e sem repetição: cada um vira uma linha `match=` do `identify`. */
  matches: string[];
  /** Os mesmos endereços como faixas, para a comparação de sobreposição. */
  hosts: TrunkHost[];
  /** Destino da ligação de saída; `null` quando a linha só recebe. */
  destination: TrunkHost | null;
}

/**
 * De onde as ligações entram e para onde as de saída vão: o `host`, os `match_extra` e o
 * `outbound_host`. Só endereço numérico entra no `identify`; o nome de uma linha por registro fica
 * de fora dele, e `trunkProblem` já recusou nome e bloco largo demais na linha por IP.
 */
function readInbound(trunk: TrunkConfig, host: TrunkHost): Inbound {
  const matches: string[] = [];
  const hosts: TrunkHost[] = [];
  for (const value of [trunk.host, ...(trunk.matchExtra ?? [])]) {
    const parsed = parseTrunkHost(value);
    if (parsed?.kind !== "address") continue;
    hosts.push(parsed);
    if (!matches.includes(parsed.match)) matches.push(parsed.match);
  }
  const destination = parseTrunkHost(trunk.outboundHost ?? trunk.host);
  return { host, matches, hosts, destination: destination !== null && destination.uri !== null ? destination : null };
}

const overlap = (a: Inbound, b: Inbound): boolean => a.hosts.some((mine) => b.hosts.some((theirs) => hostsOverlap(mine, theirs)));

/**
 * O arquivo inteiro. Tronco que não pode ser escrito fica de fora, com o motivo em `skipped`.
 *
 * As linhas válidas de endereço numérico são agrupadas por sobreposição de endereço (ver o
 * comentário no topo do arquivo), item por item: uma linha com vários blocos pertence a todos os
 * grupos que algum deles toca.
 *   - grupo de uma organização só: o `identify` vai para uma linha, a de menor `id`; as outras em
 *     modo `ip` ficam de fora (é configuração repetida da própria organização);
 *   - grupo com mais de uma organização: nenhum `identify`, e nenhuma linha em modo `ip`.
 * Em qualquer grupo, linha em modo `register` sai normalmente, reconhecida pelo `line` do registro.
 * Linha inválida por outro motivo não entra em grupo nenhum.
 */
export function renderTrunksConf(trunks: TrunkConfig[], udpOnlyHosts: string[] | null = null): { conf: string; skipped: Array<{ id: string; reason: string }>; emitted: string[] } {
  const skipped: Array<{ id: string; reason: string }> = [];
  const valid: Array<{ trunk: TrunkConfig; inbound: Inbound; group: number }> = [];
  for (const trunk of [...trunks].sort((a, b) => a.id.localeCompare(b.id))) {
    const host = parseTrunkHost(trunk.host);
    const reason = trunkProblem(trunk) ?? (udpAllowed(trunk, udpOnlyHosts) ? null : UDP_NOT_ALLOWED_REASON);
    if (reason !== null || !host) skipped.push({ id: trunk.id, reason: reason ?? "the host cannot be read" });
    else valid.push({ trunk, inbound: readInbound(trunk, host), group: valid.length });
  }

  // Sobreposição não é transitiva (um bloco liga dois endereços que não se tocam): os grupos são
  // os componentes conexos. ponytail: O(n²), sobra para as dezenas de linhas de uma instalação.
  for (let merged = true; merged; ) {
    merged = false;
    for (const a of valid) {
      for (const b of valid) {
        if (a.group !== b.group && overlap(a.inbound, b.inbound)) {
          const from = Math.max(a.group, b.group);
          const to = Math.min(a.group, b.group);
          for (const entry of valid) if (entry.group === from) entry.group = to;
          merged = true;
        }
      }
    }
  }

  const sections: string[] = [];
  const emitted: string[] = [];
  for (const entry of valid) {
    const group = valid.filter((other) => other.group === entry.group);
    const oneOrganization = group.every((other) => other.trunk.organizationId === entry.trunk.organizationId);
    // `valid` está em ordem de id: o primeiro do grupo é o de menor id.
    const identify = oneOrganization && group[0] === entry;
    if (!identify && entry.trunk.authMode === "ip") skipped.push({ id: entry.trunk.id, reason: SHARED_HOST_REASON });
    else {
      sections.push(renderTrunk(entry.trunk, entry.inbound, identify));
      emitted.push(entry.trunk.id);
    }
  }
  skipped.sort((a, b) => a.id.localeCompare(b.id));
  const header = "; Gerado pelo Ozavo a partir das linhas cadastradas no painel. Não edite: é reescrito a cada mudança.";
  return { conf: `${[header, ...sections].join(NL + NL)}${NL}`, skipped, emitted };
}

export interface FileOwner {
  uid: number;
  gid: number;
}

/**
 * Escrita atômica: o Asterisk nunca lê um arquivo pela metade.
 *
 * Com `owner`, o arquivo é entregue a esse usuário e fica 0640. É o caso do arquivo de troncos:
 * o processo de voz roda como root e o Asterisk como outro usuário, e um arquivo `root 0640` é
 * ignorado em silêncio pelo `#tryinclude` (o recarregamento responde sucesso e nenhuma linha
 * carrega). Se não der para trocar o dono (processo sem privilégio, como em desenvolvimento), o
 * arquivo fica 0644: legível por todos é melhor que ilegível por quem precisa. Devolve o modo final.
 */
export async function writeFileAtomic(file: string, content: string, owner?: FileOwner): Promise<{ mode: number; chownError?: string }> {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, { mode: 0o640 });
    let result: { mode: number; chownError?: string } = { mode: 0o640 };
    if (owner) {
      try {
        await chown(temporary, owner.uid, owner.gid);
      } catch (error) {
        await chmod(temporary, 0o644);
        result = { mode: 0o644, chownError: messageOf(error) };
      }
    }
    await rename(temporary, file);
    return result;
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

const NL = String.fromCharCode(10);
const LEFT_OUT = "This line was left out of the telephony configuration";

export interface TrunksDeps {
  db: Db;
  ari: AriClient;
  clock: Clock;
  secretKey: Buffer;
  /** Onde o Asterisk lê os troncos. */
  file: string;
  /** IP público da instalação (ambiente); a configuração `network.public_ip` da organização vem antes. */
  publicIp: string | null;
  /** Usuário do Asterisk dentro do contêiner dele: o dono do arquivo de troncos. */
  owner?: FileOwner;
  schedule?: Schedule;
  /** Servidores que podem ter linha sem TLS (produção; ver `UDP_NOT_ALLOWED_REASON`). `null`: sem restrição. */
  udpOnlyHosts?: string[] | null;
  log: Logger;
}

// Depois de recarregar, o Asterisk leva um instante para listar os endpoints novos.
const LOAD_CHECKS = 5;
const LOAD_CHECK_INTERVAL_MS = 400;
const NOT_LOADED =
  "The telephony server (Asterisk) reloaded but does not list this line. Probable cause: it cannot read the generated lines file (owner or permissions), or the file has a syntax error. Check the Asterisk log";

async function setStatus(deps: TrunksDeps, updates: Array<Omit<TrunkHealth, "status"> & { status: TrunkHealth["status"] | typeof TRUNK_OFF }>): Promise<void> {
  if (updates.length === 0) return;
  await withSystem(deps.db, async (q) => {
    for (const update of updates) {
      await q.exec(
        `update trunks set status = $2, last_error = $3, last_check_at = $4
          where id = $1 and (status is distinct from $2 or last_error is distinct from $3)`,
        [update.id, update.status, update.status === "ok" || update.status === TRUNK_OFF ? null : update.detail, deps.clock.now()],
      );
    }
  });
}

/**
 * Regrava o arquivo de troncos com as linhas de todas as organizações e pede ao Asterisk para
 * recarregar o PJSIP. Sem Asterisk no ar o arquivo fica escrito e o resultado diz que falta recarregar.
 */
export async function applyTrunks(deps: TrunksDeps): Promise<{ applied: boolean; detail: string; skipped: Array<{ id: string; reason: string }> }> {
  const rows = await withSystem(deps.db, (q) =>
    q.many<{
      id: string;
      organization_id: string;
      host: string;
      username: string | null;
      secret_enc: string | null;
      auth_mode: "register" | "ip";
      match_extra: string[] | null;
      outbound_host: string | null;
      public_ip: unknown;
      caller_id_e164: string | null;
      sip_tls: boolean;
      caller_display_name: string | null;
      enabled: boolean;
    }>(
      `select t.id, t.organization_id, t.host, t.username, t.secret_enc, t.auth_mode, t.match_extra, t.outbound_host, t.caller_id_e164, coalesce(t.caller_display_name, (select p.rcd_display_name from tenant_profiles p where p.organization_id = t.organization_id)) as caller_display_name, t.sip_tls, t.enabled,
              (select s.value from settings s where s.organization_id = t.organization_id and s.key = 'network.public_ip') as public_ip
         from trunks t order by t.id`,
    ),
  );
  const unreadable: Array<{ id: string; reason: string }> = [];
  const trunks: TrunkConfig[] = [];
  // Linha desligada pela chave da tela: nem entra no arquivo. Sem seção no Asterisk não há REGISTER,
  // nem `qualify`, nem destino de saída: ela não faz nenhum pacote sair do servidor.
  const off = rows.filter((row) => !row.enabled).map((row) => row.id);
  for (const row of rows.filter((candidate) => candidate.enabled)) {
    try {
      trunks.push({
        sipTls: row.sip_tls,
        callerId: row.caller_id_e164,
        callerDisplayName: row.caller_display_name,
        organizationId: row.organization_id,
        id: row.id,
        host: row.host.trim(),
        username: row.username?.trim() || null,
        password: row.secret_enc ? decryptSecret(row.secret_enc, deps.secretKey) : null,
        authMode: row.auth_mode,
        matchExtra: (row.match_extra ?? []).map((extra) => extra.trim()).filter((extra) => extra !== ""),
        outboundHost: row.outbound_host?.trim() || null,
        publicIp: typeof row.public_ip === "string" ? row.public_ip : deps.publicIp,
      });
    } catch (error) {
      unreadable.push({ id: row.id, reason: `the saved password cannot be read (${messageOf(error)})` });
    }
  }
  const { conf, skipped: invalid, emitted } = renderTrunksConf(trunks, deps.udpOnlyHosts ?? null);
  const skipped = [...unreadable, ...invalid];
  const written = await writeFileAtomic(deps.file, conf, deps.owner);
  if (written.chownError !== undefined) {
    deps.log("error", "could not hand the lines file to the Asterisk user; left it readable by everyone (0644) instead", { file: deps.file, owner: deps.owner, error: written.chownError });
  }
  await setStatus(deps, off.map((id) => ({ id, status: TRUNK_OFF, detail: "" })));
  await setStatus(deps, skipped.map(({ id, reason }) => ({ id, status: "fail" as const, detail: `${LEFT_OUT}: ${reason}.` })));
  for (const { id, reason } of skipped) deps.log("error", "trunk left out of the generated configuration", { trunkId: id, reason });

  try {
    await deps.ari.reloadModule("res_pjsip.so");
  } catch (error) {
    return { applied: false, detail: `The lines were written, but the telephony server did not reload them: ${messageOf(error)}`, skipped };
  }

  // "Recarregado" só vale quando o Asterisk lista de fato cada linha escrita: o recarregamento
  // responde sucesso mesmo quando ele não conseguiu ler o arquivo.
  let missing = emitted;
  for (let attempt = 0; attempt < LOAD_CHECKS && missing.length > 0; attempt++) {
    if (attempt > 0) await new Promise<void>((resolve) => void (deps.schedule ?? realSchedule)(resolve, LOAD_CHECK_INTERVAL_MS));
    try {
      const loaded = new Set((await deps.ari.listEndpoints("PJSIP")).map((endpoint) => endpoint.resource));
      missing = emitted.filter((id) => !loaded.has(trunkEndpointName(id)));
    } catch (error) {
      return { applied: false, detail: `The lines were written, but the telephony server could not be asked whether it loaded them: ${messageOf(error)}`, skipped };
    }
  }
  if (missing.length > 0) {
    await setStatus(deps, missing.map((id) => ({ id, status: "fail" as const, detail: `${NOT_LOADED}.` })));
    deps.log("error", "asterisk reloaded but does not list the written lines", { missing: missing.length, written: emitted.length, file: deps.file });
    return { applied: false, detail: `${NOT_LOADED} (${missing.length} of ${emitted.length} line(s) missing).`.replace("this line", "the written lines"), skipped };
  }
  return { applied: true, detail: `${emitted.length} line(s) written, reloaded and listed by the telephony server.`, skipped };
}

/**
 * Situação de cada tronco, pelo que a ARI informa do endpoint (o Asterisk o marca `online` quando
 * o provedor responde à qualificação), gravada em `trunks`.
 *
 * ponytail: a ARI não expõe o estado do REGISTER. Um provedor que responde à qualificação e recusa
 * o registro aparece como `ok`. O conserto é ler o registro pela AMI, se isso enganar alguém.
 */
export async function checkTrunks(deps: TrunksDeps): Promise<TrunkHealth[]> {
  const rows = await withSystem(deps.db, (q) => q.many<{ id: string; last_error: string | null }>("select id, last_error from trunks where enabled order by id"));
  const ids = rows.map((row) => row.id);
  // Linha deixada de fora do arquivo continua mostrando o motivo, e não "não carregada".
  const leftOut = new Map(rows.flatMap((row) => (row.last_error?.startsWith(LEFT_OUT) ? [[row.id, row.last_error] as const] : [])));
  let health: TrunkHealth[];
  try {
    const states = new Map((await deps.ari.listEndpoints("PJSIP")).map((endpoint) => [endpoint.resource, endpoint.state ?? "unknown"]));
    health = ids.map((id) => {
      const state = states.get(trunkEndpointName(id));
      if (state === "online") return { id, status: "ok", detail: "The provider answers." };
      if (state === "offline") return { id, status: "fail", detail: "The provider does not answer. Check the host, the user and the password, and whether the provider allows this server's IP." };
      if (state === undefined) return { id, status: "fail", detail: leftOut.get(id) ?? `${NOT_LOADED}.` };
      return { id, status: "warn", detail: "The line is loaded, but the provider has not been checked yet. Try again in a minute." };
    });
  } catch (error) {
    health = ids.map((id) => ({ id, status: "fail", detail: `The telephony server (Asterisk) did not answer: ${messageOf(error)}` }));
  }
  await setStatus(deps, health);
  return health;
}
