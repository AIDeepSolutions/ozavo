"use client";

import { Check, CircleNotch, Microphone, Sparkle, Stop } from "@phosphor-icons/react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { AgentsDictionary } from "../../../i18n/pt-BR/agents";
import { fill } from "../../../i18n/locales";
import { useLocale } from "../../../i18n/provider";
import { ApiFailure, api, apiForm } from "../../../ui/api";
import { Button, Field, Panel, Select, TextArea } from "../../../ui/kit";
import { prepareRecordedAudio } from "./audio-wav";
import {
  DIRECTIONS,
  EMPTY_ANSWERS,
  EMPTY_NORTH,
  PURPOSES,
  QUESTION_KEYS,
  SECTORS,
  TONES,
  buildFallbackSuggestion,
  buildPromptTemplate,
  canAdvanceQuestion,
  questionKeyAt,
  type Direction,
  type Purpose,
  type QuestionKey,
  type Sector,
  type Tone,
  type WizardAnswers,
  type WizardNorth,
  type WizardRefinement,
} from "./instruction-builder";

type FallbackReason = "no_key" | "provider_failed";

interface AssistResponse {
  text: string;
  source: "ai" | "template";
  fallbackReason?: FallbackReason;
}

interface SuggestionEntry {
  text: string;
  source: "ai" | "template";
  fallbackReason?: FallbackReason;
}

const TOTAL_BARS = 7;

