"use client"

import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import { IconButton } from "@/components/ui/icon-button-clean"
import { Crosshair, Pause, Play, Scan } from "@/components/ui/icons"
import {
  createFourBusWebAudio, packageAudioSourceLoader, validateAudioBuses, validateAudioEvents,
  type FourBusLevels, type FourBusWebAudio,
} from "@/lib/fourBusWebAudio"
import { makeRuntimeObjectMention, type ChatMention } from "@/lib/mentions"
import {
  createRookieRuntimeBridge, isRuntimeIdentity, resolveRuntimeEntryUrl,
  type RuntimeBox, type RuntimeHit, type RuntimePoint,
} from "@/lib/rookieRuntimeBridge"
import type { HtmlRuntimePreview } from "@/lib/workbench"
import { RuntimeSelectionSurface } from "./LiveRuntimeIframePlayer.selection"

type Props = {
  preview: HtmlRuntimePreview
  versionId: string
  compositionId: string
  contentDigest?: string
  startSeconds?: number
  seekSeconds?: number
  seekNonce?: number
  onTimeChange?: (seconds: number) => void
  onPlayingChange?: (playing: boolean) => void
  onAudioLevels?: (levels: FourBusLevels | null) => void
  onCite: (mention: ChatMention) => boolean
  errorFallback?: ReactNode
}

function formatBoxPixels(box: RuntimeBox, width: number, height: number): string {
  const px = Math.round(box.x * width)
  const py = Math.round(box.y * height)
  const pw = Math.max(1, Math.round(box.width * width))
  const ph = Math.max(1, Math.round(box.height * height))
  return `${pw}×${ph} (${px},${py})`
}

const loadError = "workbench.player.loadError"
const audioError = "workbench.player.live.audioError"

export function LiveRuntimeIframePlayer(props: Props) {
  const { t } = useTranslation()
  const { preview, versionId, compositionId, contentDigest } = props
  const manifest = preview?.manifest
  const identity = manifest?.provenance
  const output = manifest?.output
  if (manifest?.contract_version !== 1 || manifest.mode !== "preview_live" ||
    !isRuntimeIdentity(identity) || identity.version_id !== versionId || identity.composition_id !== compositionId ||
    !/^[a-f0-9]{64}$/.test(identity.runtime_digest) ||
    (contentDigest !== undefined && identity.content_digest !== contentDigest) ||
    ![output?.width, output?.height, output?.timebase, output?.fps?.num, output?.fps?.den, manifest.duration_frames]
      .every(n => Number.isSafeInteger(n) && n > 0)) {
    return props.errorFallback ?? <p role="alert">{t(loadError)}</p>
  }
  const key = JSON.stringify([versionId, identity.content_digest, identity.runtime_digest, preview.entry_url, props.startSeconds])
  return <PlayerMount key={key} {...props} />
}

interface Controls {
  play(): void
  pause(): void
  seek(frame: number): void
  select(pointOrBox: RuntimePoint | RuntimeBox): void
}

