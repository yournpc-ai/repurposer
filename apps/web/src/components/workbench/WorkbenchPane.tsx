"use client"

import { streamdownPlugins } from "@/lib/streamdownMermaid"
import { OutputShareAction } from "./OutputShareDialog"
import { StyleFrames } from "@/components/chat/video/StyleFrames"
import type { RegisteredMarkdownDocument } from "./WorkbenchContext"
import { CommunityLeadsPane } from "./CommunityLeadsPane"
import {
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react"
import {
  Check,
  Copy,
  Download,
  FileText,
  Film,
  Image as ImageIcon,
  MessageSquarePlus,
  Mic,
  Music2,
  Plus,
  RefreshCw,
  Scan,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
} from "@/components/ui/icons"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import { Streamdown, type Components } from "streamdown"

import { MediaRegionSelectionOverlay } from "@/components/results/MediaRegionSelectionOverlay"
import { Button } from "@/components/ui/button-clean"
import { Dialog } from "@/components/ui/dialog-clean"
import { EmptyState } from "@/components/ui/empty-state-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import { Select } from "@/components/ui/select-clean"
import { Loading, Skeleton } from "@/components/ui/skeleton-clean"
import { Spinner } from "@/components/ui/spinner-clean"
import { TextField } from "@/components/ui/text-field-clean"
import { Tour, type TourStep } from "@/components/ui/tour"
import { useIsMobile } from "@/hooks/use-mobile"
import { apiFetch } from "@/lib/api"
import { AuthContext } from "@/lib/auth-context"
import enLocale from "@/lib/i18n/locales/en"
import {
  formatRegionPixelTag,
  formatTimeRange,
  type MediaRegionSelection,
} from "@/lib/mediaRegionSelection"
import type { ChatMention } from "@/lib/mentions"
import {
  canOpenTour,
  shouldAutoOpenTour,
  tourVersionOf,
  type TourStepDef,
} from "@/lib/tour"
import { cn } from "@/lib/utils"
import {
  fetchRuntimeBundle,
  type HtmlRuntimePreview,
  type WorkbenchData,
  type WorkbenchOutput,
  type WorkbenchVersion,
} from "@/lib/workbench"
import {
  assetKindIcon,
  capturedWebShotsOf,
  classifyAsset,
  isPreviewableAsset,
  UniversalAssetView,
} from "./FilePreviewers"
import type { FourBusLevels } from "@/lib/fourBusWebAudio"
import {
  buildTimelineTargetMention,
  extractSemanticTimeline,
  type RawStoryboardRead,
  type TimelineAnnotationTarget,
} from "@/lib/semanticTimeline"
import { LiveRuntimeIframePlayer } from "./LiveRuntimeIframePlayer"
import { formatCitationTimestamp, MediaTransportBar } from "./MediaTransportBar"
import { AnnotateHintPill, RegionNotePopover } from "./RegionNotePopover"
import {
  SemanticTimelineDrawer,
  type TimelineSelectedRange,
} from "./SemanticTimelineDrawer"
import {
  primaryMovies,
  resolveMovie,
  type AudioLibrarySection,
  type MovieArtifact,
  useOptionalWorkbench,
  useWorkbench,
  type WorkbenchArtifact,
} from "./WorkbenchContext"

const LazySlotPreviewContent = lazy(() =>
  import("@/components/skills/SlotPreviewDialog").then((m) => ({
    default: m.SlotPreviewContent,
  })),
)

const MusicLibraryPanel = lazy(() => import("./MusicLibraryPanel"))
const VoiceLibraryPanel = lazy(() => import("./VoiceLibraryPanel"))
const SoundLabPanel = lazy(() => import("./SoundLabPanel"))

const WIDTH_STORAGE_KEY = "repurposer-workbench-width"
const MIN_WIDTH = 360
const ANNOTATE_TOUR_SEEN_KEY = "repurposer-workbench-annotate-tour"
const ANNOTATE_TOUR_STEPS: TourStepDef[] = [
  {
    target: '[data-tour="workbench-annotate"]',
    titleKey: "workbench.tour.annotateTitle",
    descKey: "workbench.tour.annotateDesc",
    side: "top",
    align: "end",
  },
]
const ANNOTATE_TOUR_VERSION = tourVersionOf(ANNOTATE_TOUR_STEPS, enLocale.workbench.tour)

function resolveOutputPosterUrl(
  output: WorkbenchOutput | undefined,
): string | null {
  if (!output?.files) return null
  for (const key of ["poster", "thumbnail", "cover", "image"]) {
    const val = output.files[key]
    if (typeof val === "string" && val.trim()) return val
  }
  return null
}

function extractCutMarkers(
  data: RawStoryboardRead | null,
  fallbackDuration: number,
): number[] {
  const raw = data?.storyboard?.scenes ?? data?.scenes
  if (!raw || raw.length <= 1) return []
  let cursor = 0
  const starts: number[] = []
  for (const scene of raw) {
    const start =
      typeof scene.range_seconds?.start === "number"
        ? scene.range_seconds.start
        : typeof scene.start_seconds === "number"
          ? scene.start_seconds
          : cursor
    const end =
      typeof scene.range_seconds?.end === "number"
        ? scene.range_seconds.end
        : typeof scene.end_seconds === "number"
          ? scene.end_seconds
          : start + (typeof scene.duration_seconds === "number" ? Math.max(0, scene.duration_seconds) : 0)
    starts.push(start)
    cursor = Math.max(cursor, end)
  }
  const total = data?.storyboard?.duration_seconds || cursor || fallbackDuration
  if (total <= 0) return []
  return starts
    .slice(1)
    .map((s) => s / total)
    .filter((r) => r > 0 && r < 1)
}

interface MovieStageTransport {
  seek: (seconds: number) => void
  play: () => void
  pause: () => void
}

interface MovieStageProps {
  seekSeconds?: number
  seekNonce: number
  annotateTriggerNonce?: number
  annotateTourId?: string
  timelineExpanded?: boolean
  onToggleTimeline?: () => void
  transportRef?: MutableRefObject<MovieStageTransport | null>
  onTimeChange: (seconds: number) => void
  onDurationChange: (seconds: number) => void
  onPlayingChange: (playing: boolean) => void
  onAspectChange?: (aspect: number) => void
  onAudioLevels?: (levels: FourBusLevels | null) => void
  onCiteTime: (seconds: number) => void
  onCiteRange: (startSeconds: number, endSeconds: number) => void
}

function Mp4MovieStage({
  output,
  videoUrl,
  label,
  selectRegion,
  currentTime,
  effectiveDuration,
  isPlaying,
  initialAspect,
  cutMarkers,
  seekSeconds,
  seekNonce,
  annotateTriggerNonce,
  annotateTourId,
  timelineExpanded,
  onToggleTimeline,
  transportRef,
  onTimeChange,
  onDurationChange,
  onPlayingChange,
  onAspectChange,
  onCiteTime,
  onCiteRange,
}: MovieStageProps & {
  output: WorkbenchOutput
  videoUrl: string
  label: string
  selectRegion?: boolean
  currentTime: number
  effectiveDuration: number
  isPlaying: boolean
  initialAspect: number
  cutMarkers: number[]
}) {
  const { t } = useTranslation()
  const { citeMention, sendChatMessage } = useWorkbench()
  const videoRef = useRef<HTMLVideoElement>(null)
  const posterUrl = resolveOutputPosterUrl(output)
  const [corsFallback, setCorsFallback] = useState(false)
  const [muted, setMuted] = useState(false)
  const [aspect, setAspect] = useState(initialAspect)
  const [annotating, setAnnotating] = useState(Boolean(selectRegion))
  const [region, setRegion] = useState<MediaRegionSelection | null>(null)
  const [draggingRegion, setDraggingRegion] = useState(false)

  useEffect(() => {
    setAspect(initialAspect)
  }, [initialAspect])

  useEffect(() => {
    if (!annotateTriggerNonce) return
    const el = videoRef.current
    if (el && !el.paused) el.pause()
    setAnnotating(true)
    setRegion(null)
  }, [annotateTriggerNonce])

  // Source changes resume the playhead. Only a fresh command should replay a previous seek.
  const [initialSeekNonce] = useState(seekNonce)
  const resumePlayback = useEffectEvent(() => {
    const el = videoRef.current
    if (!el) return
    if (currentTime > 0) el.currentTime = currentTime
    if (isPlaying) void el.play().catch(() => onPlayingChange(false))
  })
  useEffect(() => {
    resumePlayback()
  }, [videoUrl, corsFallback])

  useEffect(() => {
    const el = videoRef.current
    if (!el) return
    if (seekSeconds != null && seekNonce !== initialSeekNonce) {
      el.currentTime = Math.max(0, seekSeconds)
      onTimeChange(el.currentTime)
    }
    if (selectRegion && !el.paused) el.pause()
    setAnnotating(Boolean(selectRegion))
    setRegion(null)
  }, [seekSeconds, seekNonce, initialSeekNonce, selectRegion, onTimeChange])

  useEffect(() => {
    if (!annotating && !region) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setAnnotating(false)
        setRegion(null)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [annotating, region])

  useEffect(() => {
    if (!transportRef) return
    transportRef.current = {
      seek: (seconds: number) => {
        if (videoRef.current) videoRef.current.currentTime = Math.max(0, seconds)
        onTimeChange(Math.max(0, seconds))
      },
      play: () => {
        setAnnotating(false)
        setRegion(null)
        void videoRef.current?.play().catch(() => {})
      },
      pause: () => {
        videoRef.current?.pause()
      },
    }
    return () => {
      transportRef.current = null
    }
  }, [transportRef, onTimeChange])

  const togglePlay = useCallback(() => {
    const el = videoRef.current
    if (!el) return
    if (el.paused) {
      setAnnotating(false)
      setRegion(null)
      void el.play().catch(() => {})
    } else {
      el.pause()
    }
  }, [])

  const toggleMute = useCallback(() => {
    const el = videoRef.current
    if (!el) return
    el.muted = !el.muted
    setMuted(el.muted)
  }, [])

  function handleToggleAnnotate() {
    const el = videoRef.current
    if (el && !el.paused) el.pause()
    setAnnotating((current) => !current)
    setRegion(null)
  }

  function makeRegionMention(selected: MediaRegionSelection): ChatMention {
    return {
      type: "output",
      id: output.id,
      label: `${label} · ${formatRegionPixelTag(selected)}`,
      region: selected,
    }
  }

  function handleAddToComposer(selected: MediaRegionSelection, note: string) {
    if (citeMention(makeRegionMention(selected), note || undefined)) {
      toast.success(t("workbench.inspector.regionCited"))
      setRegion(null)
      setAnnotating(false)
    }
  }

  function handleSendDirect(selected: MediaRegionSelection, note: string) {
    if (!sendChatMessage) return
    const mention = makeRegionMention(selected)
    if (sendChatMessage(`@${mention.label} ${note}`, [mention])) {
      setRegion(null)
      setAnnotating(false)
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        className={cn(
          "flex min-h-0 flex-1 flex-col transition-[padding] duration-[420ms] ease-[var(--aui-ease)] motion-reduce:transition-none",
          timelineExpanded ? "p-3" : "p-3 sm:p-4",
        )}
      >
        <div
          className="relative grid min-h-0 w-full flex-1 place-items-center"
          style={{ containerType: "size" }}
        >
          <div
            className="relative shrink-0"
            style={{
              width: `min(100cqw, ${100 * aspect}cqh)`,
              aspectRatio: aspect,
            }}
          >
            <div className="relative h-full w-full shrink-0 overflow-hidden rounded-lg border border-subtle bg-black">
              <video
                key={`${output.id}:${corsFallback ? "nocors" : "cors"}`}
                ref={videoRef}
                src={videoUrl}
                crossOrigin={corsFallback ? undefined : "anonymous"}
                poster={posterUrl ?? undefined}
                playsInline
                onError={() => {
                  if (!corsFallback) setCorsFallback(true)
                }}
                onLoadedMetadata={(e) => {
                  const el = e.currentTarget
                  if (Number.isFinite(el.duration)) onDurationChange(el.duration)
                  if (el.videoWidth > 0 && el.videoHeight > 0) {
                    const nextAspect = el.videoWidth / el.videoHeight
                    setAspect(nextAspect)
                    onAspectChange?.(nextAspect)
                  }
                }}
                onPlay={() => onPlayingChange(true)}
                onPause={() => onPlayingChange(false)}
                onEnded={() => onPlayingChange(false)}
                onTimeUpdate={(e) => onTimeChange(e.currentTarget.currentTime)}
                className="h-full w-full cursor-pointer object-contain"
              />
              <MediaRegionSelectionOverlay
                mediaRef={videoRef}
                allowDirectDrag
                hideDefaultControls
                onClickTogglePlay={togglePlay}
                onDraggingChange={setDraggingRegion}
                control={{
                  enabled: annotating,
                  value: region,
                  onChange: (next) => {
                    setRegion(next)
                    if (next) setAnnotating(true)
                  },
                  onReselect: () => setRegion(null),
                  onCancel: () => {
                    setRegion(null)
                    setAnnotating(false)
                  },
                  onDone: () => {},
                }}
              />
            </div>
            {region ? (
              <RegionNotePopover
                key={`${region.mediaTimeMs}:${region.sourceRect.x}:${region.sourceRect.y}`}
                anchor={region.normalizedRect}
                metaLabel={`${formatCitationTimestamp(region.mediaTimeMs / 1000)} · ${Math.round(region.sourceRect.width)}×${Math.round(region.sourceRect.height)}`}
                onAddToComposer={(note) => handleAddToComposer(region, note)}
                onSendDirect={sendChatMessage ? (note) => handleSendDirect(region, note) : undefined}
                onCancel={() => {
                  setRegion(null)
                  setAnnotating(false)
                }}
              />
            ) : null}
          </div>
          {annotating && !region ? (
            <AnnotateHintPill
              visible={!draggingRegion}
              label={t("chat.outputViewer.annotateHint")}
            />
          ) : null}
        </div>
      </div>

      <div className="shrink-0 border-t border-subtle px-3.5 py-2.5">
        <MediaTransportBar
          playing={isPlaying}
          playLabel={t("workbench.player.live.play")}
          pauseLabel={t("workbench.player.live.pause")}
          onTogglePlay={togglePlay}
          onPause={() => videoRef.current?.pause()}
          currentSeconds={currentTime}
          durationSeconds={effectiveDuration}
          sliderAriaLabel={t("workbench.player.live.seek")}
          sliderMin={0}
          sliderMax={effectiveDuration > 0 ? effectiveDuration : 1}
          sliderStep={0.02}
          sliderValue={Math.min(currentTime, effectiveDuration > 0 ? effectiveDuration : 1)}
          onSliderChange={(seconds) => {
            if (videoRef.current) videoRef.current.currentTime = seconds
            onTimeChange(seconds)
          }}
          cutMarkers={cutMarkers}
          resetKey={output.id}
          onCiteTime={onCiteTime}
          onCiteRange={onCiteRange}
          timelineExpanded={timelineExpanded}
          onToggleTimeline={onToggleTimeline}
          annotating={annotating}
          annotateTourId={annotateTourId}
          onToggleAnnotate={handleToggleAnnotate}
          muted={muted}
          onToggleMute={toggleMute}
        />
      </div>
    </div>
  )
}

function LiveDraftMovieStage({
  version,
  compositionId,
  seekSeconds,
  seekNonce,
  annotateTriggerNonce,
  annotateTourId,
  timelineExpanded,
  onToggleTimeline,
  transportRef,
  onReadyChange,
  onTimeChange,
  onDurationChange,
  onPlayingChange,
  onAspectChange,
  onAudioLevels,
  onCiteTime,
  onCiteRange,
}: MovieStageProps & {
  version: WorkbenchVersion
  compositionId: string
  onReadyChange?: (ready: boolean) => void
}) {
  const { t } = useTranslation()
  const { projectId, citeMention, sendChatMessage, refresh } = useWorkbench()
  const [initialStart] = useState(seekSeconds)
  const [reloadNonce, setReloadNonce] = useState(0)
  const [loaded, setLoaded] = useState<{ bundle: HtmlRuntimePreview } | { error: string } | null>(null)
  const { version_id: versionId, content_digest: digest, duration_seconds: duration } = version

  useEffect(() => {
    if (!duration || !digest) return
    const controller = new AbortController()
    const { signal } = controller
    void fetchRuntimeBundle(projectId, versionId, signal)
      .then((bundle) => {
        if (signal.aborted) return
        const identity = bundle.manifest?.provenance
        if (
          identity?.version_id !== versionId ||
          identity.composition_id !== compositionId ||
          identity.content_digest !== digest
        ) {
          throw new Error(t("workbench.player.loadError"))
        }
        setLoaded({ bundle })
        onDurationChange(duration)
        const out = bundle.manifest?.output
        if (out && out.width > 0 && out.height > 0) {
          onAspectChange?.(out.width / out.height)
        }
      })
      .catch((err) => {
        if (!signal.aborted) {
          setLoaded({
            error: err instanceof Error ? err.message : t("workbench.player.loadError"),
          })
        }
      })
    return () => controller.abort()
  }, [projectId, compositionId, versionId, digest, duration, reloadNonce, onDurationChange, onAspectChange, t])

  if (!duration) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <p className="text-xs text-muted-foreground">
          {t("workbench.player.emptyTimeline")}
        </p>
      </div>
    )
  }

  const retry = (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
      <p role="alert" className="text-xs text-muted-foreground">
        {loaded && "error" in loaded ? loaded.error : t("workbench.player.loadError")}
      </p>
      <Button
        size="sm"
        variant="secondary"
        icon={<RefreshCw className="size-3.5" />}
        onClick={() => {
          if (!digest) {
            void refresh()
            return
          }
          setLoaded(null)
          setReloadNonce((n) => n + 1)
        }}
      >
        {t("workbench.player.retry")}
      </Button>
    </div>
  )

  if (!digest || (loaded && "error" in loaded)) return retry

  if (!loaded) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <Loading label={t("common.loading")} className="aspect-video w-full max-w-md">
          <Skeleton width="100%" height="100%" radius={10} />
        </Loading>
      </div>
    )
  }

  return (
    <LiveRuntimeIframePlayer
      preview={loaded.bundle}
      versionId={versionId}
      compositionId={compositionId}
      contentDigest={digest}
      startSeconds={initialStart}
      seekSeconds={seekSeconds}
      seekNonce={seekNonce}
      annotateTriggerNonce={annotateTriggerNonce}
      annotateTourId={annotateTourId}
      onReadyChange={onReadyChange}
      onTimeChange={onTimeChange}
      onPlayingChange={onPlayingChange}
      onAudioLevels={onAudioLevels}
      onCite={citeMention}
      onSendDirect={
        sendChatMessage
          ? (mention, note) => sendChatMessage(`@${mention.label} ${note}`, [mention])
          : undefined
      }
      onCiteTime={onCiteTime}
      onCiteRange={onCiteRange}
      timelineExpanded={timelineExpanded}
      onToggleTimeline={onToggleTimeline}
      transportRef={transportRef}
      errorFallback={retry}
    />
  )
}

