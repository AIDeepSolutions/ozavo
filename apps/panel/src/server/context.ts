import { randomBytes } from "node:crypto";
import { DEFAULT_RECORDINGS_DIR, FINANCE_PROFILE_SETTING, PlatformAdminOnlyError, PlatformOnlyError, createDb, hashToken, isPlatformOrganization, isStaffRole, loadConfig, roleAllows, systemClock, verifyPassword, withOrg, withSystem, type Capability, type Clock, type SupportContext, recordSupportAction, recordSupportRefusal, type Db, type OrgQuery, type ProfileRole, type StaffRole } from "@ozavo/core";
import { wahaFromEnv, type WahaOptions } from "@ozavo/tools/waha";
import type { z, ZodType } from "zod";
import { trustedProxyHops } from "./client-ip";
import { supportRefusal } from "./support-policy";

export type Role = StaffRole | ProfileRole;
/**
 * Papel na área de plataforma, separado do papel na organização (MT-15). `admin` lê e escreve,
 * `support` só lê, `null` não entra. Só o papel de sistema o concede (gatilho no banco).
 */
export type PlatformRole = "admin" | "support";

export interface Session {
  id: string;
  userId: string;
  organizationId: string;
  role: Role;
  platformRole: PlatformRole | null;
  name: string;
  email: string;
  /**
   * Sessão de suporte da plataforma (t954): quando preenchida, `organizationId` e `userId` são os da
   * EMPRESA (o usuário de suporte dela), e quem age de verdade é `support.actorUserId`.
   */
  support: SupportContext | null;
}

export interface ServerDeps {
  db: Db;
  clock: Clock;
  secretKey: Buffer;
  publicUrl: string;
  fetch: typeof fetch;
  /** Resolvedor de nomes do envio por conector. Em teste, todo nome resolve para um endereço público. */
  lookup?: (host: string) => Promise<string[]>;
  voiceUrl: string;
  internalToken: string;
  trustedProxyHops: number;
  /** A versão deste processo (`APP_VERSION`, gravada na imagem). A tela de versão lê daqui, nunca do banco. */
  appVersion: string;
  /** Segredo do agente de atualização, gerado pelo instalador. Vazio = nenhum agente é aceito. */
  agentToken: string;
  /** Acesso ao WAHA da instalação. Chave vazia = o WhatsApp por QR Code não existe neste servidor. */
  waha: WahaOptions;
  /** Injetável para o teste contar quantas tentativas chegam a conferir a senha. */
  verifyPassword: typeof verifyPassword;
  /** Pasta das gravações (`RECORDINGS_DIR`), montada só para leitura: a tela toca e a exportação diz se há. */
  recordingsDir: string;
}

export const SESSION_COOKIE = "oz_session";
const SESSION_DAYS = 30;
const SESSION_SECONDS = SESSION_DAYS * 24 * 60 * 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Em `globalThis` porque o Next carrega rotas e páginas em instâncias separadas do módulo, e o
// modo de desenvolvimento recarrega o arquivo a cada edição: sem isso, cada uma abriria um pool.
const store = globalThis as { __ozavoPanelDeps?: ServerDeps };

/** Dependências do processo, criadas na primeira requisição (o build do Next importa as rotas sem ambiente). */
export function serverDeps(): ServerDeps {
  if (!store.__ozavoPanelDeps) {
    const config = loadConfig(process.env);
    store.__ozavoPanelDeps = {
      db: createDb(config.databaseUrl, config.systemDatabaseUrl),
      clock: systemClock,
      secretKey: config.secretKey,
      publicUrl: config.publicUrl,
      fetch: (input, init) => fetch(input, init),
      voiceUrl: process.env.VOICE_INTERNAL_URL ?? "http://voice:8090",
      internalToken: process.env.INTERNAL_TOKEN ?? "",
      trustedProxyHops: trustedProxyHops(process.env),
      appVersion: process.env.APP_VERSION ?? "dev",
      agentToken: process.env.UPDATE_AGENT_TOKEN ?? "",
      waha: wahaFromEnv(),
      verifyPassword,
      recordingsDir: process.env.RECORDINGS_DIR ?? DEFAULT_RECORDINGS_DIR,
    };
  }
  return store.__ozavoPanelDeps;
}

