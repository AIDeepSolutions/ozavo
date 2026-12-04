"use client";

import { ArrowsLeftRight, BellRinging, CheckCircle, ClockCountdown, Coins, DotsNine, Gauge, type Icon, ListChecks, PhoneIncoming, PhoneOutgoing, PhoneX, Record as RecordIcon, SealQuestion, WarningOctagon, Wrench, XCircle } from "@phosphor-icons/react";
import Link from "next/link";
import type { ReactNode } from "react";
import en from "../i18n/en/timeline";
import es from "../i18n/es/timeline";
import { fill } from "../i18n/locales";
import ptBR from "../i18n/pt-BR/timeline";
import { useDict, useLocale } from "../i18n/provider";
import { classifyReasonCode } from "./classify-reason";
import { formatClock, formatDateTime, formatPhone } from "./format";
import type { CallEvent, FollowUp, Person } from "./types";

type NodeTone = "neutral" | "accent" | "ok" | "fail" | "speech" | "speech-agent";
interface Row {
  key: string;
  at: string;
  tone: NodeTone;
  icon?: Icon;
  side?: "left";
  body: ReactNode;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** Junta cada `tool_called` com o `tool_result` que o responde: na tela são uma coisa só. */
function pairTools(events: CallEvent[]): Array<{ event: CallEvent; result?: CallEvent }> {
  const used = new Set<string>();
  const out: Array<{ event: CallEvent; result?: CallEvent }> = [];
  events.forEach((event, index) => {
    if (used.has(event.id)) return;
    if (event.kind !== "tool_called") return void out.push({ event });
    const result = events.slice(index + 1).find((next) => next.kind === "tool_result" && next.payload.name === event.payload.name && !used.has(next.id));
    if (result) used.add(result.id);
    out.push({ event, result });
  });
  return out;
}

function Card({ title, tone, children }: { title: ReactNode; tone?: "accent" | "fail"; children?: ReactNode }) {
  const border = tone === "accent" ? "border-accent" : tone === "fail" ? "border-fail/50" : "border-line";
  return (
    <div className={`grid max-w-[52ch] gap-1.5 rounded-sm border bg-surface px-4 py-3 ${border}`}>
      <p className="font-bold">{title}</p>
      {children}
    </div>
  );
}

type TimelineDictionary = typeof ptBR;

/**
 * "Ligação não analisada: <motivo>", do payload de `analysis_not_done`. A mesma frase serve à linha
 * do tempo e ao detalhe da chamada: o teto (ou a falha) não aparece só num dos dois lugares.
 */
export function analysisNotDoneText(e: TimelineDictionary["events"], payload: Record<string, unknown>): string {
  const code = classifyReasonCode(payload);
  const known = Object.hasOwn(e.analysis_not_done_reasons, code) ? e.analysis_not_done_reasons[code] : undefined;
  return fill(e.analysis_not_done, { reason: known ? fill(known, { model: text(payload.model) }) : code });
}

/** O que a base de conhecimento fez neste turno (`llm_call.knowledge`): fonte, seção e pontuação de cada trecho, e o motivo de uma falha. Nunca o texto dos trechos. */
function KnowledgeNote({ e, knowledge, locale }: { e: TimelineDictionary["events"]; knowledge: unknown; locale: string }) {
  if (typeof knowledge !== "object" || knowledge === null) return null;
  const k = knowledge as Record<string, unknown>;
  const ms = Math.round(Number(k.retrievalMs) || 0).toLocaleString(locale);
  const fallback = text(k.fallback);
  const fallbackText = Object.hasOwn(e.llm_call_knowledge_fallback, fallback) ? e.llm_call_knowledge_fallback[fallback] : undefined;
  const hits = Array.isArray(k.hits) ? (k.hits as Array<Record<string, unknown>>) : [];
  if (k.mode === "full") return <Quiet>{e.llm_call_knowledge_full}</Quiet>;
  if (k.skipped === true) return <Quiet>{e.llm_call_knowledge_skipped}</Quiet>;
  const tags = [k.speculative === true ? e.llm_call_knowledge_tags.speculative : "", k.usedVector === true ? e.llm_call_knowledge_tags.vector : e.llm_call_knowledge_tags.words].filter((tag) => tag !== "");
  return (
    <>
      {fallbackText && <Quiet>{fallbackText}</Quiet>}
      {hits.length === 0 ? (
        <Quiet>{fill(e.llm_call_knowledge_none, { ms })}</Quiet>
      ) : (
        <>
          <Quiet>{fill(e.llm_call_knowledge_hits, { count: String(hits.length), ms, tags: `, ${tags.join(", ")}` })}</Quiet>
          <ul className="grid gap-0.5 pl-4 text-[0.87rem] text-muted">
            {hits.map((hit, index) => (
              <li key={`${text(hit.chunkId)}-${index}`}>
                {fill(e.llm_call_knowledge_hit, {
                  source: text(hit.sourceName) || "?",
                  section: text(hit.section) || "—",
                  score: typeof hit.vectorScore === "number" ? hit.vectorScore.toLocaleString(locale, { maximumFractionDigits: 2 }) : Number(hit.score).toLocaleString(locale, { maximumFractionDigits: 4 }),
                })}
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

const Quiet = ({ children }: { children: ReactNode }) => <p className="pt-1 text-muted">{children}</p>;
/** O lugar do texto que saiu a pedido de quem ligou (`erased` no payload). */
const Erased = ({ children }: { children: ReactNode }) => <p className="text-[0.87rem] text-muted italic">{children}</p>;

/**
 * A linha do tempo de uma chamada: cada evento de `call_events` vira um item legível preso ao fio.
 * Falas são conversa (quem ligou de um lado, agente do outro); o resto são marcos com ícone.
 */
export function Timeline({
  events,
  live,
  agentName,
  followUps = [],
  people = [],
}: {
  events: CallEvent[];
  live: boolean;
  agentName: string;
  /** As pendências da ligação: o evento leva só o id, e o título e a nota vêm daqui. */
  followUps?: FollowUp[];
  /** Nomes de quem aparece nos eventos de pendência (dono, quem fechou). */
  people?: Person[];
}) {
  const t = useDict(ptBR, en, es);
  const locale = useLocale();
  const e = t.events;
  const nameOf = (id: unknown): string => people.find((person) => person.id === id)?.name ?? t.removedPerson;
  const reason = (code: unknown): string => {
    const key = text(code);
    return Object.hasOwn(t.reasons, key) ? t.reasons[key as keyof typeof t.reasons] : key;
  };

  const rows: Row[] = pairTools(events).map(({ event, result }, index, all): Row => {
    const p = event.payload;
    const base = { key: event.id, at: event.at };
    const previous = all[index - 1]?.event.kind;
    switch (event.kind) {
      case "transcript_user":
      case "transcript_agent": {
        const user = event.kind === "transcript_user";
        return {
          ...base,
          tone: user ? "speech" : "speech-agent",
          side: user ? "left" : undefined,
          body: (
            <div className={`grid max-w-[46ch] gap-0.5 rounded-md px-4 py-2.5 ${user ? "bg-sunken" : "border border-line bg-surface"}`}>
              {previous !== event.kind ? <span className="text-[0.8rem] font-bold text-muted">{user ? t.speakers.user : agentName || t.speakers.agent}</span> : null}
              {p.purged === true ? <p className="text-muted italic">{p.erased === true ? e.transcript_erased : e.transcript_purged}</p> : <p className="leading-relaxed">{text(p.text)}</p>}
              {p.source === "stt" ? <p className="text-[0.8rem] text-muted">{e.transcript_from_recording}</p> : null}
            </div>
          ),
        };
      }
      case "transcription_failed": {
        // O provedor não devolveu o texto da gravação: o motivo fica na linha do tempo, para a falha
        // não existir só no extrato. O código e o HTTP ficam como detalhe para quem opera.
        const code = classifyReasonCode(p);
        const said = e.transcription_failed_body[code];
        return {
          ...base,
          tone: "fail",
          icon: WarningOctagon,
          body: (
            <Card tone="fail" title={e.transcription_failed}>
              <p className="text-muted">{said ? fill(said, { model: text(p.model) }) : e.transcription_failed_unknown}</p>
              {text(p.reason) ? <p className="data text-[0.87rem] text-muted">{text(p.reason)}{typeof p.status === "number" ? ` · HTTP ${p.status}` : ""}</p> : null}
            </Card>
          ),
        };
      }
      case "call_started": {
        const outbound = p.direction === "outbound";
        const said = outbound ? e.call_started_outbound : p.channel === "whatsapp" ? e.call_started_whatsapp : p.channel === "web" ? e.call_started_web : p.channel === "simulated" ? e.call_started_simulated : e.call_started;
        return { ...base, tone: "neutral", icon: outbound ? PhoneOutgoing : PhoneIncoming, body: <Quiet>{said}</Quiet> };
      }
      case "call_answered":
        return { ...base, tone: "ok", icon: CheckCircle, body: <Quiet>{e.call_answered}</Quiet> };
      case "recording_notice":
        return { ...base, tone: "neutral", icon: RecordIcon, body: <Quiet>{e.recording_notice}{text(p.text) ? `: ${text(p.text)}` : ""}</Quiet> };
      case "tool_called":
      case "tool_result": {
        const outcome = event.kind === "tool_result" ? event : result;
        const failed = outcome?.payload.ok === false;
        // Ferramenta cujos argumentos são texto sobre quem ligou: a linha do tempo não os guarda.
        const omitted = event.kind === "tool_called" && typeof p.args === "object" && p.args !== null && "omitted" in p.args;
        const hasArgs = event.kind === "tool_called" && !omitted && p.args !== null && p.args !== undefined && Object.keys(p.args).length > 0;
        return {
          ...base,
          tone: failed ? "fail" : "neutral",
          icon: Wrench,
          body: (
            <Card tone={failed ? "fail" : undefined} title={<>{e.tool} <span className="font-medium">{t.names[text(p.name)] ?? text(p.name)}</span></>}>
              <p className={failed ? "text-fail" : "text-muted"}>{outcome ? text(outcome.payload.message) : e.tool_running}</p>
              {text(outcome?.payload.error) ? <p className="text-[0.87rem] text-muted">{e.tool_operator_detail}: <span className="data">{text(outcome?.payload.error)}</span></p> : null}
              {omitted ? <p className="text-[0.87rem] text-muted">{e.tool_args_omitted}</p> : null}
              {p.erased === true || outcome?.payload.erased === true ? <Erased>{e.erased}</Erased> : null}
              {hasArgs ? (
                <details className="text-[0.87rem] text-muted">
                  <summary className="cursor-pointer font-bold hover:text-ink">{e.tool_args}</summary>
                  <pre className="data mt-1.5 overflow-x-auto rounded-xs bg-sunken p-2.5 whitespace-pre-wrap text-ink">{JSON.stringify(p.args, null, 2)}</pre>
                </details>
              ) : null}
            </Card>
          ),
        };
      }
      case "approval_requested":
        return {
          ...base,
          tone: "accent",
          icon: SealQuestion,
          body: (
            <Card tone="accent" title={e.approval_requested}>
              <p className="text-[1.07rem] leading-snug">{text(p.question)}</p>
              {text(p.context) ? <p className="whitespace-pre-line text-muted">{text(p.context)}</p> : null}
              {p.defaultOnTimeout === "approved" || p.defaultOnTimeout === "denied" ? <p className="text-[0.87rem] text-muted">{e.approval_default[p.defaultOnTimeout]}</p> : null}
              {p.erased === true ? <Erased>{e.erased}</Erased> : null}
            </Card>
          ),
        };
      case "approval_decided": {
        const outcome = p.outcome === "approved" || p.outcome === "denied" ? p.outcome : "expired";
        const decision = p.decision === "approved" || p.decision === "denied" ? p.decision : undefined;
        return {
          ...base,
          tone: outcome === "approved" ? "ok" : outcome === "denied" ? "fail" : "neutral",
          icon: outcome === "approved" ? CheckCircle : outcome === "denied" ? XCircle : ClockCountdown,
          body: <Card title={e.approval_decided[outcome]}>{outcome === "expired" && decision ? <p className="text-muted">{e.approval_applied[decision]}</p> : null}</Card>,
        };
      }
      case "human_notified":
        return {
          ...base,
          tone: "neutral",
          icon: BellRinging,
          body: (
            <Card title={e.human_notified}>
              <p className="whitespace-pre-line text-muted">{text(p.message) || text(p.body)}</p>
              {Array.isArray(p.channels) && p.channels.length > 0 ? <p className="text-[0.87rem] text-muted">{fill(e.human_notified_channels, { channels: p.channels.join(", ") })}</p> : null}
              {p.erased === true ? <Erased>{e.erased}</Erased> : null}
            </Card>
          ),
        };
      case "dtmf_sent":
        return { ...base, tone: "neutral", icon: DotsNine, body: <Quiet><span className="font-bold text-ink">{e.dtmf_sent}</span>{text(p.digits) ? <> · <span className="data">{text(p.digits)}</span></> : null}{p.erased === true ? <> · {e.erased}</> : null}</Quiet> };
      case "transfer_started":
        return {
          ...base,
          tone: "accent",
          icon: ArrowsLeftRight,
          body: (
            <Card title={e.transfer_started}>
              {text(p.to) ? <p className="data">{fill(e.transfer_to, { to: formatPhone(text(p.to)) })}</p> : null}
              {text(p.reason) ? <p className="text-muted">{text(p.reason)}</p> : null}
              {text(p.summary) ? <p className="text-[0.87rem] text-muted">{text(p.summary)}</p> : null}
              {p.erased === true ? <Erased>{e.erased}</Erased> : null}
            </Card>
          ),
        };
      case "transfer_completed":
        if (p.answered === false) {
          return {
            ...base,
            tone: "fail",
            icon: ArrowsLeftRight,
            body: <Card tone="fail" title={e.transfer_unanswered}>{text(p.status) ? <p className="data text-[0.87rem] text-muted">{text(p.status)}</p> : null}</Card>,
          };
        }
        return { ...base, tone: "ok", icon: ArrowsLeftRight, body: <Quiet>{e.transfer_completed}</Quiet> };
      case "engine_failed":
        return {
          ...base,
          tone: "fail",
          icon: WarningOctagon,
          body: (
            <Card tone="fail" title={e.engine_failed}>
              <p className="text-muted">{e.engine_failed_body}</p>
              {text(p.reason) || text(p.error) ? <p className="data text-[0.87rem] text-muted">{text(p.reason) || text(p.error)}</p> : null}
            </Card>
          ),
        };
      case "call_refused":
        return { ...base, tone: "fail", icon: PhoneX, body: <Card tone="fail" title={e.call_refused}><p className="text-muted">{reason(p.reason)}</p></Card> };
      case "voicemail_left": {
        const seconds = typeof p.recordedSeconds === "number" ? Math.max(0, Math.round(p.recordedSeconds)) : 0;
        const left = p.left === true;
        // Decisão 0018, escolha 2A: o recado é transcrito com a chave do agente do número; sem agente, não há chave.
        const noKey = left && p.reason === "no_agent";
        return {
          ...base,
          tone: left ? "ok" : "neutral",
          icon: RecordIcon,
          body: (
            <Quiet>
              <span className="font-bold text-ink">{left ? e.voicemail_left : e.voicemail_none}</span>
              {seconds > 0 ? ` · ${fill(e.voicemail_seconds, { seconds })}` : ""}
              {left ? null : ` — ${e.voicemail_none_body}`}
              {noKey ? ` — ${e.voicemail_no_key}` : null}
            </Quiet>
          ),
        };
      }
      case "voicemail_failed":
        return {
          ...base,
          tone: "fail",
          icon: WarningOctagon,
          body: (
            <Card tone="fail" title={e.voicemail_failed}>
              <p className="text-muted">{e.voicemail_failed_body}</p>
              {text(p.reason) ? <p className="data text-[0.87rem] text-muted">{text(p.reason)}</p> : null}
            </Card>
          ),
        };
      case "recording_skipped": {
        const mb = (value: unknown): string => Math.floor(Number(value) / 1e6).toLocaleString(locale);
        const lowDisk = p.reason === "low_disk";
        return {
          ...base,
          tone: "fail",
          icon: RecordIcon,
          body: (
            <Card tone="fail" title={e.recording_skipped}>
              <p className="text-muted">{lowDisk ? fill(e.recording_skipped_low_disk, { free: mb(p.freeBytes), min: mb(p.minFreeBytes) }) : e.recording_skipped_unavailable}</p>
              {!lowDisk && text(p.error) ? <p className="data text-[0.87rem] text-muted">{text(p.error)}</p> : null}
            </Card>
          ),
        };
      }
      case "recording_failed": {
        const body = p.reason === "disk_full" ? e.recording_failed_disk_full : p.reason === "disk_too_slow" ? e.recording_failed_disk_too_slow : e.recording_failed_write_failed;
        return {
          ...base,
          tone: "fail",
          icon: RecordIcon,
          body: (
            <Card tone="fail" title={e.recording_failed}>
              <p className="text-muted">{body}</p>
              {text(p.error) ? <p className="data text-[0.87rem] text-muted">{text(p.error)}</p> : null}
            </Card>
          ),
        };
      }
      case "recording_paused":
        return {
          ...base,
          tone: "neutral",
          icon: RecordIcon,
          body: (
            <Card title={e.recording_paused}>
              <p className="text-muted">{p.by === "human" ? e.recording_paused_human : e.recording_paused_agent}</p>
              {text(p.reason) ? <p className="text-[0.87rem] text-muted">“{text(p.reason)}”</p> : null}
              {p.reasonPurged === true ? <p className="text-[0.87rem] text-muted">{p.erased === true ? e.erased : e.recording_paused_reason_purged}</p> : null}
            </Card>
          ),
        };
      case "recording_saved": {
        // Na linha, o começo da impressão digital; a inteira fica à mão para copiar e conferir uma cópia.
        const sha256 = text(p.sha256);
        const size = (Number(p.bytes) / 1e6).toLocaleString(locale, { maximumFractionDigits: 1 });
        // A leitura para calcular a impressão falhou: a gravação está salva, só a impressão falta (issue 278).
        if (sha256 === "") return { ...base, tone: "neutral", icon: RecordIcon, body: <p className="max-w-[52ch] pt-1 text-muted">{fill(e.recording_saved_no_hash, { size })}</p> };
        return {
          ...base,
          tone: "neutral",
          icon: RecordIcon,
          body: (
            <div className="grid max-w-[52ch] gap-1 pt-1 text-muted">
              <p>{fill(e.recording_saved, { size, hash: sha256.slice(0, 12) })}</p>
              <details className="text-[0.87rem]">
                <summary className="cursor-pointer font-bold hover:text-ink">{e.recording_saved_full}</summary>
                <p className="mt-1.5">{e.recording_saved_body}</p>
                <p className="data mt-1.5 rounded-xs bg-sunken p-2.5 break-all text-ink select-all">{sha256}</p>
              </details>
            </div>
          ),
        };
      }
      case "cost_ceiling_reached":
        return { ...base, tone: "fail", icon: Coins, body: <Card tone="fail" title={e.cost_ceiling_reached}><p className="text-muted">{e.cost_ceiling_body}</p></Card> };
      case "outcome_not_classified": {
        const body = e.outcome_not_classified_body[classifyReasonCode(p)];
        return {
          ...base,
          tone: "fail",
          icon: SealQuestion,
          body: (
            <Card tone="fail" title={e.outcome_not_classified}>
              <p className="text-muted">{body ? fill(body, { model: text(p.model) }) : text(p.reason)}</p>
              {typeof p.status === "number" ? <p className="data text-[0.87rem] text-muted">{fill(e.outcome_not_classified_status, { status: String(p.status) })}</p> : null}
            </Card>
          ),
        };
      }
      case "call_analyzed":
        return { ...base, tone: "ok", icon: Gauge, body: <Quiet><span className="font-bold text-ink">{fill(e.call_analyzed, { score: String(p.score) })}</span></Quiet> };
      case "analysis_not_done":
        return {
          ...base,
          tone: "fail",
          icon: Gauge,
          body: (
            <Card tone="fail" title={analysisNotDoneText(e, p)}>
              {typeof p.status === "number" ? <p className="data text-[0.87rem] text-muted">{fill(e.outcome_not_classified_status, { status: String(p.status) })}</p> : null}
            </Card>
          ),
        };
      case "call_ended":
        return { ...base, tone: "neutral", icon: PhoneX, body: <Quiet><span className="font-bold text-ink">{e.call_ended}</span>{reason(p.reason) ? ` · ${reason(p.reason)}` : ""}</Quiet> };
      case "task_queued":
        return { ...base, tone: "neutral", icon: ClockCountdown, body: <Quiet>{e.task_queued}{text(p.title) || text(p.kind) ? `: ${text(p.title) || (t.names[text(p.kind)] ?? text(p.kind))}` : ""}</Quiet> };
      case "follow_up_created":
      case "follow_up_assigned":
      case "follow_up_closed": {
        const followUp = followUps.find((candidate) => candidate.id === p.followUpId);
        const closed = event.kind === "follow_up_closed";
        const status = p.status === "canceled" ? "canceled" : "done";
        const owner = p.ownerUserId === null || p.ownerUserId === undefined ? e.follow_up_team : fill(e.follow_up_owner, { name: nameOf(p.ownerUserId) });
        return {
          ...base,
          tone: closed ? (status === "done" ? "ok" : "neutral") : "accent",
          icon: closed ? (status === "done" ? CheckCircle : XCircle) : ListChecks,
          body: (
            <Card title={closed ? e.follow_up_closed[status] : event.kind === "follow_up_created" ? e.follow_up_created : e.follow_up_assigned}>
              {followUp ? <p className="text-[1.07rem] leading-snug">{followUp.title}</p> : <p className="text-muted italic">{e.follow_up_gone}</p>}
              {closed ? (
                <>
                  {followUp?.closingNote ? <p className="whitespace-pre-line">{followUp.closingNote}</p> : null}
                  <p className="text-[0.87rem] text-muted">{fill(e.follow_up_closed_by, { name: nameOf(p.closedBy) })}</p>
                </>
              ) : (
                <p className="text-[0.87rem] text-muted">
                  {p.reason === "owner_disabled" ? e.follow_up_owner_disabled : owner}
                  {event.kind === "follow_up_created" && text(p.dueAt) ? ` · ${fill(e.follow_up_due, { when: formatDateTime(text(p.dueAt), locale) })}` : ""}
                </p>
              )}
              {followUp ? (
                <Link href="/follow-ups" className="text-[0.87rem] font-bold text-muted underline-offset-4 hover:text-ink hover:underline">
                  {e.follow_up_link}
                </Link>
              ) : null}
            </Card>
          ),
        };
      }
      case "task_finished": {
        const failed = p.outcome === "failed" || text(p.error) !== "";
        return { ...base, tone: failed ? "fail" : "ok", icon: failed ? XCircle : CheckCircle, body: <Quiet>{failed ? e.task_failed : e.task_finished}{text(p.kind) ? `: ${t.names[text(p.kind)] ?? text(p.kind)}` : ""}</Quiet> };
      }
      case "caller_unanswered": {
        // A guarda contra o silêncio agiu: o ruído escondeu do provedor o fim da fala de quem ligou.
        const said = p.action === "asked_to_repeat" ? e.caller_unanswered.asked_to_repeat : e.caller_unanswered.turn_closed;
        const seconds = (Number(p.waitedMs) / 1000).toLocaleString(locale, { maximumFractionDigits: 1 });
        return { ...base, tone: "neutral", icon: ClockCountdown, body: <Quiet>{fill(said, { seconds })}</Quiet> };
      }
      case "turn_latency": {
        const ms = (value: unknown): string => Math.round(Number(value)).toLocaleString(locale);
        // Eventos novos trazem as etapas; os antigos, só o total.
        if (typeof p.endpointMs !== "number") return { ...base, tone: "neutral", icon: Gauge, body: <Quiet>{fill(e.turn_latency, { rtt: ms(p.rttMs), ttfb: ms(p.ttfbMs), llm: ms(p.llmFirstTokenMs) })}</Quiet> };
        const notes = [
          typeof p.provider === "string" && p.provider !== "" ? fill(e.turn_latency_note_provider, { provider: p.provider }) : "",
          p.bridge === true ? fill(e.turn_latency_note_bridge, { answer: ms(p.answerMs) }) : "",
          p.speculation === "hit" ? e.turn_latency_note_hit : p.speculation === "miss" ? e.turn_latency_note_miss : "",
          typeof p.retries === "number" && p.retries > 0 ? e.turn_latency_note_retries : "",
        ].join("");
        return { ...base, tone: "neutral", icon: Gauge, body: <Quiet>{fill(e.turn_latency_stages, { rtt: ms(p.rttMs), endpoint: ms(p.endpointMs), model: ms(p.modelMs), sentence: ms(p.firstSentenceMs), ttfb: ms(p.ttfbMs), notes })}</Quiet> };
      }
      case "llm_call": {
        // O corte pelo teto de saída (`length`) é o que mais importa ver: a resposta do agente ficou incompleta.
        const n = (value: unknown): string => (typeof value === "number" ? Math.round(value).toLocaleString(locale) : "?");
        const label = (value: unknown): string => (typeof value === "string" && value !== "" ? value : "?");
        if (p.fallback === true) return { ...base, tone: "accent", icon: Gauge, body: <Quiet>{fill(e.llm_call_fallback, { status: n(p.fallbackStatus) })}</Quiet> };
        if (p.purpose === "warmup") return { ...base, tone: "neutral", icon: Gauge, body: <Quiet>{fill(e.llm_call_warmup, { model: label(p.model), provider: label(p.provider), prompt: n(p.promptTokens), cached: n(p.cachedTokens), ms: n(p.firstTokenMs) })}</Quiet> };
        if (p.purpose === "speculative") return { ...base, tone: "neutral", icon: Gauge, body: <Quiet>{fill(e.llm_call_speculative, { model: label(p.model), prompt: n(p.promptTokens) })}</Quiet> };
        return {
          ...base,
          tone: p.finishReason === "length" ? "accent" : "neutral",
          icon: Gauge,
          body: (
            <>
              <Quiet>{fill(e.llm_call, { model: label(p.model), provider: label(p.provider), prompt: n(p.promptTokens), cached: n(p.cachedTokens), reasoning: n(p.reasoningTokens), finish: label(p.finishReason) })}</Quiet>
              <KnowledgeNote e={e} knowledge={p.knowledge} locale={locale} />
            </>
          ),
        };
      }
      case "knowledge_loaded": {
        const sourceCount = Number(p.sources);
        const failed = typeof p.fallback === "string";
        const reasonText = text(p.fallback);
        const reason = Object.hasOwn(e.knowledge_unavailable_reasons, reasonText) ? e.knowledge_unavailable_reasons[reasonText] : reasonText;
        const mode = text(p.mode);
        return {
          ...base,
          tone: failed ? "accent" : "neutral",
          icon: Gauge,
          body: (
            <Quiet>
              {failed
                ? fill(e.knowledge_loaded_unavailable, { reason: reason ?? reasonText })
                : fill(e.knowledge_loaded, { sources: String(sourceCount), tokens: Number(p.tokens).toLocaleString(locale), mode: (Object.hasOwn(e.knowledge_modes, mode) ? e.knowledge_modes[mode] : mode) ?? mode, ms: Math.round(Number(p.loadMs)).toLocaleString(locale) })}
            </Quiet>
          ),
        };
      }
      case "provider_key_rotated": {
        const to = text(p.to);
        return {
          ...base,
          tone: to ? "neutral" : "fail",
          icon: Coins,
          body: <Quiet>{to ? fill(e.provider_key_rotated, { from: text(p.from), to }) : fill(e.provider_key_exhausted, { from: text(p.from) })}</Quiet>,
        };
      }
      case "webhook_queue_failed":
        return { ...base, tone: "fail", body: <Quiet>{fill(e.webhook_queue_failed, { error: String(p.error ?? "") })}</Quiet> };
      default:
        return { ...base, tone: "neutral", body: <Quiet>{e.unknown} <span className="data">{event.kind}</span></Quiet> };
    }
  });

  if (rows.length === 0 && !live) return <p className="text-muted">{t.empty}</p>;

  return (
    <ol className="thread" data-live={live}>
      {rows.map((row) => {
        const IconComponent = row.icon;
        return (
          <li key={row.key} className="thread-row" data-side={row.side}>
            <span className="thread-node" data-tone={row.tone}>
              {IconComponent ? <IconComponent size={16} weight="duotone" aria-hidden /> : null}
            </span>
            <div className="thread-body">{row.body}</div>
            <time className="thread-time data" dateTime={row.at}>
              {formatClock(row.at, locale)}
            </time>
          </li>
        );
      })}
      {live ? (
        <li className="thread-row">
          <span className="thread-node" data-tone="accent">
            <span className="live-dot" />
          </span>
          <div className="thread-body grid gap-0.5 pt-1">
            <p className="font-bold text-accent-strong">{t.live}</p>
            <p className="text-[0.87rem] text-muted">{t.liveHint}</p>
          </div>
        </li>
      ) : null}
    </ol>
  );
}