function formatElapsed(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs < 10 ? "0" : ""}${secs}`;
}

export function InstructionWizard({ t, onComplete, onScratch }: {
  t: AgentsDictionary["wizard"];
  onComplete(instructions: string): void;
  onScratch(): void;
}) {
  const locale = useLocale();
  const baseId = useId();
  /** 0 = norte, 1..6 = perguntas 1..6, 7 = revisão das instruções montadas */
  const [step, setStep] = useState(0);
  const [north, setNorth] = useState<WizardNorth>(EMPTY_NORTH);
  const [answers, setAnswers] = useState<WizardAnswers>(EMPTY_ANSWERS);

  const [suggestions, setSuggestions] = useState<Partial<Record<QuestionKey, SuggestionEntry>>>({});
  const [avoidHistory, setAvoidHistory] = useState<Partial<Record<QuestionKey, string[]>>>({});
  const [loadingSuggestion, setLoadingSuggestion] = useState(false);

  const [composedPrompt, setComposedPrompt] = useState("");
  const [composeFallback, setComposeFallback] = useState<FallbackReason | undefined>(undefined);
  const [composing, setComposing] = useState(false);
  const [activeRefinement, setActiveRefinement] = useState<WizardRefinement>("default");

  const [audioState, setAudioState] = useState<"idle" | "recording" | "transcribing">("idle");
  const [audioError, setAudioError] = useState<string | null>(null);
  const [recordingSec, setRecordingSec] = useState(0);
  const [transcribedSec, setTranscribedSec] = useState<Partial<Record<QuestionKey, number>>>({});

  const suggestSeq = useRef(0);
  const composeSeq = useRef(0);
  const audioSeq = useRef(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const recordStartedAtRef = useRef(0);
  const answersRef = useRef(answers);
  answersRef.current = answers;

  useEffect(() => {
    if (audioState !== "recording") return;
    const id = setInterval(() => {
      const elapsed = Math.max(0, Math.floor((performance.now() - recordStartedAtRef.current) / 1000));
      setRecordingSec(elapsed);
      if (elapsed >= 300 && recorderRef.current?.state === "recording") recorderRef.current.stop();
    }, 500);
    return () => clearInterval(id);
  }, [audioState]);

  const releaseMedia = useCallback(() => {
    const recorder = recorderRef.current;
    recorderRef.current = null;
    if (recorder && recorder.state !== "inactive") {
      try {
        recorder.ondataavailable = null;
        recorder.onstop = null;
        recorder.onerror = null;
        recorder.stop();
      } catch {
        // Ignora estado já encerrado pelo navegador ao trocar de passo.
      }
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) track.stop();
      streamRef.current = null;
    }
    chunksRef.current = [];
  }, []);

  useEffect(() => {
    return () => {
      audioSeq.current++;
      releaseMedia();
    };
  }, [releaseMedia]);

  // Trocar de pergunta encerra eventual gravação pendente e limpa o aviso curto anterior.
  useEffect(() => {
    audioSeq.current++;
    releaseMedia();
    setAudioState("idle");
    setAudioError(null);
  }, [step, releaseMedia]);

  const startRecording = async (targetKey: QuestionKey) => {
    setAudioError(null);
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setAudioError(t.audioUnsupported);
      return;
    }
    const seq = ++audioSeq.current;
    releaseMedia();
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      if (seq === audioSeq.current) setAudioError(t.audioPermissionDenied);
      return;
    }
    if (seq !== audioSeq.current) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream);
    } catch {
      for (const track of stream.getTracks()) track.stop();
      setAudioError(t.audioUnsupported);
      return;
    }

    streamRef.current = stream;
    recorderRef.current = recorder;
    chunksRef.current = [];
    recordStartedAtRef.current = performance.now();
    setRecordingSec(0);

    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
    };

    recorder.onerror = () => {
      if (seq !== audioSeq.current) return;
      releaseMedia();
      setAudioState("idle");
      setAudioError(t.audioTranscribeFailed);
    };

    recorder.onstop = () => {
      const chunks = chunksRef.current.slice();
      const elapsedSeconds = Math.max(0.5, (performance.now() - recordStartedAtRef.current) / 1000);
      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) track.stop();
        streamRef.current = null;
      }
      recorderRef.current = null;
      chunksRef.current = [];
      if (seq !== audioSeq.current) return;

      const mimeType = recorder.mimeType || chunks[0]?.type || "audio/webm";
      const rawBlob = new Blob(chunks, { type: mimeType });
      if (rawBlob.size === 0) {
        setAudioState("idle");
        setAudioError(t.audioNoSpeech);
        return;
      }

      setAudioState("transcribing");
      void (async () => {
        try {
          const prepared = await prepareRecordedAudio(rawBlob);
          if (seq !== audioSeq.current) return;
          const form = new FormData();
          form.set("audio", prepared.blob, prepared.filename);
          form.set("locale", locale);
          form.set("seconds", String(Math.min(300, Math.max(elapsedSeconds, prepared.seconds))));
          const result = await apiForm<{ text: string }>("/agents/assist/transcribe", form);
          if (seq !== audioSeq.current) return;
          const spoken = result.text.trim();
          if (spoken) {
            setAnswers((current) => {
              const existing = current[targetKey].trim();
              return { ...current, [targetKey]: existing ? `${existing}\n${spoken}` : spoken };
            });
            setTranscribedSec((current) => ({ ...current, [targetKey]: Math.max(1, Math.round(elapsedSeconds)) }));
          } else {
            setAudioError(t.audioNoSpeech);
          }
        } catch (error) {
          if (seq !== audioSeq.current) return;
          if (error instanceof ApiFailure && error.code === "transcription_no_key") {
            setAudioError(t.audioNoKey);
          } else if (error instanceof ApiFailure && error.code === "transcription_no_speech") {
            setAudioError(t.audioNoSpeech);
          } else {
            setAudioError(t.audioTranscribeFailed);
          }
        } finally {
          if (seq === audioSeq.current) setAudioState("idle");
        }
      })();
    };

    try {
      recorder.start();
      setAudioState("recording");
    } catch {
      releaseMedia();
      setAudioState("idle");
      setAudioError(t.audioTranscribeFailed);
    }
  };

  const stopRecording = () => {
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      recorder.stop();
    } else {
      releaseMedia();
      setAudioState("idle");
    }
  };

  const updateNorth = <K extends keyof WizardNorth>(key: K, value: WizardNorth[K]): void => {
    setNorth((current) => ({ ...current, [key]: value }));
    // Mudar o norte invalida sugestões antigas para que a IA sugira alinhado ao novo contexto.
    setSuggestions({});
    setAvoidHistory({});
  };

  const setAnswer = (key: QuestionKey, value: string): void => {
    setAnswers((current) => ({ ...current, [key]: value }));
  };

  const requestSuggestion = useCallback(
    async (questionIndex: number, avoid: readonly string[]) => {
      const key = questionKeyAt(questionIndex);
      const seq = ++suggestSeq.current;
      setLoadingSuggestion(true);
      try {
        const result = await api<AssistResponse>("/agents/assist", {
          method: "POST",
          body: {
            mode: "suggest",
            locale,
            north,
            questionIndex,
            answers: answersRef.current,
            avoid: [...avoid].slice(-5),
          },
        });
        if (seq !== suggestSeq.current) return;
        setSuggestions((current) => ({
          ...current,
          [key]: { text: result.text, source: result.source, fallbackReason: result.fallbackReason },
        }));
        setAvoidHistory((current) => {
          const previous = current[key] ?? [];
          return { ...current, [key]: previous.includes(result.text) ? previous : [...previous, result.text].slice(-5) };
        });
      } catch {
        if (seq !== suggestSeq.current) return;
        const fallback = buildFallbackSuggestion(questionIndex, avoid, t);
        setSuggestions((current) => ({
          ...current,
          [key]: { text: fallback, source: "template", fallbackReason: "provider_failed" },
        }));
        setAvoidHistory((current) => {
          const previous = current[key] ?? [];
          return { ...current, [key]: previous.includes(fallback) ? previous : [...previous, fallback].slice(-5) };
        });
      } finally {
        if (seq === suggestSeq.current) setLoadingSuggestion(false);
      }
    },
    [locale, north, t],
  );

  // Ao entrar numa pergunta sem sugestão em cache para o norte atual, pede à IA automaticamente.
  useEffect(() => {
    if (step < 1 || step > 6) return;
    const questionIndex = step - 1;
    const key = questionKeyAt(questionIndex);
    if (suggestions[key]) return;
    void requestSuggestion(questionIndex, []);
  }, [step, suggestions, requestSuggestion]);

  const requestCompose = async (refinement: WizardRefinement, currentText?: string) => {
    const seq = ++composeSeq.current;
    setActiveRefinement(refinement);
    setComposing(true);
    try {
      const result = await api<AssistResponse>("/agents/assist", {
        method: "POST",
        body: {
          mode: "compose",
          locale,
          north,
          answers,
          refinement,
          ...(currentText ? { currentPrompt: currentText } : {}),
        },
      });
      if (seq !== composeSeq.current) return;
      setComposedPrompt(result.text);
      setComposeFallback(result.fallbackReason);
    } catch {
      if (seq !== composeSeq.current) return;
      setComposedPrompt(buildPromptTemplate(north, answers, t, refinement));
      setComposeFallback("provider_failed");
    } finally {
      if (seq === composeSeq.current) setComposing(false);
    }
  };

  const activeBars = step === 0 ? 1 : Math.min(step + 1, TOTAL_BARS);

  const progressBar = (
    <div className="flex gap-1.5" aria-hidden>
      {Array.from({ length: TOTAL_BARS }, (_, index) => (
        <span
          key={index}
          className={`h-1 flex-1 rounded-full transition-colors duration-200 ${index < activeBars ? "bg-accent" : "bg-line-strong"}`}
        />
      ))}
    </div>
  );

  const northBadges = (
    <div className="flex flex-wrap gap-1.5">
      <span className="rounded-xs border border-line bg-sunken px-2 py-0.5 text-[0.8rem] text-muted">{t.sectors[north.sector]}</span>
      <span className="rounded-xs border border-line bg-sunken px-2 py-0.5 text-[0.8rem] text-muted">{t.purposes[north.purpose]}</span>
      <span className="rounded-xs border border-line bg-sunken px-2 py-0.5 text-[0.8rem] text-muted">{t.directions[north.direction]}</span>
      <span className="rounded-xs border border-line bg-sunken px-2 py-0.5 text-[0.8rem] text-muted">
        {fill(t.northToneBadge, { tone: t.tones[north.tone] })}
      </span>
    </div>
  );

  const fallbackMessage = (reason: FallbackReason | undefined): string | null => {
    if (reason === "no_key") return t.fallbackNoKey;
    if (reason === "provider_failed") return t.fallbackProviderFailed;
    return null;
  };

  if (step === 0) {
    return (
      <Panel title={t.title} description={t.lead}>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setStep(1);
          }}
          className="grid min-w-0 gap-5"
        >
          {progressBar}
          <p role="status" aria-live="polite" className="text-[0.75rem] font-bold tracking-[0.06em] text-accent uppercase">
            {t.stepNorth}
          </p>
          <div className="grid gap-2 rounded-sm border border-line p-3">
            <strong>{t.enrollment.name}</strong>
            <p className="text-[0.84rem] text-muted">{t.enrollment.hint}</p>
            <Button onClick={() => onComplete(t.enrollment.instructions)}>{t.enrollment.action}</Button>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t.sectorLabel}>
              <Select value={north.sector} onChange={(event) => updateNorth("sector", event.target.value as Sector)}>
                {SECTORS.map((sector) => (
                  <option key={sector} value={sector}>
                    {t.sectors[sector]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t.purposeLabel}>
              <Select value={north.purpose} onChange={(event) => updateNorth("purpose", event.target.value as Purpose)}>
                {PURPOSES.map((purpose) => (
                  <option key={purpose} value={purpose}>
                    {t.purposes[purpose]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t.directionLabel}>
              <Select value={north.direction} onChange={(event) => updateNorth("direction", event.target.value as Direction)}>
                {DIRECTIONS.map((direction) => (
                  <option key={direction} value={direction}>
                    {t.directions[direction]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t.toneLabel}>
              <Select value={north.tone} onChange={(event) => updateNorth("tone", event.target.value as Tone)}>
                {TONES.map((tone) => (
                  <option key={tone} value={tone}>
                    {t.tones[tone]}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="primary">
              {t.startQuestions}
            </Button>
            <Button variant="ghost" onClick={onScratch}>
              {t.scratch}
            </Button>
          </div>
        </form>
      </Panel>
    );
  }

  if (step >= 1 && step <= 6) {
    const questionIndex = step - 1;
    const key = QUESTION_KEYS[questionIndex] ?? "company";
    const question = t.questions[key];
    const value = answers[key];
    const entry = suggestions[key];
    const fallbackNote = fallbackMessage(entry?.fallbackReason);
    const textareaId = `${baseId}-q-${key}`;
    const hintId = `${baseId}-hint-${key}`;
    const isLastQuestion = questionIndex === QUESTION_KEYS.length - 1;

    const appendChip = (chip: string): void => {
      const prefix = value.trim() === "" ? "" : "\n";
      setAnswer(key, `${value}${prefix}${chip}: `);
      document.getElementById(textareaId)?.focus();
    };

    const handleNext = () => {
      if (!canAdvanceQuestion(answers, questionIndex)) return;
      if (isLastQuestion) {
        setStep(7);
        void requestCompose("default");
      } else {
        setStep(step + 1);
      }
    };

    return (
      <Panel title={t.title}>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            handleNext();
          }}
          className="grid min-w-0 gap-4"
        >
          {progressBar}
          {northBadges}
          <p role="status" aria-live="polite" className="text-[0.75rem] font-bold tracking-[0.06em] text-accent uppercase">
            {fill(t.stepQuestion, { step: Math.min(questionIndex + 2, TOTAL_BARS), question: questionIndex + 1 })}
          </p>

          <div className="grid gap-1">
            <label htmlFor={textareaId} className="text-[0.95rem] font-bold text-ink">
              {question.title}
            </label>
            <p className="text-[0.9rem] text-muted">{question.hint}</p>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {question.chips.map((chip) => {
              const firstWord = chip.split(" ")[0]?.toLocaleLowerCase() ?? "";
              const active = firstWord.length > 0 && value.toLocaleLowerCase().includes(firstWord);
              return (
                <button
                  key={chip}
                  type="button"
                  onClick={() => appendChip(chip)}
                  className={`cursor-pointer rounded-full border px-2.5 py-1 text-[0.82rem] transition-colors duration-[120ms] ${
                    active
                      ? "border-accent bg-accent-soft text-ink"
                      : "border-line-strong bg-transparent text-muted hover:border-muted hover:text-ink"
                  }`}
                >
                  {`+ ${chip}`}
                </button>
              );
            })}
          </div>

          <div className="grid min-w-0 gap-2.5 rounded-sm border border-accent/45 bg-accent-soft p-3.5 text-[0.9rem]">
            <p className="flex flex-wrap items-center gap-1.5 text-ink">
              <Sparkle size={16} weight="duotone" className="shrink-0 text-accent-strong" aria-hidden />
              <strong className="font-bold text-accent-strong">{t.aiSuggestionTitle}</strong>
              <span className="text-muted">
                {fill(t.aiSuggestionContext, {
                  sector: t.sectors[north.sector].toLocaleLowerCase(),
                  purpose: t.purposes[north.purpose].toLocaleLowerCase(),
                })}
              </span>
            </p>
            {loadingSuggestion ? (
              <p className="flex items-center gap-2 text-muted">
                <CircleNotch size={16} className="animate-spin text-accent-strong" aria-hidden />
                {t.aiLoadingSuggestion}
              </p>
            ) : (
              <p className="whitespace-pre-line break-words text-ink">{entry?.text ?? ""}</p>
            )}
            {fallbackNote ? <p className="text-[0.82rem] text-muted">{fallbackNote}</p> : null}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                className="h-8 px-3 text-[0.84rem]"
                disabled={loadingSuggestion || !entry?.text}
                onClick={() => {
                  if (entry?.text) setAnswer(key, entry.text);
                }}
              >
                {t.useSuggestion}
              </Button>
              <Button
                variant="secondary"
                className="h-8 px-3 text-[0.84rem]"
                busy={loadingSuggestion}
                onClick={() => void requestSuggestion(questionIndex, avoidHistory[key] ?? (entry?.text ? [entry.text] : []))}
              >
                {t.suggestAnother}
              </Button>
            </div>
          </div>

          <div className="grid gap-2.5">
            {(() => {
              const doneSeconds = transcribedSec[key];
              const isRecording = audioState === "recording";
              const isTranscribing = audioState === "transcribing";
              const isDone = !isRecording && !isTranscribing && doneSeconds !== undefined;
              const stripTone = isRecording
                ? "border-dashed border-fail/55 bg-fail-soft/35"
                : isDone
                  ? "border-solid border-accent/45 bg-accent-soft"
                  : "border-dashed border-line-strong bg-sunken/50 hover:border-muted";
              return (
                <button
                  type="button"
                  disabled={isTranscribing}
                  aria-label={isRecording ? t.audioStop : t.audioRecord}
                  onClick={() => (isRecording ? stopRecording() : void startRecording(key))}
                  className={`flex w-full min-w-0 cursor-pointer items-center gap-3 rounded-sm border p-3 text-left transition-colors duration-[120ms] disabled:pointer-events-none disabled:opacity-70 ${stripTone}`}
                >
                  <span
                    className={`grid size-11 shrink-0 place-items-center rounded-full ${
                      isRecording
                        ? "bg-fail text-on-accent ring-4 ring-fail/25"
                        : isDone
                          ? "border border-accent bg-sunken text-accent-strong"
                          : "bg-accent text-on-accent"
                    }`}
                    aria-hidden
                  >
                    {isTranscribing ? (
                      <CircleNotch size={20} className="animate-spin" />
                    ) : isRecording ? (
                      <Stop size={18} weight="fill" />
                    ) : (
                      <Microphone size={20} weight="duotone" />
                    )}
                  </span>
                  <span className="grid min-w-0 flex-1 gap-0.5">
                    {isRecording ? (
                      <>
                        <span className="font-bold text-ink">
                          {fill(t.audioRecordingTime, { time: formatElapsed(recordingSec) })}
                        </span>
                        <span className="text-[0.84rem] text-muted">{t.audioStopHint}</span>
                      </>
                    ) : isTranscribing ? (
                      <span className="font-bold text-ink">{t.audioTranscribing}</span>
                    ) : isDone ? (
                      <>
                        <span className="inline-flex items-center gap-1.5 font-bold text-ink">
                          <Check size={16} weight="bold" className="shrink-0 text-accent-strong" aria-hidden />
                          <span>{fill(t.audioDoneTitle, { time: formatElapsed(doneSeconds) })}</span>
                        </span>
                        <span className="text-[0.84rem] text-muted">{t.audioDoneLead}</span>
                      </>
                    ) : (
                      <>
                        <span className="font-bold text-ink">{t.audioTitle}</span>
                        <span className="text-[0.84rem] text-muted">{t.audioLead}</span>
                      </>
                    )}
                  </span>
                  {isRecording ? (
                    <span className="record-bars shrink-0" aria-hidden>
                      <span />
                      <span />
                      <span />
                      <span />
                      <span />
                      <span />
                      <span />
                    </span>
                  ) : null}
                </button>
              );
            })()}
            {audioError ? (
              <p role="alert" className="text-[0.84rem] text-warn">
                {audioError}
              </p>
            ) : null}
            <TextArea
              id={textareaId}
              aria-describedby={hintId}
              value={value}
              onChange={(event) => setAnswer(key, event.target.value)}
              placeholder={t.answerPlaceholder}
              rows={5}
              maxLength={2000}
              required
            />
            <p id={hintId} className="text-[0.84rem] text-muted">
              {t.concreteTip}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Button onClick={() => setStep(step - 1)}>{t.back}</Button>
            <Button type="submit" variant="primary" disabled={!canAdvanceQuestion(answers, questionIndex)}>
              {isLastQuestion ? t.compose : t.next}
            </Button>
            <Button variant="ghost" onClick={onScratch}>
              {t.scratch}
            </Button>
          </div>
        </form>
      </Panel>
    );
  }

  const composeFallbackNote = fallbackMessage(composeFallback);

  return (
    <Panel title={t.title}>
      <div className="grid min-w-0 gap-4">
        {progressBar}
        {northBadges}
        <p role="status" aria-live="polite" className="text-[0.75rem] font-bold tracking-[0.06em] text-accent uppercase">
          {t.stepReview}
        </p>

        <div className="grid min-w-0 gap-2.5 rounded-sm border border-accent/45 bg-accent-soft p-3.5 text-[0.9rem]">
          <p className="flex flex-wrap items-center gap-1.5 text-ink">
            <Sparkle size={16} weight="duotone" className="shrink-0 text-accent-strong" aria-hidden />
            <strong className="font-bold text-accent-strong">{t.aiComposedTitle}</strong>
            <span>{t.aiComposedLead}</span>
          </p>
          {composeFallbackNote ? <p className="text-[0.82rem] text-muted">{composeFallbackNote}</p> : null}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              className="h-8 px-3 text-[0.84rem]"
              busy={composing && activeRefinement === "shorter"}
              disabled={composing}
              onClick={() => void requestCompose("shorter", composedPrompt)}
            >
              {t.refineShorter}
            </Button>
            <Button
              variant="secondary"
              className="h-8 px-3 text-[0.84rem]"
              busy={composing && activeRefinement === "formal"}
              disabled={composing}
              onClick={() => void requestCompose("formal", composedPrompt)}
            >
              {t.refineFormal}
            </Button>
            <Button
              variant="secondary"
              className="h-8 px-3 text-[0.84rem]"
              busy={composing && activeRefinement === "redo"}
              disabled={composing}
              onClick={() => void requestCompose("redo", composedPrompt)}
            >
              {t.refineRedo}
            </Button>
          </div>
        </div>

        {composing && composedPrompt === "" ? (
          <div className="flex items-center gap-2 rounded-sm border border-line bg-sunken p-4 text-muted">
            <CircleNotch size={18} className="animate-spin text-accent-strong" aria-hidden />
            <span>{t.aiLoadingCompose}</span>
          </div>
        ) : (
          <TextArea
            aria-label={t.composedLabel}
            value={composedPrompt}
            onChange={(event) => setComposedPrompt(event.target.value)}
            rows={18}
            disabled={composing}
            className="bg-sunken leading-relaxed"
          />
        )}

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Button disabled={composing} onClick={() => setStep(6)}>
            {t.back}
          </Button>
          <Button
            variant="primary"
            disabled={composing || composedPrompt.trim() === ""}
            onClick={() => onComplete(composedPrompt)}
          >
            {t.useInstructions}
          </Button>
        </div>
      </div>
    </Panel>
  );
}
