import { access, rm } from "node:fs/promises";
import { PURGED_ANALYSIS_SQL, PURGED_SUMMARY_TEXT, PURGED_TRANSCRIPT, recordOrgEvent } from "./events";
import { enqueueTask } from "./queue";
import { recordingPath } from "./recordings";
import type { Db, OrgQuery } from "./types";
import { withOrg } from "./with-org";

/** O que fica no lugar de um texto apagado a pedido do titular (resumo, título de pendência, aviso). */
export const ERASED_TEXT = "[apagado a pedido do titular]";

/** Marcador neutro para dados pessoais apagados pelo prazo de guarda. */
export const PURGED_PERSONAL_DATA_TEXT = "[dados pessoais apagados pelo prazo de guarda]";

/**
 * O que fica no lugar de uma fala apagada a pedido do titular. Herda o marcador do expurgo por prazo
 * (`purged`), para quem já lê `{ "purged": true }` continuar entendendo, e diz por que saiu (`erased`).
 */
export const ERASED_TRANSCRIPT = { ...PURGED_TRANSCRIPT, erased: true } as const;

/** A tarefa que apaga os arquivos de gravação das chamadas apagadas (o painel só lê a pasta). */
export const ERASE_RECORDINGS_TASK = "erase_recordings";

export interface ErasureCounts {
  calls: number;
  events: number;
  followUps: number;
  notifications: number;
  approvals: number;
  /** Notas do agente (`caller_notes`): as do número e as das chamadas dele. Saem inteiras. */
  notes: number;
  /** Arquivos de gravação que existiam e saem pela tarefa `erase_recordings`, depois do commit. */
  recordings: number;
  /** Débitos de cobrança (`collection_debts`) do telefone. Só aparece quando há algum. */
  debts?: number;
  /** Contatos do funil (`funnel_contacts`) do telefone, com oportunidades, capturas, respostas e itens de campanha. Só aparece quando há algum. */
  contacts?: number;
  /** Visitas escolares (`school_visits`) do telefone, com histórico e fila simulada. Só aparece quando há alguma. */
  visits?: number;
}

const ERASED = `'{"erased": true}'::jsonb`;

/**
 * O que sai dos eventos das chamadas apagadas, regra por regra: cada uma diz quais eventos alcança e
 * como fica o payload. Fica o fato (tipo, horário, nome da ferramenta, para quem transferiu, quem
 * parou a gravação); sai a fala, o argumento, a mensagem e o telefone do titular. `$1` são as
 * chamadas; `$2`, o telefone, só nas regras que o usam.
 */
const EVENT_RULES: ReadonlyArray<{ where: string; set: string }> = [
  { where: "kind in ('transcript_user', 'transcript_agent') and payload ? 'text'", set: `'${JSON.stringify(ERASED_TRANSCRIPT)}'::jsonb` },
  // Mesmo marcador do prazo de guarda (`purgeTranscripts`), para a tela não aprender dois.
  { where: "kind = 'recording_paused' and payload ? 'reason'", set: `(payload - 'reason') || '{"reasonPurged": true}'::jsonb || ${ERASED}` },
  { where: "kind = 'tool_called' and payload ? 'args'", set: `(payload - 'args') || ${ERASED}` },
  { where: "kind = 'tool_result' and payload ?| array['message', 'error']", set: `(payload - array['message', 'error']) || ${ERASED}` },
  { where: "kind = 'approval_requested' and payload ?| array['question', 'context']", set: `(payload - array['question', 'context']) || ${ERASED}` },
  { where: "kind = 'human_notified' and payload ? 'message'", set: `(payload - 'message') || ${ERASED}` },
  // Só a transferência pedida pelo modelo tem `summary`, e o `reason` dela é texto livre. A do teto
  // de custo e a da falha do motor trazem um código (`cost_ceiling`, `engine_failed`) e ficam.
  { where: "kind = 'transfer_started' and payload ? 'summary'", set: `(payload - array['reason', 'summary']) || ${ERASED}` },
  { where: "kind = 'dtmf_sent' and payload ? 'digits'", set: `(payload - 'digits') || ${ERASED}` },
  // O telefone do titular em qualquer evento (`call_started`, `call_refused`) vira nulo; o da linha da empresa fica.
  { where: "payload->>'from' = $2", set: `jsonb_set(payload, '{from}', 'null'::jsonb) || ${ERASED}` },
  { where: "payload->>'to' = $2", set: `jsonb_set(payload, '{to}', 'null'::jsonb) || ${ERASED}` },
];

