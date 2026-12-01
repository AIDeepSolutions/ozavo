import { recordOrgEvent } from "@ozavo/core";
import { z } from "zod";
import { wavDurationSeconds } from "../../../../../../server/agent-assist-wav";
import { ApiError, handle, notFound, type RouteContext } from "../../../../../../server/context";
import {
  resolveAssistTranscriber,
  transcribeAudioWithProvider,
  type ResolvedAssistTranscriber,
} from "../../../../../../server/agent-assist-transcribe";

const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
const MULTIPART_OVERHEAD = 64 * 1024;
const ALLOWED_MIME_PREFIXES = ["audio/wav", "audio/x-wav", "audio/wave"];

const metaSchema = z.object({
  locale: z.enum(["pt-BR", "en", "es"]).default("pt-BR"),
  seconds: z.coerce.number().min(0.1).max(300).default(10),
  agentId: z.uuid().optional(),
});

interface AudioUpload {
  audio: Uint8Array;
  mimeType: string;
  locale: "pt-BR" | "en" | "es";
  seconds: number;
  agentId?: string;
}

interface TranscribePlan {
  transcriber: ResolvedAssistTranscriber;
  upload: AudioUpload;
}

function normalizeMime(raw: string): string {
  return (raw.split(";")[0] ?? "").trim().toLowerCase();
}

async function readAudioUpload(request: Request): Promise<AudioUpload> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.startsWith("multipart/form-data")) {
    throw new ApiError(415, "transcription_unsupported_type", "Send the recorded audio as multipart/form-data.");
  }
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_AUDIO_BYTES + MULTIPART_OVERHEAD) {
    throw new ApiError(413, "transcription_audio_too_large", "The recorded audio is over the 10 MB limit.");
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new ApiError(400, "invalid_upload", "The audio upload could not be read.");
  }
  const file = form.get("audio");
  if (!(file instanceof File)) {
    throw new ApiError(400, "validation_error", "audio: a recorded audio file is required");
  }
  if (file.size === 0) {
    throw new ApiError(422, "transcription_no_speech", "The recorded audio is empty.");
  }
  if (file.size > MAX_AUDIO_BYTES) {
    throw new ApiError(413, "transcription_audio_too_large", "The recorded audio is over the 10 MB limit.");
  }
  const mime = normalizeMime(file.type || "audio/wav");
  if (!ALLOWED_MIME_PREFIXES.includes(mime)) {
    throw new ApiError(415, "transcription_unsupported_type", "Unsupported audio format.");
  }
  const rawAgentId = form.get("agentId");
  const parsedMeta = metaSchema.safeParse({
    locale: form.get("locale") ?? undefined,
    seconds: form.get("seconds") ?? undefined,
    agentId: typeof rawAgentId === "string" && rawAgentId.trim() !== "" ? rawAgentId.trim() : undefined,
  });
  if (!parsedMeta.success) {
    const problems = parsedMeta.error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`);
    throw new ApiError(400, "validation_error", problems.join("; "));
  }
  const audio = new Uint8Array(await file.arrayBuffer());
  const seconds = wavDurationSeconds(audio);
  if (seconds === null) {
    throw new ApiError(422, "transcription_invalid_audio", "A valid PCM WAV recording is required.");
  }
  if (seconds > 300) {
    throw new ApiError(413, "transcription_audio_too_long", "The recorded audio is over the 300 second limit.");
  }
  return {
    audio,
    mimeType: mime,
    locale: parsedMeta.data.locale,
    seconds,
    agentId: parsedMeta.data.agentId,
  };
}

/**
 * Transcreve uma resposta falada no assistente de criação de agente.
 * Reaproveita os transcritores já existentes no Ozavo (OpenAI, Gemini e Deepgram do pipeline),
 * respeita as mesmas permissões (`configure: true`) e isolamento por `withOrg`, e registra o
 * consumo em `organization_events` (`agent_prompt_assisted`, `mode: "transcribe"`).
 */
export function POST(request: Request, context: RouteContext): Promise<Response> {
  let upload: AudioUpload | undefined;
  return handle<z.ZodType<undefined>, TranscribePlan>(
    {
      configure: true,
      before: async ({ request: incoming }) => {
        upload = await readAudioUpload(incoming);
      },
      after: async (plan, { org, deps, session }) => {
        const result = await transcribeAudioWithProvider(
          plan.transcriber,
          {
            audio: plan.upload.audio,
            mimeType: plan.upload.mimeType,
            seconds: plan.upload.seconds,
            language: plan.upload.locale,
          },
          { fetch: deps.fetch },
        );

        await org((q) =>
          recordOrgEvent(
            q,
            "agent_prompt_assisted",
            {
              mode: "transcribe",
              provider: result.provider,
              model: result.model,
              seconds: Math.round(result.usage.seconds * 10) / 10,
              inputTokens: result.usage.inputTokens,
              outputTokens: result.usage.outputTokens,
              costMicrocents: result.usage.costMicrocents,
              fallback: !result.ok,
              ...(result.ok ? {} : { failure: result.failure, status: result.status }),
            },
            deps.clock.now(),
            session.userId,
          ),
        );

        if (!result.ok) {
          throw new ApiError(502, "transcription_failed", `The transcription provider failed (${result.failure}).`);
        }
        if (result.text === "") {
          throw new ApiError(422, "transcription_no_speech", "The provider found no speech in the audio.");
        }
        return {
          text: result.text,
          provider: result.provider,
          model: result.model,
          usage: result.usage,
        };
      },
    },
    async ({ q, deps }) => {
      if (!upload) throw new ApiError(400, "validation_error", "audio: nothing was sent");
      if (upload.agentId !== undefined) {
        const owned = await q.one<{ id: string }>("select id from agents where id = $1", [upload.agentId]);
        if (!owned) throw notFound();
      }
      const transcriber = await resolveAssistTranscriber(q, deps.secretKey);
      if (!transcriber) {
        throw new ApiError(409, "transcription_no_key", "No engine with transcription capability has a key configured.");
      }
      return { transcriber, upload };
    },
  )(request, context);
}
