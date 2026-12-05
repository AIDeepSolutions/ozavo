import { access } from "node:fs/promises";
import { callerSideSql, recordOrgEvent, recordingPath } from "@ozavo/core";
import { z } from "zod";
import { handle } from "../../../../../server/context";
import { phone } from "../../../../../server/shapes";

// Tudo o que a organização guarda sobre um telefone, uma linha por registro: as chamadas em que ele
// é o outro lado (quem ligou, na recebida; quem recebeu, na feita), com o mesmo critério do
// apagamento (`callerSideSql`), para a linha da empresa nunca devolver as chamadas de todo mundo.
// Vão o desfecho e a fala que o sustenta, a análise (inteira, ou a expurgada depois do prazo de
// guarda) e a nota, o pedido para parar a gravação (quando, por quem e o motivo, enquanto o prazo de
// guarda não o apaga), os eventos delas (a fala expurgada sai com o marcador `{ "purged": true }`),
// a entrada na lista de não ligar e as pendências do número, abertas e fechadas, com título,
// detalhes e nota de fechamento, e as notas do agente sobre o número (fatia 3 do desenho de 13/11).
// Base: a consulta de @webtecnica no PR #66. Sem filtro de
// organização à mão: `withOrg` só deixa ver a da sessão, e é isso que impede a ficha de levar o
// que a pessoa disse a outra empresa da mesma instalação. Cada chamada diz se tem gravação
// (`recording`), sem o áudio: ele sai pela tela da chamada, e embutido em base64 faria o arquivo
// de texto crescer cerca de 2,5 MB por minuto de conversa (registro 0016).
const RECORD_SQL = `
  with record as (
    select c.started_at as sort_at, c.id as call_id, 0 as rank, 0::bigint as seq,
           json_build_object(
             'type', 'call', 'call', c.id, 'direction', c.direction, 'from', c.from_e164, 'to', c.to_e164,
             'status', c.status, 'endReason', c.end_reason, 'engine', c.engine, 'startedAt', c.started_at,
             'answeredAt', c.answered_at, 'endedAt', c.ended_at, 'costCents', c.cost_cents, 'summary', c.summary,
             'outcome', c.outcome, 'outcomeConfidence', c.outcome_confidence, 'outcomeEvidence', c.outcome_evidence,
             'analysis', c.analysis, 'analysisScore', c.analysis_score,
             'recordingPausedAt', c.recording_paused_at, 'recordingPausedBy', c.recording_paused_by,
             'recordingPauseReason', c.recording_pause_reason, 'requestContext', c.request_context
           ) as line
      from calls c
     where ${callerSideSql("c.")}
    union all
    select c.started_at, c.id, 1, e.id,
           json_build_object('type', 'event', 'call', e.call_id, 'at', e.at, 'kind', e.kind, 'payload', e.payload)
      from call_events e join calls c on c.id = e.call_id and c.organization_id = e.organization_id
     where ${callerSideSql("c.")}
    union all
    select d.created_at, null, 2, 0, json_build_object('type', 'do_not_call', 'phone', d.e164, 'reason', d.reason, 'since', d.created_at)
      from do_not_call d
     where d.e164 = $1
    union all
    select f.created_at, f.call_id, 3, 0,
           json_build_object(
             'type', 'follow_up', 'followUp', f.id, 'call', f.call_id, 'phone', f.caller_e164, 'title', f.title,
             'details', f.details, 'status', f.status, 'dueAt', f.due_at, 'createdAt', f.created_at,
             'closedAt', f.closed_at, 'closingNote', f.closing_note
           )
      from follow_ups f
     where f.caller_e164 = $1
    union all
    select n.created_at, n.call_id, 4, 0,
           json_build_object('type', 'note', 'note', n.id, 'call', n.call_id, 'phone', n.caller_e164, 'text', n.text, 'createdAt', n.created_at)
      from caller_notes n
     where n.caller_e164 = $1
    union all
    select b.created_at, null, 5, 0,
           json_build_object(
             'type', 'collection_debt', 'reference', b.reference, 'name', b.guardian_name, 'phone', b.phone_e164,
             'dueOn', b.due_on, 'amountCents', b.amount_cents, 'status', b.status, 'paymentLink', b.payment_link,
             'sourceUpdatedAt', b.source_updated_at, 'createdAt', b.created_at,
             'history', (select coalesce(json_agg(json_build_object('kind', e.kind, 'at', e.at, 'promisedOn', e.promised_on, 'amountCents', e.amount_cents) order by e.at), '[]'::json)
                           from collection_events e where e.debt_id = b.id and e.organization_id = b.organization_id)
           )
      from collection_debts b
     where b.phone_e164 = $1
    union all
    select fc.created_at, null, 6, 0,
           json_build_object(
             'type', 'funnel_contact', 'contact', fc.id, 'name', fc.name, 'phone', fc.phone_e164, 'email', fc.email,
             'source', fc.source, 'contactBasis', fc.contact_basis, 'optedOut', fc.opted_out, 'createdAt', fc.created_at,
             'opportunities', (select coalesce(json_agg(json_build_object('unit', o.unit, 'period', o.period, 'interest', o.interest, 'stage', o.stage, 'source', o.source, 'createdAt', o.created_at) order by o.created_at), '[]'::json)
                                 from funnel_opportunities o where o.contact_id = fc.id and o.organization_id = fc.organization_id),
             'responses', (select coalesce(json_agg(json_build_object('channel', r.channel, 'priority', r.priority, 'dueAt', r.due_at, 'closedAt', r.closed_at) order by r.created_at), '[]'::json)
                             from lead_responses r where r.contact_id = fc.id and r.organization_id = fc.organization_id),
             'campaigns', (select coalesce(json_agg(json_build_object('campaign', k.name, 'playbook', k.playbook, 'channel', k.channel, 'status', i.status,
                                 'reason', i.reason, 'skipReason', i.skip_reason, 'stopReason', i.stop_reason, 'attempts', i.attempts, 'createdAt', i.created_at,
                                 'touches', (select coalesce(json_agg(json_build_object('channel', t.channel, 'simulated', t.simulated, 'at', t.at, 'result', t.result, 'outcome', t.outcome) order by t.at), '[]'::json)
                                               from campaign_touches t where t.item_id = i.id and t.organization_id = i.organization_id)) order by i.created_at), '[]'::json)
                             from campaign_items i join campaigns k on k.id = i.campaign_id and k.organization_id = i.organization_id
                            where i.contact_id = fc.id and i.organization_id = fc.organization_id),
             'retention', json_build_object(
               'feedback', (select coalesce(json_agg(json_build_object('source', f.source, 'survey', s.name, 'answers', f.answers, 'comment', f.comment, 'signal', f.signal, 'createdAt', f.created_at) order by f.created_at), '[]'::json)
                              from contact_feedback f left join surveys s on s.id = f.survey_id and s.organization_id = f.organization_id
                             where f.contact_id = fc.id and f.organization_id = fc.organization_id),
               'tasks', (select coalesce(json_agg(json_build_object('kind', t.kind, 'reason', t.reason, 'rating', t.rating, 'questionId', t.question_id, 'summary', t.summary, 'status', t.status, 'createdAt', t.created_at, 'closedAt', t.closed_at) order by t.created_at), '[]'::json)
                           from retention_tasks t where t.contact_id = fc.id and t.organization_id = fc.organization_id),
               'invites', (select coalesce(json_agg(json_build_object('survey', s.name, 'status', i.status, 'skipReason', i.skip_reason, 'createdAt', i.created_at) order by i.created_at), '[]'::json)
                             from survey_invites i join surveys s on s.id = i.survey_id and s.organization_id = i.organization_id
                            where i.contact_id = fc.id and i.organization_id = fc.organization_id))
           )
      from funnel_contacts fc
     where fc.phone_e164 = $1
    union all
    select lc.received_at, null, 7, 0,
           json_build_object(
             'type', 'lead_capture', 'capture', lc.id, 'channel', lc.channel, 'status', lc.status, 'phone', lc.phone_e164,
             'source', lc.source, 'campaign', lc.campaign, 'utm', lc.utm, 'contactBasis', lc.contact_basis,
             'consentVersion', lc.consent_version, 'payload', lc.payload, 'receivedAt', lc.received_at
           )
      from lead_captures lc
     where lc.phone_e164 = $1
    union all
    select v.created_at, null, 8, 0,
           json_build_object(
             'type', 'school_visit', 'visit', v.id, 'name', v.guardian_name, 'phone', v.phone_e164, 'startsAt', v.starts_at,
             'appointmentRef', v.appointment_ref, 'status', v.status, 'createdAt', v.created_at, 'updatedAt', v.updated_at,
             'history', (select coalesce(json_agg(json_build_object('from', e.from_status, 'to', e.to_status, 'startsAt', e.starts_at, 'at', e.at) order by e.at), '[]'::json)
                           from school_visit_events e where e.visit_id = v.id and e.organization_id = v.organization_id),
             'simulatedQueue', (select coalesce(json_agg(json_build_object('kind', m.kind, 'reason', m.reason, 'dueAt', m.due_at, 'status', m.status) order by m.due_at), '[]'::json)
                           from school_visit_messages m where m.visit_id = v.id and m.organization_id = v.organization_id)
           )
      from school_visits v
     where v.phone_e164 = $1
  )
  select line from record order by sort_at, call_id nulls last, rank, seq`;