const paramsOf = (where: string, ids: string[], phoneE164: string | null): unknown[] => (where.includes("$2") ? [ids, phoneE164] : [ids]);

/**
 * O telefone `$1` como o outro lado da chamada: quem ligou na recebida (`from_e164`), quem recebeu
 * na feita (`to_e164`). O lado da empresa nunca casa. É o mesmo critério para apagar e para exportar
 * os dados de um titular. `alias` é o prefixo da tabela `calls` na consulta (`"c."`), ou vazio.
 */
export const callerSideSql = (alias = ""): string =>
  `((${alias}direction = 'inbound' and ${alias}from_e164 = $1) or (${alias}direction = 'outbound' and ${alias}to_e164 = $1))`;

/** O telefone do outro lado de uma chamada, como coluna: o mesmo lado que `callerSideSql` casa. */
export const CALLER_PHONE_SQL = "case when direction = 'outbound' then to_e164 else from_e164 end";

const SUBJECT_WHERE = callerSideSql();

// Pendências do titular: pelo telefone ou pela chamada de onde nasceram. Avisos: das chamadas e dessas pendências.
const FOLLOW_UPS_WHERE = "(caller_e164 = $1 or call_id = any($2::uuid[]))";
// Notas do titular: pelo telefone ou pela chamada em que nasceram. Saem inteiras, como no prazo.
const NOTES_WHERE = "(caller_e164 = $1 or call_id = any($2::uuid[]))";
const NOTIFICATIONS_WHERE = `(call_id = any($2::uuid[]) or follow_up_id in (select id from follow_ups where ${FOLLOW_UPS_WHERE}))`;

/**
 * Chamadas em que o telefone é o outro lado: quem ligou (`from_e164`, na recebida) ou quem recebeu
 * (`to_e164`, na feita). O lado da empresa nunca casa: digitar a própria linha não alcança as
 * chamadas dela. Já apagadas ficam de fora, o que torna o mesmo pedido repetível sem recontar; e só
 * as encerradas entram, para que uma chamada que comece entre a checagem de chamada viva e o commit
 * não seja marcada como apagada enquanto ainda grava (ela fica para um novo pedido).
 */
export async function callsOfCaller(q: OrgQuery, phoneE164: string): Promise<string[]> {
  const rows = await q.many<{ id: string }>(`select id from calls where ${SUBJECT_WHERE} and erased_at is null and ended_at is not null order by started_at`, [phoneE164]);
  return rows.map((row) => row.id);
}

/**
 * Há chamada desse telefone ainda viva? Enquanto houver, a sessão de voz segue gravando fala, eventos
 * e o arquivo de áudio depois do apagamento, e o pedido não estaria atendido: o apagamento espera.
 */
export async function hasLiveCall(q: OrgQuery, phoneE164: string): Promise<boolean> {
  const row = await q.one(`select 1 from calls where ${SUBJECT_WHERE} and (status in ('ringing', 'in_progress') or ended_at is null) limit 1`, [phoneE164]);
  return row !== null;
}

const exists = (file: string): Promise<boolean> =>
  access(file).then(
    () => true,
    () => false,
  );

/**
 * Quantas gravações existem hoje para estas chamadas (a conta é do disco, não do banco). Conta também
 * o `.part`: a chamada já tem `ended_at` quando o processo de voz ainda fecha o arquivo e o troca
 * pelo `.wav`.
 */