function MovieArtifactView({ artifact }: { artifact: MovieArtifact }) {
  const { t } = useTranslation()
  const isMobile = useIsMobile()
  const prefersReducedMotion = Boolean(useReducedMotion())
  const auth = useContext(AuthContext)
  const {
    workbench,
    openArtifact,
    citeMention,
    citeText,
    sendChatMessage,
    paneExpanded: timelineExpanded,
    setPaneExpanded: setTimelineExpanded,
  } = useWorkbench()
  const {
    composition,
    head,
    versionId,
    resolvedVersion,
    resolvedOutput,
    videoUrl,
    hasNewerDraft,
    effectiveMode,
  } = useMemo(() => resolveMovie(workbench, artifact), [workbench, artifact])
  const outputId = videoUrl ? resolvedOutput?.id : undefined
  const label = composition?.name?.trim() || artifact.title?.trim() || t("workbench.tabs.player")
  const [currentTime, setCurrentTime] = useState(artifact.seekSeconds ?? 0)
  const [mediaDuration, setMediaDuration] = useState(0)
  const [mediaAspect, setMediaAspect] = useState<number | null>(null)
  const [liveAudioLevels, setLiveAudioLevels] = useState<FourBusLevels | null>(null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [liveReady, setLiveReady] = useState(false)
  const [annotateTriggerNonce, setAnnotateTriggerNonce] = useState(0)
  const [tourOpen, setTourOpen] = useState(false)
  const [seekTarget, setSeekTarget] = useState({ seconds: artifact.seekSeconds, nonce: 0 })
  const transportRef = useRef<MovieStageTransport | null>(null)
  const movieBodyRef = useRef<HTMLDivElement | null>(null)
  const [movieSize, setMovieSize] = useState({ width: 960, height: 760 })
  const [userUpperHeight, setUserUpperHeight] = useState<number | null>(null)
  const [resizingUpper, setResizingUpper] = useState(false)
  const [selectedTimelineRange, setSelectedTimelineRange] =
    useState<TimelineSelectedRange | null>(null)

  useEffect(() => {
    setMediaAspect(null)
    setLiveAudioLevels(null)
    setUserUpperHeight(null)
    setSelectedTimelineRange(null)
  }, [outputId, versionId])

  useEffect(() => {
    if (!timelineExpanded) setSelectedTimelineRange(null)
  }, [timelineExpanded])

  useEffect(() => {
    const el = movieBodyRef.current
    if (!el || typeof ResizeObserver === "undefined") return
    const sync = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        setMovieSize({ width: el.clientWidth, height: el.clientHeight })
      }
    }
    sync()
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Collapse the expanded desktop width cleanly whenever leaving this movie view.
  useEffect(() => () => setTimelineExpanded(false), [setTimelineExpanded])

  const tourAllowed = Boolean(auth && canOpenTour(auth.isAuthenticated, auth.loginOpen))
  const tourTargetReady =
    (effectiveMode === "mp4" && Boolean(resolvedOutput && videoUrl)) ||
    (effectiveMode === "live" && liveReady)

  useEffect(() => {
    if (!tourAllowed || !tourTargetReady || !auth) return
    let seenVersion: string | null = null
    try {
      seenVersion = window.localStorage.getItem(ANNOTATE_TOUR_SEEN_KEY)
    } catch {
      return
    }
    if (!shouldAutoOpenTour(seenVersion, ANNOTATE_TOUR_VERSION, auth.isAuthenticated, auth.loginOpen)) {
      return
    }
    const timer = window.setTimeout(() => setTourOpen(true), 250)
    return () => window.clearTimeout(timer)
  }, [auth, tourAllowed, tourTargetReady])

  useEffect(() => {
    if (!tourAllowed) setTourOpen(false)
  }, [tourAllowed])

  const markAnnotateTourSeen = useCallback(() => {
    try {
      window.localStorage.setItem(ANNOTATE_TOUR_SEEN_KEY, ANNOTATE_TOUR_VERSION)
    } catch {
      // Ignore storage failures in private browsing
    }
  }, [])

  const tourSteps = useMemo<TourStep[]>(
    () =>
      ANNOTATE_TOUR_STEPS.map((s) => ({
        target: s.target,
        title: t(s.titleKey),
        description: t(s.descKey),
        side: s.side,
        align: s.align,
      })),
    [t],
  )

  const seek = useCallback((seconds?: number) => {
    if (seconds != null) setCurrentTime(seconds)
    setSeekTarget((prev) => ({ seconds, nonce: prev.nonce + 1 }))
  }, [])

  useEffect(() => {
    seek(artifact.seekSeconds)
  }, [artifact.seekSeconds, artifact.seekNonce, seek])

  // Fetch storyboard markers (lightweight when collapsed on MP4; full waveforms/DAW arc/words when expanded).
  const storyboardUrl = useMemo(() => {
    if (!versionId) return null
    if (!timelineExpanded && effectiveMode !== "mp4") return null
    const params = new URLSearchParams()
    if (outputId) params.set("output_id", outputId)
    if (timelineExpanded) params.set("include_waveforms", "true")
    const qs = params.toString()
    return `/api/v1/chat/video/versions/${versionId}/storyboard${qs ? `?${qs}` : ""}`
  }, [versionId, outputId, timelineExpanded, effectiveMode])

  const [loadedMarkers, setLoadedMarkers] = useState<{
    url: string
    data: RawStoryboardRead
  } | null>(null)
  const [storyboardLoading, setStoryboardLoading] = useState(false)
  useEffect(() => {
    if (!storyboardUrl) return
    const abort = new AbortController()
    setStoryboardLoading(true)
    void apiFetch(storyboardUrl, { toast: false, signal: abort.signal })
      .then(async (res) => {
        if (!res.ok) return
        const data: RawStoryboardRead = await res.json()
        if (!abort.signal.aborted) setLoadedMarkers({ url: storyboardUrl, data })
      })
      .catch(() => {})
      .finally(() => {
        if (!abort.signal.aborted) setStoryboardLoading(false)
      })
    return () => abort.abort()
  }, [storyboardUrl])

  const activeStoryboard = loadedMarkers?.url === storyboardUrl ? loadedMarkers.data : null
  const effectiveDuration = Math.max(mediaDuration, resolvedVersion?.duration_seconds ?? 0)
  const cutMarkers = useMemo(
    () => extractCutMarkers(activeStoryboard, effectiveDuration),
    [activeStoryboard, effectiveDuration],
  )
  const semanticTimeline = useMemo(
    () => extractSemanticTimeline(activeStoryboard, effectiveDuration),
    [activeStoryboard, effectiveDuration],
  )

  const initialAspect = useMemo(() => {
    const w = resolvedVersion?.width
    const h = resolvedVersion?.height
    return w && h && w > 0 && h > 0 ? w / h : 16 / 9
  }, [resolvedVersion?.width, resolvedVersion?.height])

  const citeTargetId = outputId ?? versionId ?? resolvedOutput?.id
  const handleCiteTime = useCallback(
    (seconds: number) => {
      const stamp = formatCitationTimestamp(seconds)
      const ok = citeTargetId
        ? citeMention({ type: "output", id: citeTargetId, label: `${label} · ${stamp}` })
        : citeText(`${label} · ${stamp}`)
      if (ok) toast.success(t("workbench.inspector.regionCited"))
    },
    [citeTargetId, citeMention, citeText, label, t],
  )

  const handleCiteRange = useCallback(
    (startSeconds: number, endSeconds: number) => {
      const range = formatTimeRange(startSeconds, endSeconds)
      const ok = citeTargetId
        ? citeMention({ type: "output", id: citeTargetId, label: `${label} · ${range}` })
        : citeText(`${label} · ${range}`)
      if (ok) toast.success(t("workbench.inspector.regionCited"))
    },
    [citeTargetId, citeMention, citeText, label, t],
  )

  const handleCiteTimelineTarget = useCallback(
    (target: TimelineAnnotationTarget, note?: string): boolean => {
      if (citeTargetId) {
        const { mention } = buildTimelineTargetMention(target, {
          targetId: citeTargetId,
          movieLabel: label,
        })
        const ok = citeMention(mention, note)
        if (ok) toast.success(t("workbench.inspector.regionCited"))
        return ok
      }
      const { metaLabel } = buildTimelineTargetMention(target, {
        targetId: "",
        movieLabel: label,
      })
      const ok = citeText(note ? `${label} · ${metaLabel} ${note}` : `${label} · ${metaLabel}`)
      if (ok) toast.success(t("workbench.inspector.regionCited"))
      return ok
    },
    [citeTargetId, citeMention, citeText, label, t],
  )

  const handleSendTimelineTargetDirect = useCallback(
    (target: TimelineAnnotationTarget, note: string): boolean => {
      if (!sendChatMessage) return false
      if (citeTargetId) {
        const { mention } = buildTimelineTargetMention(target, {
          targetId: citeTargetId,
          movieLabel: label,
        })
        return sendChatMessage(`@${mention.label} ${note}`, [mention])
      }
      const { metaLabel } = buildTimelineTargetMention(target, {
        targetId: "",
        movieLabel: label,
      })
      return sendChatMessage(`${label} · ${metaLabel} ${note}`)
    },
    [citeTargetId, label, sendChatMessage],
  )

  const stage: MovieStageProps = {
    seekSeconds: seekTarget.seconds,
    seekNonce: seekTarget.nonce,
    annotateTriggerNonce,
    annotateTourId: "workbench-annotate",
    timelineExpanded,
    onToggleTimeline: () => setTimelineExpanded(!timelineExpanded),
    transportRef,
    onTimeChange: setCurrentTime,
    onDurationChange: setMediaDuration,
    onPlayingChange: setIsPlaying,
    onAspectChange: setMediaAspect,
    onAudioLevels: setLiveAudioLevels,
    onCiteTime: handleCiteTime,
    onCiteRange: handleCiteRange,
  }

  const effectiveAspect = mediaAspect ?? initialAspect
  const isPortrait = effectiveAspect < 0.9
  const isPortraitDesktop = !isMobile && isPortrait
  const isLandscapeDesktop = !isMobile && !isPortrait
  const useVerticalSplit = timelineExpanded && isPortraitDesktop
  const useLandscapeDeck = timelineExpanded && isLandscapeDesktop

  // Size the landscape top-right Program Monitor snugly to the video aspect so zero dead black void surrounds it,
  // pulling the full-width Timeline directly up underneath and placing [Transcript | Active Craft] beside the video.
  const landscapeMonitorWidth =
    effectiveAspect < 1.25
      ? Math.round(Math.max(320, Math.min(400, movieSize.width * 0.44)))
      : Math.round(Math.max(380, Math.min(560, movieSize.width * 0.54)))
  const autoUpperHeight = Math.round(
    Math.max(
      268,
      Math.min(
        Math.min(392, Math.round(movieSize.height * 0.48)),
        (landscapeMonitorWidth - 24) / Math.max(0.9, effectiveAspect) + 74,
      ),
    ),
  )
  const activeUpperHeight = userUpperHeight
    ? Math.round(
        Math.max(240, Math.min(Math.max(320, movieSize.height - 220), userUpperHeight)),
      )
    : autoUpperHeight

  const handleUpperResizePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return
      e.preventDefault()
      const startY = e.clientY
      const startHeight = activeUpperHeight
      const maxH = Math.max(320, movieSize.height - 220)
      setResizingUpper(true)
      const onMove = (ev: PointerEvent) => {
        setUserUpperHeight(Math.round(Math.max(240, Math.min(maxH, startHeight + (ev.clientY - startY)))))
      }
      const onUp = () => {
        setResizingUpper(false)
        window.removeEventListener("pointermove", onMove)
        window.removeEventListener("pointerup", onUp)
        window.removeEventListener("pointercancel", onUp)
      }
      window.addEventListener("pointermove", onMove)
      window.addEventListener("pointerup", onUp)
      window.addEventListener("pointercancel", onUp)
    },
    [activeUpperHeight, movieSize.height],
  )

  if (effectiveMode === "live" && (!resolvedVersion || !composition)) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          bare
          icon={<Film className="size-5" />}
          title={t(artifact.outputId ? "workbench.player.noOutputs" : "workbench.player.emptyTitle")}
          text={t("workbench.player.emptyText")}
        />
      </div>
    )
  }

  const movieStageNode =
    effectiveMode === "mp4" && resolvedOutput && videoUrl ? (
      <Mp4MovieStage
        key={resolvedOutput.id}
        {...stage}
        output={resolvedOutput}
        videoUrl={videoUrl}
        label={label}
        selectRegion={artifact.selectRegion}
        currentTime={currentTime}
        effectiveDuration={effectiveDuration}
        isPlaying={isPlaying}
        initialAspect={initialAspect}
        cutMarkers={cutMarkers}
      />
    ) : resolvedVersion && composition ? (
      <LiveDraftMovieStage
        key={resolvedVersion.content_digest}
        {...stage}
        version={resolvedVersion}
        compositionId={composition.composition_id}
        onReadyChange={setLiveReady}
      />
    ) : null

  const timelineCommonProps = {
    data: semanticTimeline,
    loading: storyboardLoading && !activeStoryboard,
    currentSeconds: currentTime,
    playing: isPlaying,
    stylePreset: resolvedVersion?.style_preset ?? null,
    liveAudioLevels,
    onSeek: (seconds: number) => {
      if (transportRef.current) transportRef.current.seek(seconds)
      else seek(seconds)
    },
    onPlay: () => transportRef.current?.play(),
    onPause: () => transportRef.current?.pause(),
    onCiteTarget: handleCiteTimelineTarget,
    onSendTargetDirect: sendChatMessage ? handleSendTimelineTargetDirect : undefined,
    selectedRange: selectedTimelineRange,
    onSelectedRangeChange: setSelectedTimelineRange,
    onClose: () => setTimelineExpanded(false),
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-subtle px-3.5 text-xs text-muted-foreground">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate">
            {effectiveMode === "mp4"
              ? t("workbench.player.outputMode")
              : t("workbench.player.draftMode")}
          </span>
          {effectiveMode === "mp4" && hasNewerDraft && head ? (
            <>
              <span aria-hidden="true" className="text-muted-foreground/40">·</span>
              <span className="truncate">{t("workbench.player.newerDraftAvailable")}</span>
              <button
                type="button"
                onClick={() =>
                  openArtifact({
                    key: artifact.key,
                    kind: "movie",
                    compositionId: artifact.compositionId,
                    versionId: head,
                    preferDraft: true,
                    title: label,
                  })
                }
                className="shrink-0 text-foreground underline underline-offset-4 transition-opacity hover:opacity-75 focus-visible:outline-2 focus-visible:outline-ring"
              >
                {t("workbench.player.switchToDraft")}
              </button>
            </>
          ) : null}
        </div>

        {videoUrl ? (
          <div className="flex shrink-0 items-center gap-1">
            <a
              href={videoUrl}
              download
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t("workbench.player.download")}
              title={t("workbench.player.download")}
              className="ui-icbc"
              data-size="sm"
              data-variant="ghost"
            >
              <Download className="size-3.5" />
            </a>
            <OutputShareAction
              key={outputId}
              outputId={outputId}
              videoUrl={videoUrl}
              compact
            />
          </div>
        ) : null}
      </div>

      <div
        ref={movieBodyRef}
        data-movie-layout={
          useVerticalSplit ? "vertical-split" : useLandscapeDeck ? "landscape-deck" : "stacked"
        }
        className={cn(
          "flex min-h-0 flex-1 overflow-hidden",
          isPortraitDesktop ? "flex-row" : "flex-col",
        )}
      >
        <motion.div
          animate={
            isPortraitDesktop
              ? { height: "100%", width: useVerticalSplit ? 288 : "100%" }
              : {
                  width: "100%",
                  height: useLandscapeDeck
                    ? activeUpperHeight
                    : timelineExpanded && isMobile
                      ? "56%"
                      : "100%",
                }
          }
          transition={
            resizingUpper || prefersReducedMotion
              ? { duration: 0 }
              : { duration: 0.42, ease: [0.22, 1, 0.36, 1] }
          }
          style={resizingUpper && useLandscapeDeck ? { height: activeUpperHeight } : undefined}
          className={cn(
            "flex min-h-0 shrink-0 flex-row overflow-hidden",
            isPortraitDesktop &&
              cn(
                "order-2 border-l transition-colors duration-[420ms] ease-[var(--aui-ease)] motion-reduce:transition-none",
                useVerticalSplit ? "border-subtle" : "border-transparent",
              ),
          )}
        >
          <AnimatePresence initial={false}>
            {useLandscapeDeck ? (
              <SemanticTimelineDrawer
                {...timelineCommonProps}
                layout="inspector"
              />
            ) : null}
          </AnimatePresence>

          <motion.div
            animate={{ width: useLandscapeDeck ? landscapeMonitorWidth : "100%" }}
            transition={
              prefersReducedMotion
                ? { duration: 0 }
                : { duration: 0.42, ease: [0.22, 1, 0.36, 1] }
            }
            className="order-2 flex min-h-0 shrink-0 flex-col overflow-hidden"
          >
            {movieStageNode}
          </motion.div>
        </motion.div>

        <AnimatePresence initial={false}>
          {timelineExpanded ? (
            <SemanticTimelineDrawer
              {...timelineCommonProps}
              layout={
                useVerticalSplit
                  ? "vertical-split"
                  : useLandscapeDeck
                    ? "deck-bottom"
                    : "bottom"
              }
              onResizeUpperPointerDown={
                useLandscapeDeck ? handleUpperResizePointerDown : undefined
              }
            />
          ) : null}
        </AnimatePresence>
      </div>

      <Tour
        steps={tourSteps}
        open={tourOpen && tourAllowed}
        onOpenChange={setTourOpen}
        doneLabel={t("workbench.tour.tryIt")}
        onComplete={() => {
          markAnnotateTourSeen()
          setAnnotateTriggerNonce((n) => n + 1)
        }}
        onSkip={markAnnotateTourSeen}
      />
    </div>
  )
}