type Line = { type: "call" | "event" | "do_not_call" | "follow_up" | "note" | "collection_debt" | "funnel_contact" | "lead_capture" | "school_visit" } & Record<string, unknown>;

/**
 * Exporta a ficha de um telefone como NDJSON e registra quem exportou, de qual telefone e quando,
 * mesmo quando nada foi achado: a consulta em si já é um acesso ao dado. O telefone não vai para
 * o log do processo; só para o registro da organização, que só dono ou administrador lê.
 */
export const POST = handle({ body: z.object({ phone }), configure: true }, async ({ q, body, session, deps }) => {
  const now = deps.clock.now();
  const lines = (await q.many<{ line: Line }>(RECORD_SQL, [body.phone])).map((row) => row.line);
  // O que vale é o arquivo no disco, e não se a gravação estava ligada: o prazo de guarda já pode tê-lo apagado.
  for (const line of lines) {
    if (line.type === "call") line.recording = await access(recordingPath(deps.recordingsDir, q.organizationId, String(line.call))).then(() => true, () => false);
  }
  const count = (type: Line["type"]): number => lines.filter((line) => line.type === type).length;
  const counts = { calls: count("call"), events: count("event"), doNotCall: count("do_not_call") > 0, followUps: count("follow_up"), notes: count("note"), ...(count("collection_debt") > 0 ? { debts: count("collection_debt") } : {}), ...(count("funnel_contact") > 0 ? { contacts: count("funnel_contact") } : {}), ...(count("lead_capture") > 0 ? { leadCaptures: count("lead_capture") } : {}), ...(count("school_visit") > 0 ? { visits: count("school_visit") } : {}) };
  await recordOrgEvent(q, "caller_data_exported", { phone: body.phone, ...counts }, now, session.userId);
  return { phone: body.phone, exportedAt: now, counts, content: lines.map((line) => `${JSON.stringify(line)}\n`).join("") };
});