export async function countRecordings(dir: string, organizationId: string, callIds: string[]): Promise<number> {
  let found = 0;
  for (const callId of callIds) {
    const file = recordingPath(dir, organizationId, callId);
    if ((await exists(file)) || (await exists(`${file}.part`))) found += 1;
  }
  return found;
}

/**
 * Trava a linha da chamada até o fim da transação e diz se seu conteúdo foi apagado por privacidade (pedido ou prazo).
 * Quem grava texto numa chamada depois do fim chama isto na mesma transação da escrita: o
 * apagamento trava as chamadas antes de escrever, então um dos dois espera o outro confirmar, e o
 * texto nunca chega depois do apagamento sem ser alcançado por ele.
 */
export async function lockCall(q: OrgQuery, callId: string): Promise<{ erased: boolean }> {
  const row = await q.one<{ erased: boolean }>("select erased_at is not null as erased from calls where id = $1 for share", [callId]);
  return { erased: row?.erased ?? false };
}

/**
 * O que um pedido alcançaria agora, sem apagar nada. Conta com os mesmos filtros que `eraseCaller`
 * usa para escrever: o número da prévia é o número do recibo.
 */
export async function countCallerData(q: OrgQuery, options: { dir: string; phoneE164: string }): Promise<ErasureCounts & { live: boolean }> {
  const { dir, phoneE164 } = options;
  const ids = await callsOfCaller(q, phoneE164);
  const events = new Set<string>();
  for (const rule of EVENT_RULES) {
    const rows = await q.many<{ id: string }>(`select id from call_events where call_id = any($1::uuid[]) and ${rule.where}`, paramsOf(rule.where, ids, phoneE164));
    for (const row of rows) events.add(String(row.id));
  }
  const count = async (sql: string, params: unknown[]): Promise<number> => Number((await q.one<{ n: string }>(sql, params))?.n ?? 0);
  return {
    calls: ids.length,
    events: events.size,
    followUps: await count(`select count(*) as n from follow_ups where ${FOLLOW_UPS_WHERE}`, [phoneE164, ids]),
    notifications: await count(`select count(*) as n from notifications where ${NOTIFICATIONS_WHERE}`, [phoneE164, ids]),
    approvals: await count("select count(*) as n from approvals where call_id = any($1::uuid[])", [ids]),
    notes: await count(`select count(*) as n from caller_notes where ${NOTES_WHERE}`, [phoneE164, ids]),
    recordings: await countRecordings(dir, q.organizationId, ids),
    live: await hasLiveCall(q, phoneE164),
    ...debtsField(await count("select count(*) as n from collection_debts where phone_e164 = $1", [phoneE164])),
    ...contactsField(await count("select count(*) as n from funnel_contacts where phone_e164 = $1", [phoneE164])),
    ...visitsField(await count("select count(*) as n from school_visits where phone_e164 = $1", [phoneE164])),
  };
}

/**
 * Atende o pedido de apagamento de um titular, numa transação só. Nas chamadas encerradas em que o
 * telefone é o outro lado (`callerSideSql`), sai toda fala e todo texto sobre a pessoa: as falas, o resumo, a citação do desfecho, o
 * texto da análise, o motivo do pedido para parar a gravação, os argumentos e mensagens de
 * ferramenta, o texto de aprovações e de avisos, as pendências (pelo telefone e pela chamada) e as
 * notas do agente (pelo telefone e pela chamada; estas saem inteiras). O
 * telefone do titular vira nulo nas chamadas, nos eventos e nas pendências.
 *
 * Fica o registro do serviço prestado — horário, duração, custo, desfecho, nota da análise, quem
 * parou a gravação —, porque não é fala de ninguém e sustenta fatura e relatório. Fica também a
 * lista de não ligar: tirar o número de lá voltaria a permitir ligar para quem pediu que não.
 *
 * Os arquivos de gravação não saem aqui: o painel monta a pasta só para leitura, e o arquivo apagado
 * antes do commit não voltaria se a transação desfizesse. A transação enfileira `erase_recordings`,
 * que só fica visível quando o banco confirma; a rotina apaga os arquivos de toda chamada com
 * `erased_at`, então um arquivo que tenha ficado sai na próxima execução, sem recontar o banco.
 *
 * Recusa (`"live_call"`) enquanto houver chamada viva desse telefone. Só dentro de `withOrg`: numa
 * transação de sistema o mesmo `update` alcançaria todas as organizações.
 */