function MarkdownArtifactView({
  title,
  subtitle,
  content,
  frames,
}: RegisteredMarkdownDocument) {
  const { t } = useTranslation()
  const [copied, setCopied] = useState(false)

  const hasLeadingH1 = useMemo(
    () => /^#\s+\S/.test(content.trimStart()),
    [content],
  )

  const markdownComponents = useMemo<Components>(
    () => ({
      table: ({
        children,
        className,
        ...rest
      }: React.ComponentPropsWithoutRef<"table">) => {
        const { node: _node, ...tableProps } = rest as React.ComponentPropsWithoutRef<"table"> & {
          node?: unknown
        }
        return (
          <div className="my-4 overflow-x-auto rounded-lg border border-subtle bg-card thin-scroll">
            <table className={cn("ui-th-table", className)} {...tableProps}>
              {children}
            </table>
          </div>
        )
      },
      thead: ({
        children,
        className,
        ...rest
      }: React.ComponentPropsWithoutRef<"thead">) => {
        const { node: _node, ...theadProps } = rest as React.ComponentPropsWithoutRef<"thead"> & {
          node?: unknown
        }
        return (
          <thead className={cn("ui-th-table__head", className)} {...theadProps}>
            {children}
          </thead>
        )
      },
      tbody: ({
        children,
        className,
        ...rest
      }: React.ComponentPropsWithoutRef<"tbody">) => {
        const { node: _node, ...tbodyProps } = rest as React.ComponentPropsWithoutRef<"tbody"> & {
          node?: unknown
        }
        return (
          <tbody className={cn("ui-th-table__body", className)} {...tbodyProps}>
            {children}
          </tbody>
        )
      },
      tr: ({
        children,
        className,
        ...rest
      }: React.ComponentPropsWithoutRef<"tr">) => {
        const { node: _node, ...trProps } = rest as React.ComponentPropsWithoutRef<"tr"> & {
          node?: unknown
        }
        return (
          <tr className={cn("ui-th-table__row", className)} {...trProps}>
            {children}
          </tr>
        )
      },
      th: ({
        children,
        className,
        ...rest
      }: React.ComponentPropsWithoutRef<"th">) => {
        const { node: _node, ...thProps } = rest as React.ComponentPropsWithoutRef<"th"> & {
          node?: unknown
        }
        return (
          <th className={cn("ui-th-table__th", className)} {...thProps}>
            {children}
          </th>
        )
      },
      td: ({
        children,
        className,
        ...rest
      }: React.ComponentPropsWithoutRef<"td">) => {
        const { node: _node, ...tdProps } = rest as React.ComponentPropsWithoutRef<"td"> & {
          node?: unknown
        }
        return (
          <td className={cn("ui-th-table__td", className)} {...tdProps}>
            {children}
          </td>
        )
      },
    }),
    [],
  )

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(content)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // Ignore clipboard permission errors
    }
  }

  return (
    <div className="relative flex flex-1 flex-col overflow-hidden">
      <div className="pointer-events-none absolute top-3.5 right-5 z-10 flex items-center">
        <Button
          size="sm"
          variant="ghost"
          icon={copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          onClick={handleCopy}
          className="pointer-events-auto bg-background"
        >
          {t(copied ? "common.copied" : "common.copy")}
        </Button>
      </div>
      <div className="flex-1 overflow-y-auto px-7 pt-6 pb-12 thin-scroll">
        <article className="ui-th-message ui-markdown max-w-none text-[14px] leading-[1.78] text-foreground [&_h1]:pr-20">
          {!hasLeadingH1 ? <h1>{title}</h1> : null}
          {subtitle && !content.includes(subtitle) ? (
            <p className="-mt-1 mb-2 text-xs text-muted-foreground">{subtitle}</p>
          ) : null}
          <StyleFrames frames={frames} surface="document" />
          <Streamdown mode="static" components={markdownComponents} plugins={streamdownPlugins}>
            {content}
          </Streamdown>
        </article>
      </div>
    </div>
  )
}