/** Só para testes: troca banco, relógio e `fetch` do processo. */
export function setServerDeps(deps: ServerDeps | undefined): void {
  store.__ozavoPanelDeps = deps;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Resposta de sucesso que também precisa mandar cabeçalhos (o cookie de sessão). */
export class Reply {
  constructor(
    readonly data: unknown,
    /** Valor com lista = um `Set-Cookie` para cada item. */
    readonly headers: Record<string, string | string[]>,
  ) {}
}

function withHeaders(headers: Record<string, string | string[]>): Headers {
  const out = new Headers();
  for (const [name, value] of Object.entries(headers)) for (const item of Array.isArray(value) ? value : [value]) out.append(name, item);
  return out;
}

function success(result: unknown): Response {
  if (result instanceof Reply) return Response.json({ ok: true, data: result.data }, { headers: withHeaders(result.headers) });
  return Response.json({ ok: true, data: result ?? null });
}

export function failure(error: unknown): Response {
  const send = (status: number, code: string, message: string): Response => Response.json({ ok: false, error: { code, message } }, { status });
  if (error instanceof ApiError) return send(error.status, error.code, error.message);
  // A segunda conferência do core (área de plataforma): a rota já devia ter barrado antes.
  if (error instanceof PlatformOnlyError) return send(403, error.code, error.message);
  if (error instanceof PlatformAdminOnlyError) return send(403, error.code, error.message);
  const pgCode = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  if (pgCode === "23505") return send(409, "already_exists", "A record with these values already exists.");
  // Chave estrangeira composta com a organização: apontar para linha de outra organização cai aqui.
  if (pgCode === "23503") return send(404, "not_found", "A referenced record was not found.");
  process.stderr.write(`[panel] unexpected error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  return send(500, "internal_error", "Unexpected server error.");
}

async function parseBody<S extends ZodType>(request: Request, schema: S | undefined): Promise<z.output<S>> {
  if (!schema) return undefined as z.output<S>;
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new ApiError(400, "invalid_json", "The request body is not valid JSON.");
  }
  const parsed = await schema.safeParseAsync(raw);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`);
    throw new ApiError(400, "validation_error", problems.join("; "));
  }
  return parsed.data;
}

export function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return decodeURIComponent(value.join("="));
  }
  return undefined;
}

export function sessionCookie(token: string, deps: ServerDeps): string {
  const secure = deps.publicUrl.startsWith("https:") ? "; Secure" : "";
  const maxAge = token === "" ? 0 : SESSION_SECONDS;
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

/** Cria a sessão e devolve o token em claro; o banco só recebe o hash. */
export async function createSession(q: OrgQuery, user: { id: string; organizationId: string }, now: Date): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await q.exec("insert into sessions (organization_id, user_id, token_hash, expires_at) values ($1, $2, $3, $4)", [
    user.organizationId,
    user.id,
    hashToken(token),
    new Date(now.getTime() + SESSION_SECONDS * 1000),
  ]);
  return token;
}

/**
 * A sessão é achada pelo hash do token antes de se saber a organização: por isso `withSystem`.
 * Conferida no banco a cada requisição: sessão de pessoa desativada deixa de valer na hora.
 */
export async function findSession(deps: ServerDeps, token: string | undefined): Promise<Session | null> {
  if (!token) return null;
  const row = await withSystem(deps.db, (q) =>
    q.one<Omit<Session, "support"> & { supportActorId: string | null; supportActorName: string | null; supportOrgId: string | null; supportReason: string | null; supportExpiresAt: Date; organizationName: string }>(
      // Sessão comum: a pessoa precisa estar ativa. Sessão de suporte: o dono da linha é o usuário de
      // suporte da empresa (sempre desativado, nunca entra pelo login) e quem vale é o ator, que
      // precisa continuar ativo e com papel de plataforma `admin`; o papel de plataforma não passa
      // para dentro da empresa.
      `select s.id, s.user_id as "userId", s.organization_id as "organizationId", u.role,
              case when s.support_actor_user_id is null then u.platform_role end as "platformRole",
              u.name, u.email, s.support_actor_user_id as "supportActorId", a.name as "supportActorName",
              s.support_platform_org_id as "supportOrgId", s.support_reason as "supportReason", s.expires_at as "supportExpiresAt", o.name as "organizationName"
         from sessions s
         join users u on u.id = s.user_id and u.organization_id = s.organization_id
         join organizations o on o.id = s.organization_id
         left join users a on a.organization_id = s.support_platform_org_id and a.id = s.support_actor_user_id
        where s.token_hash = $1 and s.expires_at > $2
          and ((s.support_actor_user_id is null and u.disabled_at is null)
            or (s.support_actor_user_id is not null and u.support_standin and a.disabled_at is null and a.platform_role = 'admin'))`,
      [hashToken(token), deps.clock.now()],
    ),
  );
  if (!row) return null;
  const { supportActorId, supportActorName, supportOrgId, supportReason, supportExpiresAt, organizationName, ...session } = row;
  const support: SupportContext | null =
    supportActorId !== null && supportOrgId !== null && supportReason !== null
      ? { actorUserId: supportActorId, actorName: supportActorName ?? "", platformOrganizationId: supportOrgId, reason: supportReason, expiresAt: supportExpiresAt, organizationName }
      : null;
  return { ...session, support };
}