export async function eraseCaller(q: OrgQuery, options: { dir: string; phoneE164: string; now: Date }): Promise<ErasureCounts | "live_call"> {
  if (q.organizationId === "") throw new Error("eraseCaller runs inside withOrg, never withSystem: it would reach every organization");
  const { dir, phoneE164, now } = options;
  if (await hasLiveCall(q, phoneE164)) return "live_call";

  const ids = await callsOfCaller(q, phoneE164);
  // Cobrança: a linha inteira sai (nome, telefone, referência, link, valores), e a cascata leva o
  // histórico e as tarefas dela. Vale com o módulo desligado também.
  const debts = await q.exec("delete from collection_debts where phone_e164 = $1", [phoneE164]);
  // Funil e captura de leads (RF-02): o contato sai com oportunidades, histórico de etapas, capturas e
  // respostas simuladas (função do banco: o histórico é só de acréscimo para a aplicação). A captura
  // que ainda não virou contato (falha a reprocessar) sai pelo telefone dela.
  await q.exec("delete from lead_captures where phone_e164 = $1", [phoneE164]);
  // Campanhas (RF-06): itens e toques simulados saem pela cascata do contato; a lista de pendentes de
  // uma rematrícula (`params.contactIds`) perde o id dele, para não sobrar referência ao titular.
  await q.exec(
    `update campaigns k set params = jsonb_set(k.params, '{contactIds}', coalesce((
         select jsonb_agg(v) from jsonb_array_elements(k.params->'contactIds') v
          where v #>> '{}' not in (select id::text from funnel_contacts where phone_e164 = $1)), '[]'::jsonb))
      where k.params ? 'contactIds'
        and exists (select 1 from funnel_contacts c where c.phone_e164 = $1 and k.params->'contactIds' ? c.id::text)`,
    [phoneE164]);
  const contacts = Number((await q.one<{ n: number }>("select erase_funnel_contact($1) as n", [phoneE164]))?.n ?? 0);
  // Visitas: nome do responsável, telefone e horário saem com a linha; histórico e fila simulada, pela cascata.
  const visits = await q.exec("delete from school_visits where phone_e164 = $1", [phoneE164]);
  return { ...(await eraseSelectedCalls(q, { dir, phoneE164, now, ids, wholeCaller: true })), ...debtsField(debts), ...contactsField(contacts), ...visitsField(visits) };
}

const debtsField = (debts: number): { debts?: number } => (debts > 0 ? { debts } : {});
const contactsField = (contacts: number): { contacts?: number } => (contacts > 0 ? { contacts } : {});
const visitsField = (visits: number): { visits?: number } => (visits > 0 ? { visits } : {});

/** Expurgo por idade: só chamadas encerradas vencidas, nunca as recentes do mesmo telefone. */
export async function eraseRetainedCalls(q: OrgQuery, options: { dir: string; before: Date; now: Date }): Promise<number> {
  if (q.organizationId === "") throw new Error("eraseRetainedCalls runs inside withOrg, never withSystem");
  const rows = await q.many<{ id: string; phone: string | null }>(
    `select id, ${CALLER_PHONE_SQL} as phone from calls
      where ended_at < $1 and status not in ('ringing', 'in_progress') and erased_at is null
      order by id for update`, [options.before]);
  for (const row of rows) await eraseSelectedCalls(q, { ...options, ids: [row.id], phoneE164: row.phone, wholeCaller: false });
  return rows.length;
}

