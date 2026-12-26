/**
 * AffectUI-clean live microphone recording & voiceprint cloning controls.
 *
 * Mirrors affectUI `chat-composer-clean`'s dotted scrolling audio trace (`ui-ccc__trace`)
 * and `writing-assistant-clean`'s quiet mic toggle, backed by real Web Audio AnalyserNode
 * levels and `MediaRecorder` -> `/api/v1/voices/transcribe` or `/api/v1/voices/clone`.
 */

import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Button } from "@/components/ui/button-clean"
import { Check, Loader2, Mic, RotateCcw, Square, Upload, X } from "@/components/ui/icons"
import { TextField } from "@/components/ui/text-field-clean"
import { apiFetch } from "@/lib/api"
import { cn } from "@/lib/utils"

const TRACE_BARS = 16
const CLONE_BARS = 24
const silentBars = (n: number) => Array.from({ length: n }, () => 0)

function pickRecorderMimeType(): { mimeType?: string; ext: string } {
  if (typeof MediaRecorder === "undefined") return { ext: "webm" }
  const candidates: Array<{ mime: string; ext: string }> = [
    { mime: "audio/webm;codecs=opus", ext: "webm" },
    { mime: "audio/webm", ext: "webm" },
    { mime: "audio/mp4", ext: "m4a" },
    { mime: "audio/ogg;codecs=opus", ext: "ogg" },
  ]
  for (const item of candidates) {
    if (typeof MediaRecorder.isTypeSupported === "function" && MediaRecorder.isTypeSupported(item.mime)) {
      return { mimeType: item.mime, ext: item.ext }
    }
  }
  return { ext: "webm" }
}