function SkillArtifactView({ skillVersionId }: { skillVersionId: string }) {
  const { t } = useTranslation()
  const { workbench, openArtifact } = useWorkbench()
  const skills = (workbench?.skills ?? []).filter(
    (
      s,
    ): s is typeof s & {
      reference: { kind: "external"; skill_version_id: string }
    } => s.reference.kind === "external" && Boolean(s.reference.skill_version_id),
  )

  if (skills.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          bare
          icon={<Sparkles className="size-5" />}
          title={t("workbench.slots.emptyTitle")}
          text={t("workbench.slots.emptyText")}
        />
      </div>
    )
  }

  const activeSkill =
    skills.find((s) => s.reference.skill_version_id === skillVersionId) ??
    skills[0]

  return (
    <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4 thin-scroll">
      {skills.length > 1 ? (
        <Select
          size="sm"
          aria-label={t("workbench.slots.skillLabel")}
          value={activeSkill.reference.skill_version_id}
          onChange={(val) =>
            openArtifact({
              key: `skill:${val}`,
              kind: "skill",
              skillVersionId: val,
            })
          }
          options={skills.map((s) => ({
            value: s.reference.skill_version_id,
            label: s.name,
            description: s.description,
          }))}
        />
      ) : (
        <div className="flex items-center gap-2 text-xs">
          <Sparkles className="size-3.5 text-muted-foreground" />
          <span className="font-medium text-foreground">{activeSkill.name}</span>
        </div>
      )}
      <Suspense
        fallback={
          <Loading label={t("common.loading")} className="flex flex-col gap-3">
            <div className="aspect-video w-full">
              <Skeleton width="100%" height="100%" radius={10} />
            </div>
            <div className="flex flex-col gap-2 rounded-lg border border-subtle p-3">
              <Skeleton width="36%" height={10} />
              <Skeleton line width="88%" height={10} />
              <Skeleton line width="74%" height={10} />
              <Skeleton line width="80%" height={10} />
            </div>
          </Loading>
        }
      >
        <LazySlotPreviewContent
          skillVersionId={activeSkill.reference.skill_version_id}
          active
          embedded
        />
      </Suspense>
    </div>
  )
}