/**
 * Expurgo por idade da cobrança: sai o débito sem nenhuma atividade desde `before` (importação que
 * o mudou, dado da escola, registro humano ou tarefa). A linha inteira sai, e a cascata leva o
 * histórico e as tarefas dela, como no pedido do titular. Vale com o módulo desligado também.
 * Débito parado há mais que o prazo já estava suspenso por dado velho; se a escola o mandar de
 * novo, ele entra como novo. `collection_imports` fica: só tem contagens e quem importou.
 */
export async function eraseRetainedDebts(q: OrgQuery, options: { before: Date }): Promise<number> {
  if (q.organizationId === "") throw new Error("eraseRetainedDebts runs inside withOrg, never withSystem");
  return q.exec(
    `delete from collection_debts d
      where greatest(d.created_at, d.updated_at, d.source_updated_at) < $1
        and not exists (select 1 from collection_events e where e.debt_id = d.id and e.at >= $1)
        and not exists (select 1 from collection_tasks t where t.debt_id = d.id and (t.created_at >= $1 or t.closed_at >= $1))`,
    [options.before]);
}

/** Linha do tempo de quem desligou a cobrança: quantos débitos saíram junto, e por quem. */
export async function recordCollectionDiscard(q: OrgQuery, debts: number, actorUserId: string, now: Date): Promise<void> {
  await recordOrgEvent(q, "collection_data_discarded", { debts }, now, actorUserId);
}

async function eraseSelectedCalls(q: OrgQuery, options: { dir: string; phoneE164: string | null; now: Date; ids: string[]; wholeCaller: boolean }): Promise<ErasureCounts> {
  const { dir, phoneE164, now, ids, wholeCaller } = options;
  // O expurgo por idade alcança somente relações com estas chamadas. Um telefone igual numa nota
  // ou pendência recente não é motivo para apagá-la. O pedido do titular mantém o alcance anterior.
  const followUpsWhere = `((caller_e164 = $1 and ${wholeCaller}) or call_id = any($2::uuid[]))`;
  const notesWhere = followUpsWhere;
  const notificationsWhere = `(call_id = any($2::uuid[]) or follow_up_id in (select id from follow_ups where ${followUpsWhere}))`;
  const marker = wholeCaller ? ERASED_TEXT : PURGED_PERSONAL_DATA_TEXT;
  // Trava as chamadas antes de qualquer escrita: quem grava texto depois do fim (resumo, desfecho,
  // aviso) trava a mesma linha (`lockCall`, ou um `update ... and erased_at is null`) e espera.
  await q.exec("select 1 from calls where id = any($1::uuid[]) for update", [ids]);
  const recordings = await countRecordings(dir, q.organizationId, ids);

  const events = new Set<string>();
  for (const rule of EVENT_RULES) {
    const rows = await q.many<{ id: string }>(
      `update call_events set payload = ${!wholeCaller && rule.where.startsWith("kind in ('transcript_") ? `'${JSON.stringify(PURGED_TRANSCRIPT)}'::jsonb` : rule.set} where call_id = any($1::uuid[]) and ${rule.where} returning id`,
      paramsOf(rule.where, ids, phoneE164),
    );
    for (const row of rows) events.add(String(row.id));
  }

  // Os avisos antes das pendências: o filtro dos avisos acha as pendências pelo telefone, que sai delas a seguir.
  const notifications = await q.exec(`update notifications set body = $3${wholeCaller ? "" : ", target = null, error = null"} where ${notificationsWhere}`, [phoneE164, ids, marker]);
  const followUps = await q.exec(`update follow_ups set title = $3, details = '', closing_note = null, caller_e164 = null where ${followUpsWhere}`, [
    phoneE164,
    ids,
    marker,
  ]);
  // A tarefa de lembrete de antes da atualização leva o título e os detalhes da pendência no payload.
  await q.exec(`update tasks set payload = payload || jsonb_build_object('title', $2::text, 'details', '') where call_id = any($1::uuid[]) and payload ? 'title'`, [ids, marker]);
  // A nota é o que a pessoa disse: sai inteira, e não trocada por marcador (como no prazo da memória).
  const notes = await q.exec(`delete from caller_notes where ${notesWhere}`, [phoneE164, ids]);
  const approvals = await q.exec(`update approvals set question = $2, context = ${ERASED} where call_id = any($1::uuid[])`, [ids, marker]);

  const calls = await q.exec(
    `update calls set
       summary = case when summary is null then null else $2 end,
       outcome_evidence = null,
       analysis = case when analysis is null or analysis ? 'purged' then analysis else ${PURGED_ANALYSIS_SQL} end,
       recording_pause_reason = null,
       -- O contexto do lead que a API de saída gravou (nome, e-mail, documento, o que o sistema de
       -- fora mandou) é dado da pessoa: sai junto.
       request_context = null,
       from_e164 = case when from_e164 = $1 then null else from_e164 end,
       to_e164 = case when to_e164 = $1 then null else to_e164 end,
       erased_at = $3
     where id = any($4::uuid[]) and erased_at is null`,
    [phoneE164, wholeCaller ? ERASED_TEXT : PURGED_SUMMARY_TEXT, now, ids],
  );

  const queued = await q.one("select 1 from tasks where kind = $1 and status = 'queued'", [ERASE_RECORDINGS_TASK]);
  const erasedBefore = await q.one("select 1 from calls where erased_at is not null limit 1");
  if (!queued && erasedBefore) await enqueueTask(q, { kind: ERASE_RECORDINGS_TASK, payload: {}, runAt: now });

  return { calls, events: events.size, followUps, notifications, approvals, notes, recordings };
}