function formatSeconds(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${m}:${r.toString().padStart(2, "0")}`
}

const VOICE_RECORDER_CSS = `
.ui-vr-inline {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.ui-vr-mic {
  width: 30px;
  height: 30px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  background: transparent;
  color: var(--muted-foreground, #71717a);
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease, transform 120ms ease;
}
.ui-vr-mic:hover:not(:disabled) {
  background: var(--accent, rgba(127,127,127,0.12));
  color: var(--foreground, currentColor);
}
.ui-vr-mic:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.ui-vr-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 4px 2px 10px;
  border-radius: 999px;
  border: 1px solid var(--border, rgba(127,127,127,0.22));
  background: var(--muted, rgba(127,127,127,0.08));
}
.ui-vr-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: #ef4444;
  flex-shrink: 0;
  animation: ui-vr-pulse 1.3s ease-in-out infinite;
}
@keyframes ui-vr-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.84); }
}
.ui-vr-time {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--muted-foreground, #71717a);
  min-width: 28px;
}
.ui-vr-trace {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 18px;
  padding: 0 2px;
}
.ui-vr-trace > span {
  width: 2px;
  min-height: 2px;
  border-radius: 999px;
  background: var(--foreground, currentColor);
  opacity: 0.72;
  transition: height 75ms ease-out;
}
.ui-vr-action {
  width: 24px;
  height: 24px;
  border-radius: 999px;
  border: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  background: transparent;
  color: var(--muted-foreground, #71717a);
  transition: background 120ms ease, color 120ms ease;
}
.ui-vr-action:hover:not(:disabled) {
  background: var(--accent, rgba(127,127,127,0.16));
  color: var(--foreground, currentColor);
}
.ui-vr-action--confirm {
  background: var(--foreground, #18181b);
  color: var(--background, #ffffff);
}
.ui-vr-action--confirm:hover:not(:disabled) {
  opacity: 0.9;
  background: var(--foreground, #18181b);
  color: var(--background, #ffffff);
}
@media (prefers-reduced-motion: reduce) {
  .ui-vr-dot { animation: none; }
  .ui-vr-trace > span { transition: none; }
}
`

interface UseMicRecorderResult {
  recording: boolean
  elapsed: number
  bars: number[]
  start: () => Promise<boolean>
  stop: () => Promise<{ blob: Blob; ext: string; duration: number } | null>
  cancel: () => void
}

function useMicRecorder(barCount: number, maxSeconds = 60): UseMicRecorderResult {
  const [recording, setRecording] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [bars, setBars] = useState<number[]>(() => silentBars(barCount))

  const streamRef = useRef<MediaStream | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const audioCtxRef = useRef<AudioContext | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const mimeRef = useRef<{ mimeType?: string; ext: string }>({ ext: "webm" })
  const startedAtRef = useRef(0)
  const meterTimerRef = useRef<number | null>(null)
  const resolveStopRef = useRef<((res: { blob: Blob; ext: string; duration: number } | null) => void) | null>(null)
  const cancelledRef = useRef(false)

  const cleanup = useCallback(() => {
    if (meterTimerRef.current !== null) {
      window.clearInterval(meterTimerRef.current)
      meterTimerRef.current = null
    }
    try {
      audioCtxRef.current?.close()
    } catch {
      /* ignore */
    }
    audioCtxRef.current = null
    streamRef.current?.getTracks().forEach((tr) => tr.stop())
    streamRef.current = null
    recorderRef.current = null
    setRecording(false)
    setBars(silentBars(barCount))
  }, [barCount])

  useEffect(() => cleanup, [cleanup])

  const start = useCallback(async () => {
    if (recording) return true
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      toast.error("Microphone recording is not supported in this browser.")
      return false
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      })
      streamRef.current = stream
      chunksRef.current = []
      cancelledRef.current = false
      const fmt = pickRecorderMimeType()
      mimeRef.current = fmt
      const recorder = fmt.mimeType
        ? new MediaRecorder(stream, { mimeType: fmt.mimeType })
        : new MediaRecorder(stream)
      recorderRef.current = recorder

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data)
      }
      recorder.onstop = () => {
        const dur = (Date.now() - startedAtRef.current) / 1000
        const blob = cancelledRef.current
          ? null
          : new Blob(chunksRef.current, { type: fmt.mimeType || "audio/webm" })
        const resolver = resolveStopRef.current
        resolveStopRef.current = null
        cleanup()
        if (resolver) {
          resolver(blob && blob.size > 0 ? { blob, ext: fmt.ext, duration: dur } : null)
        }
      }

      // Web Audio live level meter
      let analyser: AnalyserNode | null = null
      let freqBuf: Uint8Array<ArrayBuffer> | null = null
      try {
        const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
        if (Ctx) {
          const ctx = new Ctx()
          audioCtxRef.current = ctx
          const src = ctx.createMediaStreamSource(stream)
          analyser = ctx.createAnalyser()
          analyser.fftSize = 256
          src.connect(analyser)
          freqBuf = new Uint8Array(analyser.frequencyBinCount)
        }
      } catch {
        /* meter optional */
      }

      startedAtRef.current = Date.now()
      setElapsed(0)
      setBars(silentBars(barCount))
      recorder.start(200)
      setRecording(true)

      meterTimerRef.current = window.setInterval(() => {
        const sec = (Date.now() - startedAtRef.current) / 1000
        setElapsed(sec)
        let level = 0.14
        if (analyser && freqBuf) {
          analyser.getByteTimeDomainData(freqBuf)
          let sum = 0
          for (let i = 0; i < freqBuf.length; i++) {
            const v = (freqBuf[i] - 128) / 128
            sum += v * v
          }
          const rms = Math.sqrt(sum / freqBuf.length)
          level = Math.min(1, Math.max(0.05, rms * 4.2))
        }
        setBars((prev) => [...prev.slice(1), level])
        if (sec >= maxSeconds && recorderRef.current?.state === "recording") {
          recorderRef.current.stop()
        }
      }, 90)
      return true
    } catch (err) {
      cleanup()
      const msg = err instanceof Error && err.name === "NotAllowedError"
        ? "Microphone permission was denied."
        : "Could not access the microphone."
      toast.error(msg)
      return false
    }
  }, [barCount, cleanup, maxSeconds, recording])

  const stop = useCallback(() => {
    return new Promise<{ blob: Blob; ext: string; duration: number } | null>((resolve) => {
      const rec = recorderRef.current
      if (!rec || rec.state === "inactive") {
        cleanup()
        resolve(null)
        return
      }
      cancelledRef.current = false
      resolveStopRef.current = resolve
      rec.stop()
    })
  }, [cleanup])

  const cancel = useCallback(() => {
    cancelledRef.current = true
    const rec = recorderRef.current
    if (rec && rec.state !== "inactive") {
      rec.stop()
    } else {
      cleanup()
    }
  }, [cleanup])

  return { recording, elapsed, bars, start, stop, cancel }
}

/**
 * Compact inline microphone button + AffectUI Clean dotted audio trace
 * for Chat Composer dictation (`POST /api/v1/voices/transcribe`, 0 credits).
 */
export function VoiceDictationControl({
  onTranscript,
  onActiveChange,
  disabled,
  className,
}: {
  onTranscript: (text: string) => void
  onActiveChange?: (active: boolean) => void
  disabled?: boolean
  className?: string
}) {
  const { t } = useTranslation()
  const mic = useMicRecorder(TRACE_BARS, 90)
  const [transcribing, setTranscribing] = useState(false)
  const active = mic.recording || transcribing

  useEffect(() => {
    onActiveChange?.(active)
  }, [active, onActiveChange])

  useEffect(() => () => onActiveChange?.(false), [onActiveChange])

  useEffect(() => {
    if (!mic.recording) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault()
        mic.cancel()
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [mic])

  const handleConfirm = async () => {
    const captured = await mic.stop()
    if (!captured) return
    setTranscribing(true)
    try {
      const fd = new FormData()
      fd.append("file", captured.blob, `dictation.${captured.ext}`)
      const res = await apiFetch("/api/v1/voices/transcribe", {
        method: "POST",
        body: fd,
        toast: false,
      })
      if (!res.ok) {
        toast.error(t("voiceRecorder.transcribeFailed"))
        return
      }
      const data = (await res.json()) as { text?: string }
      const text = (data.text ?? "").trim()
      if (!text) {
        toast.info(t("voiceRecorder.noSpeech"))
        return
      }
      onTranscript(text)
    } catch {
      toast.error(t("voiceRecorder.transcribeFailed"))
    } finally {
      setTranscribing(false)
    }
  }

  return (
    <span className={cn("ui-vr-inline", className)} onClick={(e) => e.stopPropagation()}>
      <style href="ui-voice-recorder-clean" precedence="default">
        {VOICE_RECORDER_CSS}
      </style>
      {transcribing ? (
        <span className="ui-vr-pill" aria-live="polite">
          <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
          <span className="pr-1.5 text-[11px] text-muted-foreground">
            {t("voiceRecorder.transcribing")}
          </span>
        </span>
      ) : mic.recording ? (
        <span className="ui-vr-pill" role="region" aria-label={t("voiceRecorder.recording")}>
          <span className="ui-vr-dot" aria-hidden="true" />
          <span className="ui-vr-time">{formatSeconds(mic.elapsed)}</span>
          <span className="ui-vr-trace" aria-hidden="true">
            {mic.bars.map((lvl, idx) => (
              <span key={idx} style={{ height: `${Math.max(2, Math.round(lvl * 16))}px` }} />
            ))}
          </span>
          <button
            type="button"
            className="ui-vr-action"
            aria-label={t("voiceRecorder.discard")}
            title={t("voiceRecorder.discard")}
            onClick={() => mic.cancel()}
          >
            <X className="size-3.5" />
          </button>
          <button
            type="button"
            className="ui-vr-action ui-vr-action--confirm"
            aria-label={t("voiceRecorder.useRecording")}
            title={t("voiceRecorder.useRecording")}
            onClick={() => void handleConfirm()}
          >
            <Check className="size-3.5" />
          </button>
        </span>
      ) : (
        <button
          type="button"
          className="ui-vr-mic"
          disabled={disabled}
          aria-label={t("voiceRecorder.dictate")}
          aria-pressed={false}
          title={t("voiceRecorder.dictate")}
          onClick={() => void mic.start()}
        >
          <Mic className="size-4" />
        </button>
      )}
    </span>
  )
}

export interface ClonedVoiceResult {
  id: string
  name: string
  preview_url?: string | null
  source_kind: string
  provider: string
  languages: string[]
}

/**
 * Compact 5–15s live voiceprint recorder & audio uploader (`POST /api/v1/voices/clone`).
 * Used inside `VoiceLibraryPanel` and `QuestionDock` (`input_kind="voice"`).
 */
export function VoiceCloneRecorderCard({
  onSaved,
  onCancel,
  compact = false,
  className,
}: {
  onSaved: (voice: ClonedVoiceResult) => void
  onCancel?: () => void
  compact?: boolean
  className?: string
}) {
  const { t } = useTranslation()
  const mic = useMicRecorder(CLONE_BARS, 25)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const [sample, setSample] = useState<{ blob: Blob; ext: string; url: string; duration: number } | null>(null)
  const [name, setName] = useState("")
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    return () => {
      if (sample?.url) URL.revokeObjectURL(sample.url)
    }
  }, [sample])

  const replaceSample = (next: { blob: Blob; ext: string; duration: number } | null) => {
    setSample((prev) => {
      if (prev?.url) URL.revokeObjectURL(prev.url)
      return next ? { ...next, url: URL.createObjectURL(next.blob) } : null
    })
  }

  const handleStop = async () => {
    const res = await mic.stop()
    if (!res) return
    if (res.duration < 2.5) {
      toast.error(t("voiceRecorder.tooShort"))
      return
    }
    replaceSample(res)
  }

  const handleFilePick = (file: File | undefined) => {
    if (!file) return
    const ext = file.name.split(".").pop()?.toLowerCase() || "mp3"
    replaceSample({ blob: file, ext, duration: 10 })
    if (!name.trim()) {
      setName(file.name.replace(/\.[^.]+$/, "").slice(0, 60))
    }
  }

  const handleSave = async () => {
    if (!sample || saving) return
    const finalName = name.trim() || t("voiceRecorder.defaultVoiceName")
    setSaving(true)
    try {
      const fd = new FormData()
      fd.append("file", sample.blob, `sample.${sample.ext}`)
      fd.append("name", finalName)
      const res = await apiFetch("/api/v1/voices/clone", {
        method: "POST",
        body: fd,
        toast: false,
      })
      if (!res.ok) {
        let detail = t("voiceRecorder.saveFailed")
        try {
          const err = (await res.json()) as { detail?: string }
          if (err?.detail) detail = err.detail
        } catch {
          /* ignore */
        }
        toast.error(detail)
        return
      }
      const created = (await res.json()) as ClonedVoiceResult
      toast.success(t("voiceRecorder.savedToast", { name: created.name }))
      replaceSample(null)
      setName("")
      onSaved(created)
    } catch {
      toast.error(t("voiceRecorder.saveFailed"))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className={cn(
        "rounded-xl border border-subtle bg-card/90 text-foreground",
        compact ? "p-3 space-y-2.5" : "p-4 space-y-3",
        className,
      )}
    >
      <style href="ui-voice-recorder-clean" precedence="default">
        {VOICE_RECORDER_CSS}
      </style>

      <div className="flex items-start justify-between gap-2">
        <div className="space-y-0.5">
          <div className="text-xs font-medium text-foreground">{t("voiceRecorder.cloneTitle")}</div>
          <p className="text-[11px] leading-4 text-muted-foreground">
            {t("voiceRecorder.clonePrompt")}
          </p>
        </div>
        {onCancel && (
          <button
            type="button"
            className="ui-vr-action shrink-0"
            aria-label={t("common.close")}
            onClick={() => {
              mic.cancel()
              onCancel()
            }}
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>

      {!sample ? (
        <div className="flex flex-wrap items-center gap-2">
          {mic.recording ? (
            <>
              <span className="ui-vr-pill flex-1 justify-between px-3 py-1">
                <span className="inline-flex items-center gap-2">
                  <span className="ui-vr-dot" aria-hidden="true" />
                  <span className="ui-vr-time">{formatSeconds(mic.elapsed)}</span>
                </span>
                <span className="ui-vr-trace" aria-hidden="true">
                  {mic.bars.map((lvl, idx) => (
                    <span key={idx} style={{ height: `${Math.max(2, Math.round(lvl * 16))}px` }} />
                  ))}
                </span>
              </span>
              <Button
                size="sm"
                variant="secondary"
                icon={<Square className="size-3" />}
                onClick={() => void handleStop()}
              >
                {t("voiceRecorder.stop")}
              </Button>
            </>
          ) : (
            <>
              <Button
                size="sm"
                variant="primary"
                icon={<Mic className="size-3.5" />}
                onClick={() => void mic.start()}
              >
                {t("voiceRecorder.startRecord")}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                icon={<Upload className="size-3.5" />}
                onClick={() => fileInputRef.current?.click()}
              >
                {t("voiceRecorder.uploadSample")}
              </Button>
              <input
                ref={fileInputRef}
                type="file"
                accept="audio/*"
                className="hidden"
                onChange={(e) => {
                  handleFilePick(e.target.files?.[0])
                  e.target.value = ""
                }}
              />
            </>
          )}
        </div>
      ) : (
        <div className="space-y-2.5">
          <audio controls src={sample.url} className="h-8 w-full" />
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-0 flex-1">
              <TextField
                size="sm"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("voiceRecorder.namePlaceholder")}
                aria-label={t("voiceRecorder.namePlaceholder")}
              />
            </div>
            <Button
              size="sm"
              variant="ghost"
              icon={<RotateCcw className="size-3.5" />}
              disabled={saving}
              onClick={() => replaceSample(null)}
            >
              {t("voiceRecorder.rerecord")}
            </Button>
            <Button
              size="sm"
              variant="primary"
              loading={saving}
              disabled={saving}
              icon={<Check className="size-3.5" />}
              onClick={() => void handleSave()}
            >
              {t("voiceRecorder.saveVoice")}
            </Button>
          </div>
        </div>
      )}

      <p className="text-[11px] text-muted-foreground/80">
        {t("voiceRecorder.privacyNote")}
      </p>
    </div>
  )
}
