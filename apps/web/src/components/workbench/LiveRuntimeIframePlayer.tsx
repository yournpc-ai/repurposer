"use client"

import { useEffect, useEffectEvent, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import {
  createFourBusWebAudio, packageAudioSourceLoader, validateAudioBuses, validateAudioEvents,
  type FourBusLevels, type FourBusWebAudio,
} from "@/lib/fourBusWebAudio"
import {
  formatRegionPixelTag,
  makeMediaPointSelection,
  makeMediaRegionSelection,
} from "@/lib/mediaRegionSelection"
import type { ChatMention } from "@/lib/mentions"
import {
  createRookieRuntimeBridge, isRuntimeIdentity, resolveRuntimeEntryUrl,
  type RuntimeBox, type RuntimePoint,
} from "@/lib/rookieRuntimeBridge"
import type { HtmlRuntimePreview } from "@/lib/workbench"
import { cn } from "@/lib/utils"
import type { DirectorPin } from "@/lib/directorPins"
import { SpatialDirectorPinsOverlay } from "./DirectorPinOverlay"
import { RuntimeSelectionSurface, type RuntimeCanvasAnnotation } from "./LiveRuntimeIframePlayer.selection"
import { formatCitationTimestamp, MediaTransportBar, type TransportScrubPeek } from "./MediaTransportBar"
import { RegionNotePopover, type NormalizedAnchorBox } from "./RegionNotePopover"

type Props = {
  preview: HtmlRuntimePreview
  versionId: string
  compositionId: string
  contentDigest?: string
  startSeconds?: number
  seekSeconds?: number
  seekNonce?: number
  autoPlay?: boolean
  /** External trigger (e.g. "Try it" in the first-visit tour) to activate annotate mode. */
  annotateTriggerNonce?: number
  annotateTourId?: string
  timelineTourId?: string
  onReadyChange?: (ready: boolean) => void
  onTimeChange?: (seconds: number) => void
  onPlayingChange?: (playing: boolean) => void
  onAudioLevels?: (levels: FourBusLevels | null) => void
  onCite: (mention: ChatMention, note?: string) => boolean
  onSendDirect?: (mention: ChatMention, note: string) => boolean
  onCiteTime?: (seconds: number) => void
  onCiteRange?: (startSeconds: number, endSeconds: number) => void
  timelineExpanded?: boolean
  onToggleTimeline?: () => void
  /** When true (desktop expanded Studio Console), transport controls live in the full-width Studio spine. */
  hideTransport?: boolean
  onMutedChange?: (muted: boolean) => void
  onAnnotatingChange?: (annotating: boolean) => void
  scrubPeek?: TransportScrubPeek
  directorPins?: DirectorPin[]
  focusedPinKey?: string | null
  onFocusPin?: (pin: DirectorPin) => void
  transportRef?: MutableRefObject<{
    seek: (seconds: number) => void
    play: () => void
    pause: () => void
    togglePlay?: () => void
    toggleMute?: () => void
    toggleAnnotate?: () => void
  } | null>
  errorFallback?: ReactNode
}

const ANNOTATION_CLEAR_MS = 1200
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
  play(startFrame?: number): void
  pause(): void
  seek(frame: number): void
  setMuted(muted: boolean): void
  select(pointOrBox: RuntimePoint | RuntimeBox): void
}

interface PendingRuntimeSelection {
  annotation: RuntimeCanvasAnnotation
  mention: ChatMention
  anchor: NormalizedAnchorBox
  metaLabel: string
}