/**
 * Apaga os arquivos de gravação de toda chamada apagada a pedido do titular nesta organização, e
 * registra quantos saíram e quantos ficaram. Arquivo que já não existe não conta. Arquivo que não
 * sai fica contado em `left`, com o motivo: quem chama decide repetir (a rotina lança, e a fila
 * tenta de novo).
 *
 * O `.part` sai antes do `.wav`. A chamada recebe `ended_at` antes de o processo de voz trocar o
 * `.part` pelo `.wav`; apagado o `.part`, a troca falha (o processo de voz registra a falha) e o
 * `.wav` nunca aparece. Se a troca já aconteceu, o `.wav` está lá e sai em seguida. Nas duas ordens
 * possíveis o arquivo sai nesta passagem, sem mexer no fim da chamada.
 *
 * ponytail: passa por todas as chamadas com `erased_at` a cada execução; são as apagadas por privacidade. Se crescerem, uma coluna `recording_erased_at` limita a varredura às pendentes.
 */
export async function removeErasedRecordings(db: Db, options: { dir: string; organizationId: string; now: Date; removeArchive?: (organizationId: string, callId: string) => Promise<void> }): Promise<{ removed: number; left: number; errors: string[] }> {
  const { dir, organizationId, now } = options;
  const ids = await withOrg(db, organizationId, (q) => q.many<{ id: string }>("select id from calls where erased_at is not null"));
  let removed = 0;
  const errors: string[] = [];
  for (const { id } of ids) {
    try { await options.removeArchive?.(organizationId, id); }
    catch (error) { errors.push(error instanceof Error ? error.message : String(error)); }
    const file = recordingPath(dir, organizationId, id);
    for (const target of [`${file}.part`, file]) {
      try {
        await rm(target);
        removed += 1;
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") continue;
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
  }
  const left = errors.length;
  if (removed > 0 || left > 0) await withOrg(db, organizationId, (q) => recordOrgEvent(q, "caller_recordings_erased", { removed, left }, now));
  return { removed, left, errors };
}