function AudioLibraryView({
  initialKind = "sounds",
}: {
  initialKind?: AudioLibrarySection
}) {
  const { t } = useTranslation()
  const { openArtifact } = useWorkbench()
  const [kind, setKind] = useState<AudioLibrarySection>(initialKind)

  useEffect(() => {
    setKind(initialKind)
  }, [initialKind])

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="shrink-0 border-b border-subtle px-3 py-2">
        <SegmentedControl<AudioLibrarySection>
          size="sm"
          variant="underline"
          aria-label={t("visualGallery.sounds")}
          value={kind}
          onChange={(next) => {
            setKind(next)
            openArtifact({ key: "sounds", kind: "sounds", section: next })
          }}
          options={[
            { value: "music", label: t("visualGallery.music") },
            { value: "voices", label: t("visualGallery.voices") },
            { value: "sounds", label: t("visualGallery.sounds") },
          ]}
        />
      </div>
      <Suspense
        fallback={
          <div className="flex flex-1 items-center justify-center p-6">
            <Spinner size={16} />
          </div>
        }
      >
        {kind === "sounds" ? (
          <SoundLabPanel />
        ) : kind === "music" ? (
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            <MusicLibraryPanel view="grid" />
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            <VoiceLibraryPanel view="grid" />
          </div>
        )}
      </Suspense>
    </div>
  )
}

