import { appRoleBypassesRls, dbTransport, isStaffRole, queueHealth, withOrg, withSystem, type OrgQuery } from "@ozavo/core";
import { ApiError, SESSION_COOKIE, findSession, handlePublic, readCookie, type Session } from "../../../../../server/context";
import { keyCheckSetting, readKeyCheck } from "../../../../../server/engine-key";
import { agentLine, anonymousEngineLine, databaseLine, engineLine, healthReport, panelLine, routinesLine, telephonyLine, trunkLine, voiceLine, whatsappCallsLine, whatsappLine, type EngineKeys, type HealthCheck, type HealthId } from "../../../../../server/health";
import { listEngines } from "../../../../../server/pieces";
import { voiceHealthSchema, voiceRequest, type VoiceHealth } from "../../../../../server/voice";
import { observe, type WhatsAppView } from "../../../../../server/whatsapp";
import { observeCalls, type WhatsAppCallsView } from "../../../../../server/whatsapp-calls";

/**
 * Pública: o instalador e o `healthcheck.sh` chamam sem sessão. Sem sessão, só as peças da
 * instalação, com estado e um motivo, nunca endereço, nome de linha ou conteúdo de configuração. É
 * também o motivo de usar `withSystem`: sem sessão não há organização para abrir `withOrg`. Com
 * sessão (a tela), entram as linhas que são da organização: o agente de atualização, o WhatsApp e a ligação pelo WhatsApp,
 * e o motor de voz passa a ser lido só da organização da sessão, com provedor, modelo e data.
 *
 * Devolve `checks` (na ordem de depuração), `worst`, e cada linha também pela chave do id: é por
 * ela que o `healthcheck.sh`, inclusive o de uma versão anterior durante a atualização, lê
 * `panel`, `trunk` e `engine`.
 */
const report = handlePublic({}, async ({ request, deps }) => {
  const now = deps.clock.now();
  const lines: Partial<Record<HealthId, HealthCheck>> = { panel: panelLine() };

  const labels = new Map((await listEngines()).map((engine) => [keyCheckSetting(engine.id), engine.label]));
  // Só o código do último teste de cada chave: a chave mesma nunca sai do banco por aqui.
  const readEngineKeys = async (q: OrgQuery): Promise<EngineKeys> => {
    const rows = await q.many<{ key: string; value: unknown }>(
      "select key, case when secret then null else value end as value from settings where key like 'engine.%.api_key' or key like 'engine.%.key_check'",
    );
    return {
      keys: rows.filter((row) => row.key.endsWith(".api_key")).length,
      checks: rows.flatMap((row) => {
        const check = readKeyCheck(row.value);
        return check ? [{ engine: labels.get(row.key) ?? row.key, check }] : [];
      }),
    };
  };

  const token = readCookie(request, SESSION_COOKIE);
  let session: Session | null = null;
  let engineKeys: EngineKeys | null = null;
  let bypassesRls = false;
  let linesOff = 0;
  // Linhas cadastradas e desligadas pela chave, só da organização da sessão. Sem sessão a linha pública
  // segue como era: quantas linhas uma instalação guarda desligadas não é coisa para quem não entrou.
  const readLinesOff = async (q: OrgQuery): Promise<number> => (await q.one<{ off: number }>("select count(*)::int as off from trunks where not enabled"))?.off ?? 0;
  try {
    // O papel da conexão de aplicação, não o do sistema: é por ela que passa todo `withOrg`.
    bypassesRls = await appRoleBypassesRls(deps.db);
    // A sessão vem antes do motor: com ela, as chaves e os testes são só da organização dela; sem
    // ela, a soma da instalação, que a linha pública mostra sem detalhe.
    // Perfil da escola vê a saúde como quem não entrou: as linhas da organização são da equipe.
    const found = await findSession(deps, token);
    session = found && isStaffRole(found.role) ? found : null;
    const organizationId = session?.organizationId;
    engineKeys = organizationId ? await withOrg(deps.db, organizationId, readEngineKeys) : await withSystem(deps.db, readEngineKeys);
    if (organizationId) linesOff = await withOrg(deps.db, organizationId, readLinesOff);
  } catch (error) {
    // A falha do banco é a própria linha do banco: o resto da conferência segue sem ele.
    process.stderr.write(`[panel] health: the database did not answer: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  const database = engineKeys !== null;
  lines.database = databaseLine(database, bypassesRls, dbTransport(deps.db));
  // A sessão achada com o banco caindo logo depois: as linhas da organização dizem por que faltam.
  if (!database) session = null;

  let voice: VoiceHealth | null = null;
  try {
    voice = await voiceRequest(deps, "GET", "/health", voiceHealthSchema);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
  }
  lines.voice = voiceLine(voice);
  lines.telephony = telephonyLine(voice);
  lines.routines = routinesLine(database ? await queueHealth(deps.db, now) : null, now);

  if (session) {
    const org = <T>(run: (q: OrgQuery) => Promise<T>): Promise<T> => withOrg(deps.db, session.organizationId, run);
    const agent = await org((q) => q.one<{ lastSeenAt: Date }>(`select last_seen_at as "lastSeenAt" from update_agent_status`));
    lines.agent = agentLine({ lastSeenAt: agent?.lastSeenAt ?? null }, now);
    let whatsapp: WhatsAppView | "down";
    try {
      whatsapp = await observe(deps, org, session.organizationId, { withQr: false });
    } catch (error) {
      // O WAHA não respondeu: é o que esta linha existe para dizer.
      if (!(error instanceof ApiError)) throw error;
      whatsapp = "down";
    }
    lines.whatsapp = whatsappLine(whatsapp);
    let calls: WhatsAppCallsView | "down";
    try {
      calls = await observeCalls(deps, org, session.organizationId, { withQr: false });
    } catch (error) {
      // O processo de voz ou o WaCalls não responderam.
      if (!(error instanceof ApiError)) throw error;
      calls = "down";
    }
    lines.whatsapp_calls = whatsappCallsLine(calls);
  } else if (!database && token) {
    // Sem banco não se confere a sessão: para a tela, as linhas da organização dizem por que faltam.
    lines.agent = agentLine(null, now);
    lines.whatsapp = whatsappLine(null);
    lines.whatsapp_calls = whatsappCallsLine(null);
  }

  lines.trunk = trunkLine(voice, linesOff);
  const engine = engineLine(engineKeys);
  lines.engine = session ? engine : anonymousEngineLine(engine);
  const report = healthReport(lines);
  return { ...report, ...Object.fromEntries(report.checks.map((line) => [line.id, line])) };
});

/**
 * Com `?strict=1`, a falha de uma peça vira HTTP 503 (o corpo é o mesmo relatório). É para o monitor
 * de fora que só olha o código da resposta (o do Coolify, um serviço de uptime): sem isso, a rota
 * responde 200 com `worst: "fail"`, e a central sem voz parece no ar. O healthcheck dos contêineres
 * continua sem `strict`: o painel não deve ser dado como doente porque a voz caiu.
 */
export async function GET(request: Request): Promise<Response> {
  const response = await report(request);
  if (new URL(request.url).searchParams.get("strict") !== "1" || !response.ok) return response;
  const body = await response.text();
  const worst = (JSON.parse(body) as { data?: { worst?: string } }).data?.worst;
  return new Response(body, { status: worst === "fail" ? 503 : 200, headers: response.headers });
}
