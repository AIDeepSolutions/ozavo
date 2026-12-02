import { DEFAULT_TRANSCRIPT_RETENTION_DAYS, DEFAULT_PERSONAL_DATA_RETENTION_DAYS, PERSONAL_DATA_RETENTION_SETTING, LEGAL_BASIS_SETTING, legalBasisSchema, personalDataRetentionOf, CALL_RECORDING_SETTING, DEFAULT_CALLER_NOTES_RETENTION_DAYS, MAX_CALLER_NOTES_RETENTION_DAYS, MIN_CALLER_NOTES_RETENTION_DAYS, callerNotesRetention, MAX_TRANSCRIPT_RETENTION_DAYS, MIN_TRANSCRIPT_RETENTION_DAYS, PRIVACY_EVENT_KINDS, TRANSCRIPT_RETENTION_SETTING, callRecordingOf, transcriptRetentionOf } from "@ozavo/core";
import { handle } from "../../../../server/context";

const HISTORY_LIMIT = 50;

// Só dono ou administrador: o registro diz de quais telefones os dados foram exportados.
export const GET = handle({ configure: true }, async ({ q }) => {
  const stored = await q.one<{ value: unknown }>("select value from settings where key = $1", [TRANSCRIPT_RETENTION_SETTING]);
  const personal = await q.one<{ value: unknown }>("select value from settings where key = $1", [PERSONAL_DATA_RETENTION_SETTING]);
  const legal = await q.one<{ value: unknown }>("select value from settings where key = $1", [LEGAL_BASIS_SETTING]);
  const declaration = legalBasisSchema.safeParse(legal?.value);
  const recording = await q.one<{ value: unknown }>("select value from settings where key = $1", [CALL_RECORDING_SETTING]);
  const history = await q.many(
    `select e.id, e.at, e.kind, e.payload, u.name as "actorName"
       from organization_events e left join users u on u.id = e.actor_user_id
      where e.kind = any($1) order by e.at desc, e.id desc limit $2`,
    [PRIVACY_EVENT_KINDS, HISTORY_LIMIT],
  );
  const notes = await callerNotesRetention(q);
  return {
    retentionDays: transcriptRetentionOf(stored?.value),
    defaultTranscriptDays: DEFAULT_TRANSCRIPT_RETENTION_DAYS,
    personalDataRetentionDays: personalDataRetentionOf(personal?.value),
    defaultPersonalDataDays: DEFAULT_PERSONAL_DATA_RETENTION_DAYS,
    legalBasis: declaration.success ? declaration.data : "",
    recording: callRecordingOf(recording?.value),
    minDays: MIN_TRANSCRIPT_RETENTION_DAYS,
    maxDays: MAX_TRANSCRIPT_RETENTION_DAYS,
    // O prazo da memória (2A): o gravado, o que vale sem escolha, os limites da tela e o que está em vigor.
    notesRetention: {
      configured: notes.configured,
      days: notes.days,
      effective: notes.effective,
      defaultDays: DEFAULT_CALLER_NOTES_RETENTION_DAYS,
      minDays: MIN_CALLER_NOTES_RETENTION_DAYS,
      maxDays: MAX_CALLER_NOTES_RETENTION_DAYS,
    },
    history,
  };
});