function FrameArtifactView({
  snapshotId,
  title,
}: {
  snapshotId: string
  title?: string
}) {
  const { t } = useTranslation()
  const { projectId, citeMention, sendChatMessage } = useWorkbench()
  const imgRef = useRef<HTMLImageElement>(null)
  const [url, setUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [annotating, setAnnotating] = useState(false)
  const [region, setRegion] = useState<MediaRegionSelection | null>(null)
  const [draggingRegion, setDraggingRegion] = useState(false)
  const label = title?.trim() || t("mentions.types.proposal_frame")

  useEffect(() => {
    const controller = new AbortController()
    let objectUrl = ""
    setUrl(null)
    setFailed(false)
    setAnnotating(false)
    setRegion(null)
    const path = `/api/v1/chat/projects/${projectId}/style-frames/${snapshotId}`
    void apiFetch(path, { signal: controller.signal, toast: false })
      .then(async (res) => {
        if (!res.ok) throw new Error("Frame unavailable")
        const blob = await res.blob()
        if (controller.signal.aborted) return
        objectUrl = URL.createObjectURL(blob)
        setUrl(objectUrl)
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true)
      })
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [projectId, snapshotId])

  useEffect(() => {
    if (!annotating) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setAnnotating(false)
        setRegion(null)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [annotating])

  const handleCite = useCallback(() => {
    const ok = citeMention({
      type: "proposal_frame",
      id: snapshotId,
      label,
    })
    if (ok) toast.success(t("workbench.inspector.regionCited"))
  }, [citeMention, label, snapshotId, t])

  const handleCiteRegion = useCallback(
    (selected: MediaRegionSelection, note?: string) => {
      const ok = citeMention(
        {
          type: "proposal_frame",
          id: snapshotId,
          label: `${label} · ${formatRegionPixelTag(selected)}`,
          region: selected,
        },
        note,
      )
      if (ok) toast.success(t("workbench.inspector.regionCited"))
    },
    [citeMention, label, snapshotId, t],
  )

  const handleSendRegionDirect = useCallback(
    (selected: MediaRegionSelection, note: string) => {
      if (!sendChatMessage) return
      const mention: ChatMention = {
        type: "proposal_frame",
        id: snapshotId,
        label: `${label} · ${formatRegionPixelTag(selected)}`,
        region: selected,
      }
      sendChatMessage(`@${mention.label} ${note}`, [mention])
    },
    [label, sendChatMessage, snapshotId],
  )

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-subtle px-3.5 text-xs text-muted-foreground">
        <span className="truncate">{t("mentions.types.proposal_frame")}</span>
        <div className="flex shrink-0 items-center gap-1">
          {url ? (
            <Button
              size="sm"
              variant={annotating ? "primary" : "ghost"}
              icon={<Scan className="size-3.5" />}
              aria-label={t("workbench.player.live.annotate")}
              title={t("workbench.player.live.annotate")}
              aria-pressed={annotating}
              onClick={() => {
                setAnnotating((prev) => !prev)
                setRegion(null)
              }}
            >
              {t("workbench.player.live.annotateShort")}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            icon={<MessageSquarePlus className="size-3.5" />}
            onClick={handleCite}
          >
            {t("workbench.inspector.citeInChat")}
          </Button>
          {url ? (
            <a
              href={url}
              download={`${label}.png`}
              aria-label={t("workbench.player.download")}
              title={t("workbench.player.download")}
              className="ui-icbc"
              data-size="sm"
              data-variant="ghost"
            >
              <Download className="size-3.5" />
            </a>
          ) : null}
        </div>
      </div>

      <div
        className="relative flex min-h-0 flex-1 items-center justify-center p-4"
        style={{ containerType: "size" }}
      >
        {failed ? (
          <EmptyState
            bare
            icon={<ImageIcon className="size-5" />}
            title={t("chat.styleFrame.error")}
            text={label}
          />
        ) : url ? (
          <div className="relative flex max-h-full max-w-full items-center justify-center">
            <div className="relative flex max-h-full max-w-full items-center justify-center overflow-hidden rounded-lg border border-subtle bg-muted">
              <img
                ref={imgRef}
                src={url}
                alt={label}
                draggable={false}
                className="block max-h-[calc(100dvh-10rem)] max-w-full select-none object-contain"
              />
              <MediaRegionSelectionOverlay
                mediaRef={imgRef}
                allowDirectDrag
                hideDefaultControls
                onDraggingChange={setDraggingRegion}
                control={{
                  enabled: annotating,
                  value: region,
                  onChange: (next) => {
                    setRegion(next)
                    if (next) setAnnotating(true)
                  },
                  onReselect: () => setRegion(null),
                  onCancel: () => {
                    setRegion(null)
                    setAnnotating(false)
                  },
                  onDone: () => {},
                }}
              />
            </div>
            {region ? (
              <RegionNotePopover
                key={`${region.sourceRect.x}:${region.sourceRect.y}:${region.sourceRect.width}`}
                anchor={region.normalizedRect}
                metaLabel={`${Math.round(region.sourceRect.width)}×${Math.round(region.sourceRect.height)}`}
                onAddToComposer={(note) => {
                  handleCiteRegion(region, note || undefined)
                  setRegion(null)
                  setAnnotating(false)
                }}
                onSendDirect={
                  sendChatMessage
                    ? (note) => {
                        handleSendRegionDirect(region, note)
                        setRegion(null)
                        setAnnotating(false)
                      }
                    : undefined
                }
                onCancel={() => {
                  setRegion(null)
                  setAnnotating(false)
                }}
              />
            ) : null}
          </div>
        ) : (
          <Spinner size={24} label={t("common.loading")} />
        )}
        {url && annotating && !region ? (
          <AnnotateHintPill
            visible={!draggingRegion}
            label={t("chat.outputViewer.annotateHint")}
          />
        ) : null}
      </div>
    </div>
  )
}

function artifactTabIcon(artifact: WorkbenchArtifact, workbench?: WorkbenchData | null) {
  switch (artifact.kind) {
    case "movie":
      return <Film className="size-3.5 shrink-0" />
    case "markdown":
      return <FileText className="size-3.5 shrink-0" />
    case "asset": {
      const baseId = artifact.assetId.split("#shot:")[0]
      const asset = workbench?.assets.find((a) => a.id === baseId)
      if (asset) return assetKindIcon(classifyAsset(asset))
      return <ImageIcon className="size-3.5 shrink-0" />
    }
    case "frame":
      return <ImageIcon className="size-3.5 shrink-0" />
    case "skill":
      return <Sparkles className="size-3.5 shrink-0" />
    case "sounds":
      return <SlidersHorizontal className="size-3.5 shrink-0" />
    case "community":
      return <FileText className="size-3.5 shrink-0" />
  }
}

function useResolveArtifactLabel() {
  const { t } = useTranslation()
  const ctx = useOptionalWorkbench()
  const workbench = ctx?.workbench
  return useCallback(
    (artifact: WorkbenchArtifact): string => {
      if (artifact.kind === "movie") {
        const comp = workbench?.compositions.find(
          (c) => c.composition_id === artifact.compositionId,
        )
        return comp?.name?.trim() || artifact.title?.trim() || t("workbench.tabs.player")
      }
      if (artifact.title?.trim()) return artifact.title.trim()
      if (artifact.kind === "asset") {
        if (artifact.title) return artifact.title
        const baseId = artifact.assetId.split("#shot:")[0]
        const asset = workbench?.assets.find((a) => a.id === baseId)
        return asset?.title || t("workbench.chip.asset")
      }
      if (artifact.kind === "frame") {
        return artifact.title || t("mentions.types.proposal_frame")
      }
      if (artifact.kind === "skill") {
        const skill = workbench?.skills.find(
          (s) =>
            s.reference.kind === "external" &&
            s.reference.skill_version_id === artifact.skillVersionId,
        )
        return skill?.name || t("workbench.tabs.slots")
      }
      if (artifact.kind === "sounds") {
        return t("visualGallery.sounds")
      }
      if (artifact.kind === "community") {
        return artifact.title || t("automations.community.tabTitle")
      }
      return artifact.title
    },
    [workbench, t],
  )
}

export function WorkbenchTabStrip({ className }: { className?: string }) {
  const { t } = useTranslation()
  const ctx = useOptionalWorkbench()
  const resolveArtifactLabel = useResolveArtifactLabel()
  if (!ctx) return null
  const { openArtifacts, activeArtifact, activateArtifact, closeArtifact, workbench } = ctx
  if (openArtifacts.length === 0) return null

  return (
    <div className={cn("flex min-w-0 flex-1 items-center gap-1 py-1", className)}>
      <div
        role="tablist"
        aria-label={t("workbench.title")}
        className="flex min-w-0 items-center gap-1 overflow-x-auto no-scrollbar"
      >
        {openArtifacts.map((artifact) => {
          const selected = artifact.key === activeArtifact?.key
          const label = resolveArtifactLabel(artifact)
          return (
            <div
              key={artifact.key}
              className={cn(
                "group flex h-7 max-w-[180px] shrink-0 items-center gap-1 rounded-md border px-2 text-xs transition-colors",
                selected
                  ? "border-border/70 bg-[var(--panel,var(--card))] font-medium text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.05)]"
                  : "border-transparent text-muted-foreground hover:bg-accent/70 hover:text-foreground",
              )}
            >
              <button
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => activateArtifact(artifact.key)}
                title={label}
                className="flex min-w-0 items-center gap-1.5 focus-visible:outline-2 focus-visible:outline-ring"
              >
                {artifactTabIcon(artifact, workbench)}
                <span className="truncate">{label}</span>
              </button>
              <button
                type="button"
                aria-label={t("workbench.closeTab", { title: label })}
                onClick={(e) => {
                  e.stopPropagation()
                  closeArtifact(artifact.key)
                }}
                className="ml-0.5 rounded-sm p-0.5 text-muted-foreground opacity-60 transition-opacity hover:bg-accent hover:text-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring"
              >
                <X className="size-3" />
              </button>
            </div>
          )
        })}
        <button
          type="button"
          aria-label={t("workbench.newTab")}
          title={t("workbench.newTab")}
          aria-pressed={!activeArtifact}
          onClick={() => activateArtifact(null)}
          className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground aria-pressed:bg-accent aria-pressed:text-foreground"
        >
          <Plus className="size-3.5" />
        </button>
      </div>
    </div>
  )
}

function WorkbenchHome() {
  const { t } = useTranslation()
  const { workbench, documents, openArtifact } = useWorkbench()
  const [query, setQuery] = useState("")
  const [expanded, setExpanded] = useState(false)
  const search = query.trim().toLowerCase()
  type Entry = {
    label: string
    artifact: WorkbenchArtifact
    meta?: string
    icon?: ReactNode
    badge?: string
    frameId?: string
  }
  const movies: Entry[] = []
  const scripts: Entry[] = []
  const assets: Entry[] = []
  if (workbench) {
    for (const artifact of primaryMovies(workbench)) {
      const { composition, resolvedVersion } = resolveMovie(workbench, artifact)
      movies.push({
        artifact,
        label:
          composition?.name?.trim() ||
          t(artifact.compositionId ? "workbench.tabs.player" : "workbench.chip.output"),
        meta:
          resolvedVersion &&
          t("workbench.movieDuration", {
            seconds: Math.round(resolvedVersion.duration_seconds * 10) / 10,
          }),
        badge: t(artifact.outputId ? "workbench.playOutput" : "workbench.playPreview"),
      })
    }
  }

  const frames = new Set<string>()
  const revisions = Array.from(documents?.values() ?? [])
  for (const doc of revisions) {
    const artifact = { ...doc, key: `document:${doc.id}`, kind: "markdown" } as const
    scripts.push({
      label: doc.title,
      artifact,
      meta: doc.subtitle,
      badge: scripts.length ? "#" + (revisions.length - scripts.length) : t("workbench.home.latest"),
    })
    for (const frame of doc.frames ?? []) {
      if (frames.has(frame.snapshot_id)) continue
      frames.add(frame.snapshot_id)
      const frameTitle = frame.intent || doc.title
      assets.push({
        frameId: frame.snapshot_id,
        label: frameTitle,
        meta: t("mentions.types.proposal_frame"),
        icon: <ImageIcon className="size-3.5" />,
        artifact: {
          key: `frame:${frame.snapshot_id}`,
          kind: "frame",
          snapshotId: frame.snapshot_id,
          title: frameTitle,
          width: frame.width,
          height: frame.height,
        },
      })
    }
  }

  for (const asset of workbench?.assets ?? []) {
    const baseTitle = asset.title || t("workbench.chip.asset")
    const webShots = capturedWebShotsOf(asset)
    if (webShots.length > 0) {
      webShots.forEach((shot, idx) => {
        const shotAssetId = idx === 0 ? asset.id : `${asset.id}#shot:${shot.id}`
        const shotTitle =
          webShots.length === 1 ? baseTitle : `${baseTitle} · ${shot.label}`
        assets.push({
          label: shotTitle,
          icon: <ImageIcon className="size-3.5" />,
          artifact: {
            key: `asset:${shotAssetId}`,
            kind: "asset",
            assetId: shotAssetId,
            title: shotTitle,
          },
        })
      })
      continue
    }
    if (!isPreviewableAsset(asset)) continue
    const kind = classifyAsset(asset)
    assets.push({
      label: baseTitle,
      icon: assetKindIcon(kind),
      artifact: { key: `asset:${asset.id}`, kind: "asset", assetId: asset.id, title: baseTitle },
    })
  }

  const groups = [
    { title: t("workbench.home.movies"), items: movies },
    { title: t("workbench.home.scripts"), items: scripts },
    { title: t("workbench.home.assets"), items: assets },
  ].map((group) => ({
    ...group,
    matches: group.items.filter((item) => item.label.toLowerCase().includes(search)),
  }))

  const row =
    "flex min-w-0 items-center gap-2.5 rounded-md px-2 py-2 text-left text-[13px] hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
  const heading = "mb-1 flex items-center gap-2 px-2 text-xs font-medium text-muted-foreground"

  return (
    <div className="flex-1 space-y-5 overflow-y-auto p-4 thin-scroll">
      <TextField
        type="search"
        prefix={<Search className="size-4" />}
        placeholder={t("workbench.home.search")}
        aria-label={t("workbench.home.search")}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value)
          setExpanded(false)
        }}
      />
      {!search && (
        <section>
          <h2 className={heading}>{t("workbench.home.quick")}</h2>
          <div className="grid grid-cols-2 gap-1">
            {(["music", "voices"] as const).map((section) => (
              <button
                key={section}
                type="button"
                className={row}
                onClick={() => openArtifact({ key: "sounds", kind: "sounds", section })}
              >
                {section === "music" ? <Music2 className="size-4" /> : <Mic className="size-4" />}
                {t(`workbench.home.${section}`)}
              </button>
            ))}
          </div>
        </section>
      )}
      {groups.map(({ title, items, matches }) => (
        <section key={title}>
          <h2 className={heading}>
            {title}{" "}
            <span className="rounded bg-muted px-1.5 text-[11px] tabular-nums">
              {matches.length}
            </span>
          </h2>
          {(items === assets && !expanded ? matches.slice(0, 5) : matches).map(
            ({ label, artifact, meta, icon, badge, frameId }) => (
              <button
                key={frameId ?? artifact.key}
                type="button"
                title={label}
                className={cn(row, "w-full")}
                onClick={() => openArtifact(artifact)}
              >
                <span className="shrink-0 text-muted-foreground">
                  {icon ?? artifactTabIcon(artifact, workbench)}
                </span>
                <span className="min-w-0 flex-1 truncate">{label}</span>
                {meta && (
                  <span className="max-w-[40%] truncate text-xs text-muted-foreground">
                    {meta}
                  </span>
                )}
                {badge && <span className="text-xs text-muted-foreground">{badge}</span>}
              </button>
            ),
          )}
          {items === assets && matches.length > 5 && (
            <button
              type="button"
              aria-expanded={expanded}
              className="px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => setExpanded(!expanded)}
            >
              {t(expanded ? "workbench.home.collapse" : "workbench.home.expand")}
            </button>
          )}
        </section>
      ))}
      {groups.every((group) => !group.matches.length) && (
        <p className="px-2 text-xs leading-relaxed text-muted-foreground">
          {t(search ? "workbench.home.noResults" : "workbench.home.empty")}
        </p>
      )}
    </div>
  )
}