function PlayerMount({
  preview,
  versionId,
  startSeconds,
  seekSeconds,
  seekNonce,
  autoPlay,
  annotateTriggerNonce,
  annotateTourId,
  timelineTourId,
  onReadyChange,
  onTimeChange,
  onPlayingChange,
  onAudioLevels,
  onCite,
  onSendDirect,
  onCiteTime,
  onCiteRange,
  timelineExpanded,
  onToggleTimeline,
  hideTransport = false,
  onMutedChange,
  onAnnotatingChange,
  scrubPeek,
  directorPins = [],
  focusedPinKey = null,
  onFocusPin,
  transportRef,
  errorFallback,
}: Props) {
  const { t } = useTranslation()
  // A workbench refresh can return a fresh JSON object for the same immutable mount.
  const [bound] = useState(preview)
  const manifest = bound.manifest
  const { width, height, fps } = manifest.output
  const fpsRatio = fps.num / fps.den
  const durationSeconds = manifest.duration_frames / fpsRatio
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const frameContainerRef = useRef<HTMLDivElement>(null)
  const controls = useRef<Controls | null>(null)
  const [frame, setFrame] = useState(0)
  const [ready, setReady] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [muted, setMuted] = useState(false)
  const mutedRef = useRef(false)
  const [failed, setFailed] = useState(false)
  const [audioFailed, setAudioFailed] = useState(false)
  const [annotating, setAnnotating] = useState(false)
  const [annotation, setAnnotation] = useState<RuntimeCanvasAnnotation | null>(null)
  const [pendingSelection, setPendingSelection] = useState<PendingRuntimeSelection | null>(null)

  const cutMarkers = useMemo(() => {
    const total = manifest.duration_frames
    if (!total || !Array.isArray(manifest.scenes) || manifest.scenes.length <= 1) return []
    return manifest.scenes
      .slice(1)
      .map(s => s.start_frame / total)
      .filter(r => r > 0 && r < 1)
  }, [manifest.duration_frames, manifest.scenes])

  const reportAudioCleanupError = useEffectEvent(() => toast.error(t(audioError)))
  const reportReadyChange = useEffectEvent((isReady: boolean) => onReadyChange?.(isReady))
  const reportTimeChange = useEffectEvent((seconds: number) => onTimeChange?.(seconds))
  const reportPlayingChange = useEffectEvent((isPlaying: boolean) => onPlayingChange?.(isPlaying))
  const reportMutedChange = useEffectEvent((isMuted: boolean) => onMutedChange?.(isMuted))
  const reportAnnotatingChange = useEffectEvent((isAnnotating: boolean) => onAnnotatingChange?.(isAnnotating))
  const reportAudioLevels = useEffectEvent((levels: FourBusLevels | null) => onAudioLevels?.(levels))

  const openBoxPopover = useEffectEvent((box: RuntimeBox, at: number) => {
    const timeSeconds = at / fpsRatio
    const time = Number(timeSeconds.toFixed(2))
    const region = makeMediaRegionSelection({
      viewportRect: {
        x: box.x * width,
        y: box.y * height,
        width: box.width * width,
        height: box.height * height,
      },
      viewportSize: { width, height },
      sourceSize: { width, height },
      mediaTimeSeconds: timeSeconds,
    })
    const base = t("workbench.player.live.region", { time })
    const pixelTag = formatRegionPixelTag(region)
    const label = `${base} · ${pixelTag}`
    setPendingSelection({
      annotation: { kind: "box", box, label },
      mention: { type: "output", id: versionId, label, region },
      anchor: box,
      metaLabel: `${formatCitationTimestamp(timeSeconds)} · ${Math.round(region.sourceRect.width)}×${Math.round(region.sourceRect.height)}`,
    })
    setAnnotating(true)
  })

  const openPointPopover = useEffectEvent((point: RuntimePoint, at: number) => {
    const timeSeconds = at / fpsRatio
    const time = Number(timeSeconds.toFixed(2))
    const region = makeMediaPointSelection({
      point: { x: point.x * width, y: point.y * height },
      viewportSize: { width, height },
      sourceSize: { width, height },
      mediaTimeSeconds: timeSeconds,
    })
    const base = t("workbench.player.live.selectedObject", { time, number: 1 })
    const pixelTag = formatRegionPixelTag(region)
    const label = `${base} · ${pixelTag}`
    setPendingSelection({
      annotation: { kind: "point", point, label },
      mention: { type: "output", id: versionId, label, region },
      anchor: { x: Math.max(0, point.x - 0.02), y: Math.max(0, point.y - 0.02), width: 0.04, height: 0.04 },
      metaLabel: formatCitationTimestamp(timeSeconds),
    })
    setAnnotating(true)
  })

  useEffect(() => {
    reportReadyChange(ready)
  }, [ready])

  useEffect(() => {
    if (!annotateTriggerNonce || !ready) return
    controls.current?.pause()
    setAnnotating(true)
    setPendingSelection(null)
    setAnnotation(null)
  }, [annotateTriggerNonce, ready])

  useEffect(() => {
    if (!annotation) return
    const timer = window.setTimeout(() => setAnnotation(null), ANNOTATION_CLEAR_MS)
    return () => window.clearTimeout(timer)
  }, [annotation])

  useEffect(() => {
    if (!annotating && !pendingSelection) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (document.querySelector(".ui-vr-pill")) return
        setPendingSelection(null)
        setAnnotating(false)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [annotating, pendingSelection])

  useEffect(() => {
    reportTimeChange(frame / fpsRatio)
  }, [frame, fpsRatio])

  useEffect(() => {
    reportPlayingChange(playing)
  }, [playing])

  useEffect(() => {
    reportMutedChange(muted)
  }, [muted])

  useEffect(() => {
    reportAnnotatingChange(annotating)
  }, [annotating])

  const lastSeekNonceRef = useRef<number | null>(null)
  const lastAutoPlayNonceRef = useRef<number | null>(null)

  useEffect(() => {
    if (!ready) return
    const hasSeek =
      seekSeconds !== undefined &&
      seekNonce !== undefined &&
      lastSeekNonceRef.current !== seekNonce
    const target =
      seekSeconds !== undefined
        ? Math.max(0, Math.min(manifest.duration_frames - 1, Math.round(seekSeconds * fpsRatio)))
        : undefined
    const token = seekNonce ?? 0
    const shouldAutoPlay = Boolean(autoPlay && !audioFailed && lastAutoPlayNonceRef.current !== token)

    if (hasSeek) lastSeekNonceRef.current = seekNonce!
    if (shouldAutoPlay) {
      lastAutoPlayNonceRef.current = token
      controls.current?.play(hasSeek ? target : undefined)
      return
    }
    if (hasSeek && target !== undefined) {
      controls.current?.seek(target)
    }
  }, [ready, seekSeconds, seekNonce, autoPlay, audioFailed, manifest.duration_frames, fpsRatio])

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
      setAnnotation(null)
      setPendingSelection(null)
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

    function play(startFrame?: number) {
      const turn = ++revision
      setAnnotating(false)
      setPendingSelection(null)
      setAnnotation(null)
      setPlaying(true)
      // The user gesture belongs to the host. It owns the audio and drives the iframe with seeks.
      let prepared: Promise<void> = Promise.resolve()
      try {
        if (hasAudio) {
          audio ??= createFourBusWebAudio(manifest.audio_buses, events, loadSource, fpsRatio)
          audio.setMuted?.(mutedRef.current)
          prepared = audio.prepare()
        }
      } catch { audioFailure(); return }
      void prepared.then(() => submit(async () => {
        if (turn !== revision) return
        if (startFrame !== undefined) {
          showingPoster = false
          await commit(startFrame)
          if (!active || turn !== revision) return
          audio?.seek(current / fpsRatio)
        } else {
          if (showingPoster || current === lastFrame) await commit(0)
          showingPoster = false
        }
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
        setAnnotation(null)
        setPendingSelection(null)
        submit(async () => {
          if (turn !== revision) return
          await commit(target)
          if (active && turn === revision) audio?.seek(current / fpsRatio)
        })
      },
      setMuted(next) {
        mutedRef.current = next
        audio?.setMuted?.(next)
      },
      select(area) {
        const turn = stopClock()
        setAnnotation(null)
        submit(async () => {
          if (turn !== revision) return
          if ("width" in area) openBoxPopover(area, current)
          else openPointPopover(area, current)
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

  useEffect(() => {
    if (!transportRef) return
    transportRef.current = {
      seek: (seconds: number) => {
        const target = Math.max(0, Math.min(manifest.duration_frames - 1, Math.round(seconds * fpsRatio)))
        controls.current?.seek(target)
      },
      play: () => {
        if (!audioFailed) controls.current?.play()
      },
      pause: () => controls.current?.pause(),
      togglePlay: () => {
        if (audioFailed || !ready) return
        if (playing) controls.current?.pause()
        else controls.current?.play()
      },
      toggleMute: () => {
        setMuted((prev) => {
          const next = !prev
          mutedRef.current = next
          controls.current?.setMuted(next)
          return next
        })
      },
      toggleAnnotate: () => {
        if (!ready) return
        controls.current?.pause()
        setAnnotating((current) => !current)
        setPendingSelection(null)
        setAnnotation(null)
      },
    }
    return () => {
      transportRef.current = null
    }
  }, [transportRef, manifest.duration_frames, fpsRatio, audioFailed, ready, playing])

  if (failed) return errorFallback ?? <p role="alert" className="p-4 text-sm text-muted-foreground">{t(loadError)}</p>

  const togglePlay = () => {
    if (audioFailed) return
    if (playing) controls.current?.pause()
    else controls.current?.play()
  }

  const toggleMute = () => {
    setMuted((prev) => {
      const next = !prev
      mutedRef.current = next
      controls.current?.setMuted(next)
      return next
    })
  }

  const handleAddToComposer = (note: string) => {
    if (!pendingSelection) return
    if (onCite(pendingSelection.mention, note || undefined)) {
      setAnnotation(pendingSelection.annotation)
      toast.success(t("workbench.inspector.regionCited"))
      setPendingSelection(null)
      setAnnotating(false)
    } else {
      toast.error(t("workbench.player.live.citeError"))
    }
  }

  const handleSendDirect = (note: string) => {
    if (!pendingSelection || !onSendDirect) return
    if (onSendDirect(pendingSelection.mention, note)) {
      setAnnotation(pendingSelection.annotation)
      setPendingSelection(null)
      setAnnotating(false)
    } else {
      toast.error(t("workbench.player.live.citeError"))
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        className={cn(
          "wb-monitor-matte flex min-h-0 flex-1 flex-col transition-[padding] duration-[420ms] ease-[var(--aui-ease)] motion-reduce:transition-none",
          timelineExpanded ? "p-2.5 sm:p-3" : "p-3 sm:p-4",
        )}
      >
        <RuntimeSelectionSurface
          size={{ width, height }}
          annotating={annotating}
          ready={ready}
          annotation={annotation}
          activeSelection={pendingSelection?.annotation ?? null}
          hintActive
          frameContainerRef={frameContainerRef}
          onPause={() => controls.current?.pause()}
          onTogglePlay={togglePlay}
          onPoint={p => controls.current?.select(p)}
          onBox={b => controls.current?.select(b)}
          overlay={
            <>
              <SpatialDirectorPinsOverlay
                pins={directorPins}
                currentSeconds={frame / fpsRatio}
                focusedPinKey={focusedPinKey}
                hidden={annotating || Boolean(pendingSelection)}
                onFocusPin={onFocusPin}
              />
              {pendingSelection ? (
                <RegionNotePopover
                  key={pendingSelection.mention.label}
                  anchor={pendingSelection.anchor}
                  anchorContainerRef={frameContainerRef}
                  metaLabel={pendingSelection.metaLabel}
                  onAddToComposer={handleAddToComposer}
                  onSendDirect={onSendDirect ? handleSendDirect : undefined}
                  onCancel={() => {
                    setPendingSelection(null)
                    setAnnotating(false)
                  }}
                />
              ) : null}
            </>
          }
        >
          <iframe
            ref={iframeRef}
            title={t("workbench.player.live.title")}
            sandbox="allow-scripts"
            referrerPolicy="origin"
            tabIndex={-1}
            className="absolute inset-0 h-full w-full border-0"
          />
        </RuntimeSelectionSurface>
      </div>

      {!hideTransport ? (
        <div className="shrink-0 border-t border-subtle px-3.5 py-2.5">
          <MediaTransportBar
            playing={playing}
            playLabel={t("workbench.player.live.play")}
            pauseLabel={t("workbench.player.live.pause")}
            playDisabled={!ready || audioFailed}
            onTogglePlay={togglePlay}
            onPause={() => controls.current?.pause()}
            currentSeconds={frame / fpsRatio}
            durationSeconds={durationSeconds}
            sliderAriaLabel={t("workbench.player.live.seek")}
            sliderMin={0}
            sliderMax={manifest.duration_frames - 1}
            sliderStep={1}
            sliderValue={frame}
            sliderDisabled={!ready}
            onSliderChange={(nextFrame) => controls.current?.seek(nextFrame)}
            cutMarkers={cutMarkers}
            resetKey={`${versionId}:${manifest.provenance.content_digest}`}
            onCiteTime={onCiteTime}
            onCiteRange={onCiteRange}
            timelineExpanded={timelineExpanded}
            timelineTourId={timelineTourId}
            onToggleTimeline={onToggleTimeline}
            muted={muted}
            onToggleMute={toggleMute}
            scrubPeek={scrubPeek}
            annotating={annotating}
            annotateDisabled={!ready}
            annotateTourId={annotateTourId}
            onToggleAnnotate={() => {
              controls.current?.pause()
              setAnnotating(current => !current)
              setPendingSelection(null)
              setAnnotation(null)
            }}
          />
          {audioFailed && (
            <p role="alert" className="mt-1.5 text-xs text-muted-foreground">
              {t(audioError)}
            </p>
          )}
        </div>
      ) : audioFailed ? (
        <p role="alert" className="shrink-0 border-t border-subtle px-3.5 py-1.5 text-xs text-muted-foreground">
          {t(audioError)}
        </p>
      ) : null}
    </div>
  )
}