function PlayerMount({ preview, startSeconds, seekSeconds, seekNonce, onTimeChange, onPlayingChange, onAudioLevels, onCite, errorFallback }: Props) {
  const { t } = useTranslation()
  // A workbench refresh can return a fresh JSON object for the same immutable mount.
  const [bound] = useState(preview)
  const manifest = bound.manifest
  const { width, height, fps } = manifest.output
  const fpsRatio = fps.num / fps.den
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const controls = useRef<Controls | null>(null)
  const [frame, setFrame] = useState(0)
  const [ready, setReady] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [failed, setFailed] = useState(false)
  const [audioFailed, setAudioFailed] = useState(false)
  const [mode, setMode] = useState<"point" | "box">("point")
  const [hits, setHits] = useState<RuntimeHit[] | null>(null)

  const reportAudioCleanupError = useEffectEvent(() => toast.error(t(audioError)))
  const reportTimeChange = useEffectEvent((seconds: number) => onTimeChange?.(seconds))
  const reportPlayingChange = useEffectEvent((isPlaying: boolean) => onPlayingChange?.(isPlaying))
  const reportAudioLevels = useEffectEvent((levels: FourBusLevels | null) => onAudioLevels?.(levels))
  const citeBox = useEffectEvent((box: RuntimeBox, objects: RuntimeHit[], at: number) => {
    const { version_id, content_digest } = manifest.provenance
    const targets = objects.map(hit => ({ ...hit, bbox: box, version_id, content_digest, frame: at }))
    const base = t("workbench.player.live.region", { time: Number((at / fpsRatio).toFixed(2)) })
    const label = `${base} · ${formatBoxPixels(box, width, height)}`
    if (onCite(makeRuntimeObjectMention(targets[0], label, targets.slice(1)))) {
      toast.success(t("workbench.inspector.regionCited"))
    } else {
      toast.error(t("workbench.player.live.citeError"))
    }
  })
  const citePoint = useEffectEvent((hit: RuntimeHit, at: number) => {
    const { version_id, content_digest } = manifest.provenance
    const base = t(
      hit.object_kind === "program" ? "workbench.player.live.selectedGraphics" : "workbench.player.live.selectedObject",
      { time: Number((at / fpsRatio).toFixed(2)), number: 1 },
    )
    const label = `${base} · ${formatBoxPixels(hit.bbox, width, height)}`
    if (onCite(makeRuntimeObjectMention({ version_id, content_digest, frame: at, ...hit }, label))) {
      toast.success(t("workbench.inspector.regionCited"))
    } else {
      toast.error(t("workbench.player.live.citeError"))
    }
  })

  useEffect(() => {
    reportTimeChange(frame / fpsRatio)
  }, [frame, fpsRatio])

  useEffect(() => {
    reportPlayingChange(playing)
  }, [playing])

  useEffect(() => {
    if (!ready || seekSeconds === undefined || seekNonce === undefined) return
    const target = Math.max(0, Math.min(manifest.duration_frames - 1, Math.round(seekSeconds * fpsRatio)))
    controls.current?.seek(target)
  }, [ready, seekSeconds, seekNonce, manifest.duration_frames, fpsRatio])

  useEffect(() => {
    const iframe = iframeRef.current!
    const url = resolveRuntimeEntryUrl(bound.entry_url, window.location.href)
    if (!url) { setFailed(true); return }
    const events = bound.audio_events === undefined ? [] : bound.audio_events
    let loadSource: ReturnType<typeof packageAudioSourceLoader>
    try {
      loadSource = packageAudioSourceLoader(url, manifest.assets, manifest.entry)
    } catch {
      setFailed(true)
      return
    }
    let hasAudio = false
    try {
      validateAudioBuses(manifest.audio_buses)
      validateAudioEvents(events)
      hasAudio = events.length > 0
    } catch {
      setAudioFailed(true)
    }
    const bridge = createRookieRuntimeBridge(iframe, manifest.provenance, manifest.duration_frames)
    let active = true
    let revision = 0
    let pending = bridge.ready
    let raf = 0
    let current = 0
    let showingPoster = startSeconds === undefined
    let audio: FourBusWebAudio | undefined
    const fpsRatio = fps.num / fps.den
    const lastFrame = manifest.duration_frames - 1

    function release() {
      active = false
      controls.current = null
      window.cancelAnimationFrame(raf)
      reportAudioLevels(null)
      bridge.dispose()
      void audio?.dispose().catch(reportAudioCleanupError)
    }

    function fail() {
      if (!active) return
      release()
      setReady(false)
      setPlaying(false)
      setHits(null)
      setFailed(true)
    }

    // There is at most one uncommitted seek. A newer gesture supersedes queued work.
    function submit(work: () => Promise<void>) {
      pending = pending.then(async () => { if (active) await work() }).catch(fail)
    }

    async function commit(target: number) {
      if (target === current) return
      await bridge.seek(target)
      if (active) { current = target; setFrame(current) }
    }

    function stopClock() {
      window.cancelAnimationFrame(raf)
      audio?.pause()
      reportAudioLevels(null)
      setPlaying(false)
      return ++revision
    }

    function audioFailure() {
      if (!active) return
      stopClock()
      setAudioFailed(true)
      void audio?.dispose().catch(reportAudioCleanupError)
      audio = undefined
    }

    function play() {
      const turn = ++revision
      setHits(null)
      setPlaying(true)
      // The user gesture belongs to the host. It owns the audio and drives the iframe with seeks.
      let prepared: Promise<void> = Promise.resolve()
      try {
        if (hasAudio) {
          audio ??= createFourBusWebAudio(manifest.audio_buses, events, loadSource, fpsRatio)
          prepared = audio.prepare()
        }
      } catch { audioFailure(); return }
      void prepared.then(() => submit(async () => {
        if (turn !== revision) return
        if (showingPoster || current === lastFrame) await commit(0)
        showingPoster = false
        if (!active || turn !== revision) return
        try { audio?.play(current / fpsRatio) } catch { audioFailure(); return }
        const base = current
        const started = performance.now()
        const tick = (now: number) => submit(async () => {
          if (turn !== revision) return
          const target = base + Math.floor(Math.max(0, now - started) * fpsRatio / 1000)
          await commit(Math.min(lastFrame, target))
          if (!active || turn !== revision) return
          if (audio?.sampleLevels) reportAudioLevels(audio.sampleLevels())
          if (target > lastFrame) stopClock()
          else raf = window.requestAnimationFrame(tick)
        })
        raf = window.requestAnimationFrame(tick)
      }), audioFailure)
    }

    controls.current = {
      play,
      pause: stopClock,
      seek(target) {
        showingPoster = false
        const turn = stopClock()
        setHits(null)
        submit(async () => {
          if (turn !== revision) return
          await commit(target)
          if (active && turn === revision) audio?.seek(current / fpsRatio)
        })
      },
      select(area) {
        const turn = stopClock()
        setHits(null)
        submit(async () => {
          if (turn !== revision) return
          if ("width" in area) {
            const objects = await bridge.hitTestBox(area)
            if (!active || turn !== revision) return
            if (objects.length) citeBox(area, objects, current)
            else setHits([])
          } else {
            const hit = await bridge.hitTest(area)
            if (!active || turn !== revision) return
            if (hit) {
              setHits([hit])
              citePoint(hit, current)
            } else {
              setHits([])
            }
          }
        })
      },
    }
    submit(async () => {
      const initialFrame = Math.max(0, Math.min(lastFrame, startSeconds === undefined ? bound.opening_frame : Math.round(startSeconds * fpsRatio)))
      if (initialFrame) await commit(initialFrame)
      if (active) setReady(true)
    })
    iframe.src = url
    return release
  }, [bound, manifest, fps, startSeconds])

  if (failed) return errorFallback ?? <p role="alert" className="p-4 text-sm text-muted-foreground">{t(loadError)}</p>
  const labeledHits = (hits ?? []).map((hit, index) => {
    const base = t(
      hit.object_kind === "program" ? "workbench.player.live.selectedGraphics" : "workbench.player.live.selectedObject",
      { time: Number((frame / fpsRatio).toFixed(2)), number: index + 1 },
    )
    return { hit, label: `${base} · ${formatBoxPixels(hit.bbox, width, height)}` }
  })
  return (
    <div className="flex flex-col gap-2">
      <RuntimeSelectionSurface size={{ width, height }} mode={mode} ready={ready} hits={labeledHits}
        hintActive={!playing}
        onPause={() => controls.current?.pause()} onPoint={p => controls.current?.select(p)}
        onBox={b => controls.current?.select(b)}>
        <iframe ref={iframeRef} title={t("workbench.player.live.title")} sandbox="allow-scripts"
          referrerPolicy="origin" tabIndex={-1} className="absolute inset-0 h-full w-full border-0" />
      </RuntimeSelectionSurface>
      <div className="flex items-center gap-2">
        <IconButton label={t(playing ? "workbench.player.live.pause" : "workbench.player.live.play")}
          icon={playing ? <Pause /> : <Play />} disabled={!ready || audioFailed}
          onClick={() => playing ? controls.current?.pause() : controls.current?.play()} />
        <input aria-label={t("workbench.player.live.seek")} type="range" min={0}
          max={manifest.duration_frames - 1} value={frame} disabled={!ready}
          onChange={event => controls.current?.seek(event.currentTarget.valueAsNumber)}
          className="min-w-0 flex-1 accent-foreground" />
        <IconButton label={t("workbench.player.live.point")} icon={<Crosshair />} pressed={mode === "point"}
          disabled={!ready} onClick={() => { controls.current?.pause(); setMode("point"); setHits(null) }} />
        <IconButton label={t("workbench.player.live.box")} icon={<Scan />} pressed={mode === "box"}
          disabled={!ready} onClick={() => { controls.current?.pause(); setMode("box"); setHits(null) }} />
      </div>
      {audioFailed && <p role="alert" className="text-xs text-muted-foreground">{t(audioError)}</p>}
      {hits?.length === 0 && <p role="status" className="text-xs text-muted-foreground">{t("workbench.player.live.noHit")}</p>}
    </div>
  )
}