/**
 * A porta de toda rota autenticada. Perfil da escola é negado por padrão: só passa quando a rota
 * declara em `capability` algo que o perfil tem (`PROFILE_CAPABILITIES`, no core).
 */
export async function requireSession(request: Request, deps: ServerDeps = serverDeps(), capability?: Capability): Promise<Session> {
  const session = await findSession(deps, readCookie(request, SESSION_COOKIE));
  if (!session) throw new ApiError(401, "unauthenticated", "Sign in to continue.");
  if (!roleAllows(session.role, capability)) throw new ApiError(403, "forbidden", "Your role does not have access to this.");
  // Sessão de suporte (t954): dado pessoal e envio real são recusados, e toda mudança é registrada
  // ANTES de rodar (se o registro falhar, a ação não acontece). Mora aqui, e não só em `handle`, para
  // que nenhuma rota que pega sessão (gravação, SSE) escape da guarda (t969, A1 e A2).
  if (session.support) await guardSupport(request, session, deps);
  return session;
}

export const CONFIG_ROLES: readonly Role[] = ["owner", "admin"];

/** Único lugar que decide o que cada papel pode. Sem `allowed`, exige quem altera configuração. */
export function requireRole(session: Session, allowed: readonly Role[] = CONFIG_ROLES): void {
  if (!allowed.includes(session.role)) throw new ApiError(403, "forbidden", "Your role cannot change this. Ask an owner or admin.");
}

/** Leitura da área de plataforma: `admin` e `support`. Escrita: só `admin`. */
export function canUsePlatform(platformRole: PlatformRole | null, method: string): boolean {
  if (platformRole === "admin") return true;
  return platformRole === "support" && (method === "GET" || method === "HEAD");
}

export interface RouteContext {
  // O Next entrega `undefined` para rota sem segmento dinâmico.
  params: Promise<Record<string, string> | undefined>;
}

interface Base<B> {
  /** O pedido, para a rota que lê o corpo por conta própria (envio de arquivo). Com `body`, ele já foi lido. */
  request: Request;
  session: Session;
  params: Record<string, string>;
  body: B;
  url: URL;
  deps: ServerDeps;
}
export interface HandlerArgs<B> extends Base<B> {
  q: OrgQuery;
}
export interface AfterArgs<B> extends Base<B> {
  /** Nova transação na organização da sessão, para gravar o que veio de fora. */
  org<T>(fn: (q: OrgQuery) => Promise<T>): Promise<T>;
}

interface HandleOptions<S extends ZodType, R> {
  body?: S;
  /** Rota que altera configuração: só `owner` e `admin` (ou o perfil que tem `capability`). */
  configure?: boolean;
  /** O que libera a rota para um perfil da escola. Sem isto, nenhum perfil entra. */
  capability?: Capability;
  /**
   * Rota comercial (plano, franquia, limites da conta compartilhada): só a organização que
   * administra a instalação (`organizations.platform`) e, nela, só quem tem papel de plataforma
   * (`users.platform_role`): `support` lê (GET), `admin` lê e escreve. Ser dono ou administrador
   * da organização da plataforma não basta (MT-15). Uma empresa cliente não grava: senão ela
   * mesma subiria a própria franquia ou afrouxaria as travas.
   */
  platform?: boolean;
  /**
   * Roda antes de abrir a transação, já com a sessão, o papel e a entrada conferidos. É onde cabe
   * uma consulta de rede de que a rota depende: destino lento não segura conexão do banco.
   */
  before?: (args: Base<z.output<S>>) => Promise<void>;
  /**
   * Roda depois que a transação confirmou, fora dela. É onde se fala com o processo de voz: ele
   * lê o banco, então só enxerga o que já foi confirmado. O que devolver vira a resposta.
   */
  after?: (result: R, args: AfterArgs<z.output<S>>) => Promise<unknown>;
}