export function WorkbenchPane({
  containerRef,
  tabsInHeader = false,
}: {
  containerRef?: React.RefObject<HTMLElement | null>
  /** When true, desktop artifact tabs live in the outer gray StudioHeader bar above the pane. */
  tabsInHeader?: boolean
}) {
  const { t } = useTranslation()
  const mobile = useIsMobile()
  const prefersReducedMotion = useReducedMotion()
  const {
    isOpen,
    closeWorkbench,
    openArtifacts,
    activeArtifact,
    paneWidth: width,
    setPaneWidth: setWidth,
    paneExpanded,
    setPaneExpanded,
  } = useWorkbench()
  const resolveArtifactLabel = useResolveArtifactLabel()
  const [resizing, setResizing] = useState(false)
  const preExpandWidthRef = useRef<number | null>(null)
  const wasExpandedRef = useRef(false)
  const widthRef = useRef(width)
  widthRef.current = width

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(WIDTH_STORAGE_KEY)
      if (saved) {
        const parsed = Number.parseInt(saved, 10)
        if (Number.isFinite(parsed) && parsed >= MIN_WIDTH) {
          setWidth(parsed)
        }
      }
    } catch {
      // Ignore storage access errors
    }
  }, [setWidth])

  const clampWidth = useCallback(
    (next: number, expanded = paneExpanded) => {
      const parentWidth = containerRef?.current?.clientWidth || window.innerWidth
      const minChatWidth = 340
      const maxWidth = expanded
        ? Math.max(MIN_WIDTH, Math.min(parentWidth - minChatWidth, Math.floor(parentWidth * 0.76)))
        : Math.max(MIN_WIDTH, Math.floor(parentWidth * 0.56))
      return Math.min(maxWidth, Math.max(MIN_WIDTH, Math.round(next)))
    },
    [containerRef, paneExpanded],
  )

  // Collapse back when navigating away from a movie tab.
  useEffect(() => {
    if (paneExpanded && activeArtifact?.kind !== "movie") {
      setPaneExpanded(false)
    }
  }, [paneExpanded, activeArtifact?.kind, setPaneExpanded])

  // Auto-push left chat column aside & collapse left sidebar when timeline expands; slide both back on collapse.
  useEffect(() => {
    if (mobile) {
      wasExpandedRef.current = paneExpanded
      return
    }
    if (paneExpanded && !wasExpandedRef.current) {
      preExpandWidthRef.current = widthRef.current
      window.dispatchEvent(
        new CustomEvent("repurposer:workbench-expanded", { detail: { expanded: true } }),
      )
      const parentWidth = containerRef?.current?.clientWidth || window.innerWidth
      const target = Math.min(parentWidth - 388, Math.round(parentWidth * 0.68))
      if (target > widthRef.current) {
        setWidth(clampWidth(target, true))
      }
    } else if (!paneExpanded && wasExpandedRef.current) {
      window.dispatchEvent(
        new CustomEvent("repurposer:workbench-expanded", { detail: { expanded: false } }),
      )
      const restore = preExpandWidthRef.current
      preExpandWidthRef.current = null
      if (restore !== null) {
        setWidth(clampWidth(restore, false))
      }
    }
    wasExpandedRef.current = paneExpanded
  }, [paneExpanded, mobile, containerRef, clampWidth, setWidth])

  const onResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    const handle = event.currentTarget
    handle.setPointerCapture?.(event.pointerId)
    const startX = event.clientX
    const startWidth = width
    setResizing(true)

    const onMove = (e: PointerEvent) => {
      const delta = startX - e.clientX
      setWidth(clampWidth(startWidth + delta))
    }
    const onUp = (e: PointerEvent) => {
      const delta = startX - e.clientX
      const finalWidth = clampWidth(startWidth + delta)
      setWidth(finalWidth)
      setResizing(false)
      if (handle.hasPointerCapture?.(event.pointerId)) {
        handle.releasePointerCapture(event.pointerId)
      }
      if (!paneExpanded) {
        try {
          window.localStorage.setItem(WIDTH_STORAGE_KEY, String(finalWidth))
        } catch {
          // Ignore storage errors
        }
      }
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
      window.removeEventListener("pointercancel", onUp)
    }
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onUp)
    window.addEventListener("pointercancel", onUp)
  }

  const paneContent = (
    <div className="flex h-full min-h-0 flex-col bg-transparent">
      {mobile || (!tabsInHeader && openArtifacts.length > 0) ? (
        <div className="flex h-11 shrink-0 items-center gap-1.5 border-b border-subtle px-2.5">
          <WorkbenchTabStrip />
          {mobile ? (
            <IconButton
              size="sm"
              variant="ghost"
              icon={<X className="size-4" />}
              label={t("workbench.close")}
              onClick={closeWorkbench}
              className="ml-auto shrink-0"
            />
          ) : null}
        </div>
      ) : null}

      {/* Focused Single-Artifact Stage */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden" role="tabpanel">
        {!activeArtifact ? (
          <WorkbenchHome />
        ) : activeArtifact.kind === "movie" ? (
          <MovieArtifactView
            key={activeArtifact.versionId ?? activeArtifact.key}
            artifact={activeArtifact}
          />
        ) : activeArtifact.kind === "markdown" ? (
          <MarkdownArtifactView
            key={activeArtifact.id}
            id={activeArtifact.id}
            title={activeArtifact.title}
            subtitle={activeArtifact.subtitle}
            content={activeArtifact.content}
            frames={activeArtifact.frames}
          />
        ) : activeArtifact.kind === "asset" ? (
          <UniversalAssetView assetId={activeArtifact.assetId} />
        ) : activeArtifact.kind === "frame" ? (
          <FrameArtifactView
            key={activeArtifact.snapshotId}
            snapshotId={activeArtifact.snapshotId}
            title={activeArtifact.title}
          />
        ) : activeArtifact.kind === "skill" ? (
          <SkillArtifactView skillVersionId={activeArtifact.skillVersionId} />
        ) : activeArtifact.kind === "community" ? (
          <CommunityLeadsPane
            key={activeArtifact.runId}
            runId={activeArtifact.runId}
            taskId={activeArtifact.taskId}
            platform={activeArtifact.platform}
            needsLoginPlatform={activeArtifact.needsLoginPlatform}
          />
        ) : (
          <AudioLibraryView initialKind={activeArtifact.section} />
        )}
      </div>
    </div>
  )

  if (mobile) {
    return (
      <Dialog
        open={isOpen}
        onOpenChange={(next) => {
          if (!next) closeWorkbench()
        }}
        title={activeArtifact ? resolveArtifactLabel(activeArtifact) : t("workbench.title")}
        closeLabel={t("workbench.close")}
        fullscreen
      >
        <div className="flex h-dvh w-full flex-col overflow-hidden bg-background">
          {paneContent}
        </div>
      </Dialog>
    )
  }

  return (
    <AnimatePresence initial={false}>
      {isOpen ? (
        <motion.aside
          key="studio-workbench-pane"
          data-slot="workbench-pane"
          aria-label={t("workbench.title")}
          initial={prefersReducedMotion ? { opacity: 1 } : { width: 0, opacity: 0 }}
          animate={{ width, opacity: 1 }}
          exit={prefersReducedMotion ? { opacity: 0 } : { width: 0, opacity: 0 }}
          transition={
            resizing || prefersReducedMotion
              ? { duration: 0 }
              : { duration: 0.42, ease: [0.22, 1, 0.36, 1] }
          }
          style={resizing ? { width } : undefined}
          className="ui-as-panel relative flex min-h-0 shrink-0 flex-col overflow-hidden"
        >
          {/* Left-edge drag-resize handle */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t("workbench.resizeHandle")}
            onPointerDown={onResizePointerDown}
            className={cn(
              "absolute inset-y-0 left-0 z-20 w-1.5 cursor-col-resize transition-colors",
              resizing ? "bg-foreground/20" : "hover:bg-foreground/15",
            )}
          />
          <div className="flex h-full min-h-0 w-full flex-col" style={{ minWidth: MIN_WIDTH }}>
            {paneContent}
          </div>
        </motion.aside>
      ) : null}
    </AnimatePresence>
  )
}