/** Se a organização habilitou o perfil financeiro (`FINANCE_PROFILE_SETTING`). Ausente vale desligado. */
export async function financeProfileEnabled(q: OrgQuery): Promise<boolean> {
  const enabled = await q.one<{ value: unknown }>("select value from settings where key = $1", [FINANCE_PROFILE_SETTING]);
  return enabled?.value === true;
}

/** Embrulha uma rota autenticada: sessão, papel, entrada validada, `withOrg` e envelope de resposta. */
export function handle<S extends ZodType = ZodType<undefined>, R = unknown>(
  options: HandleOptions<S, R>,
  fn: (args: HandlerArgs<z.output<S>>) => Promise<R>,
): (request: Request, context: RouteContext) => Promise<Response> {
  return async (request, context) => {
    try {
      const deps = serverDeps();
      const session = await requireSession(request, deps, options.capability);
      // O perfil já passou pela matriz em `requireSession`; `configure` é a regra da equipe.
      if (options.configure && isStaffRole(session.role)) requireRole(session);
      const params = (await context.params) ?? {};
      // A guarda do modo suporte já passou em `requireSession`.
      // Id malformado nunca chega ao banco: para quem chama, é só um registro que não existe.
      if (params.id !== undefined && !UUID.test(params.id)) throw new ApiError(404, "not_found", "Not found.");
      const base: Base<z.output<S>> = { request, session, params, body: await parseBody(request, options.body), url: new URL(request.url), deps };
      if (options.before) await options.before(base);
      const org = <T>(run: (q: OrgQuery) => Promise<T>): Promise<T> => withOrg(deps.db, session.organizationId, run);
      const result = await org(async (q) => {
        if (options.platform && !(await isPlatformOrganization(q))) {
          throw new ApiError(403, "platform_only", "Only the organization that runs this installation can change plans and operation limits.");
        }
        if (options.platform && !canUsePlatform(session.platformRole, request.method)) {
          throw new ApiError(403, "platform_role", "Your platform role does not allow this. Ask a platform admin.");
        }
        // O financeiro só vê cobrança quando a organização habilitou.
        if (session.role === "finance" && options.capability === "billing.read") {
          if (!(await financeProfileEnabled(q))) throw new ApiError(403, "profile_disabled", "The finance profile is not enabled for this organization.");
        }
        return fn({ ...base, q });
      });
      return success(options.after ? await options.after(result, { ...base, org }) : result);
    } catch (error) {
      return failure(error);
    }
  };
}

async function guardSupport(request: Request, session: Session, deps: ServerDeps): Promise<void> {
  const support = session.support;
  if (!support) return;
  const path = new URL(request.url).pathname;
  const now = deps.clock.now();
  const why = supportRefusal(path, request.method);
  if (why) {
    await recordSupportRefusal(deps.db, support, session.organizationId, { method: request.method, path, why }, now);
    if (why === "personal_data") throw new ApiError(403, "support_personal_data", "Support mode does not show transcripts, recordings or contacts' personal data.");
    if (why === "real_send") throw new ApiError(403, "support_real_send", "Support mode does not send messages or place calls.");
    throw new ApiError(403, "support_protected", "Support mode cannot change this setting (secrets, plan, keys or system).");
  }
  if (request.method !== "GET" && request.method !== "HEAD") await recordSupportAction(deps.db, support, session.organizationId, { method: request.method, path }, now);
}

/** Rota pública (login, saúde): mesma validação e mesmo envelope, sem sessão. */
export function handlePublic<S extends ZodType = ZodType<undefined>>(
  options: { body?: S },
  fn: (args: { request: Request; body: z.output<S>; deps: ServerDeps; params: Record<string, string> }) => Promise<unknown>,
): (request: Request, context?: RouteContext) => Promise<Response> {
  return async (request, context) => {
    try {
      const params = (await context?.params) ?? {};
      return success(await fn({ request, body: await parseBody(request, options.body), deps: serverDeps(), params }));
    } catch (error) {
      return failure(error);
    }
  };
}

/** Segmento dinâmico que não é `id` e precisa ser UUID: malformado é um registro que não existe. */
export function uuidParam(value: string | undefined): string {
  if (value === undefined || !UUID.test(value)) throw new ApiError(404, "not_found", "Not found.");
  return value;
}

export function notFound(): ApiError {
  return new ApiError(404, "not_found", "Not found.");
}
