// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  buildDirectorCraftCues,
  buildTimelineTargetMention,
  extractSemanticTimeline,
  extractSnippetForRange,
  isMachineId,
  isMeaningfulMusicRole,
  sampleMomentTelemetry,
  type RawStoryboardRead,
} from "@/lib/semanticTimeline"
import { findActiveWordIndex, RhythmXRayStrip, SemanticTimelineDrawer } from "./SemanticTimelineDrawer"

let mockMobile = false

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
}

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params?.time
        ? `${key}:${String(params.time)}`
        : params?.number != null
          ? `${key}:${String(params.number)}`
          : key,
  }),
}))

vi.mock("@/hooks/use-mobile", () => ({
  useIsMobile: () => mockMobile,
}))

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}))

const sampleStoryboard: RawStoryboardRead = {
  storyboard: {
    duration_seconds: 12,
    music: { title: "Cinema Pulse", bpm: 120, duration_seconds: 12 },
    scenes: [
      {
        scene_id: "sc-1",
        number: 1,
        label: "飙升之后的低谷",
        intent: "情绪反转与多巴胺曲线",
        narration: "越渴越喝越喝越渴",
        range_seconds: { start: 0, end: 6 },
        clips: [
          {
            clip_id: "clip-base-video",
            object_id: "talking-head-1",
            object_kind: "video",
            track_role: "video",
            label: "口播主画面",
            range_seconds: { start: 0, end: 12 },
          },
          {
            clip_id: "clip-curve",
            object_id: "dopamine-curve",
            object_kind: "program",
            track_role: "graphics",
            label: "多巴胺曲线",
            range_seconds: { start: 1.5, end: 5.2 },
            animations: [
              {
                animation_id: "anim-scale",
                property: "scale",
                keyframes: [
                  { at_seconds: 2.4, at_frame: 72, value: 1.18, easing: "spring" },
                ],
              },
            ],
          },
          {
            clip_id: "sfx-rise",
            object_id: "riser-1",
            object_kind: "audio",
            track_role: "effect",
            label: "心跳低频撞击",
            range_seconds: { start: 2.4, end: 3.1 },
          },
        ],
      },
      {
        scene_id: "sc-2",
        number: 2,
        label: "留白收束",
        intent: "安静定格",
        narration: "留白才高级",
        range_seconds: { start: 6, end: 12 },
        clips: [],
      },
    ],
  },
  words: [
    { text: "越渴", start: 1.5, end: 2.1, clip_id: "voice-1", cue_id: "cue-1" },
    { text: "越喝", start: 2.1, end: 2.7, clip_id: "voice-1", cue_id: "cue-1" },
    { text: "越喝", start: 2.7, end: 3.3, clip_id: "voice-1", cue_id: "cue-1" },
    { text: "越渴", start: 3.3, end: 3.9, clip_id: "voice-1", cue_id: "cue-1" },
    { text: "留白", start: 7.0, end: 7.8, clip_id: "voice-1", cue_id: "cue-2" },
  ],
  waveforms: {
    "music-snap-1": {
      step_s: 0.5,
      rms: [0.2, 0.25, 0.35, 0.55, 0.9, 0.95, 0.7, 0.6, 0.4, 0.3, 0.2, 0.15, 0.1, 0.1, 0.2, 0.25, 0.2, 0.18, 0.15, 0.12, 0.1, 0.08, 0.06, 0.05],
    },
  },
  music_arc: {
    snapshot_id: "music-snap-1",
    title: "Cinema Pulse",
    bpm: 120,
    stems_available: true,
    start_s: 0,
    end_s: 12,
    source_in_s: 0,
    sections: [
      { start_s: 0, end_s: 2, role: "sparse_intro", drums: 0, bass: 0.2, melodic: 0.8 },
      { start_s: 2, end_s: 6, role: "climax", drums: 1.05, bass: 1.05, melodic: 1.05 },
      { start_s: 6, end_s: 12, role: "resolve", drums: 0, bass: 0.15, melodic: 0.78 },
    ],
    beats: [0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0],
    vacuum_windows: [{ start_s: 5.5, end_s: 6.2, mode: "hard_stop_keep_tail" }],
  },
}

beforeEach(() => {
  mockMobile = false
})

afterEach(cleanup)

describe("Human-Readable Script-as-Timeline & Ultra-Slim X-Ray Strip", () => {
  it("extracts restrained script events (skipping base talking-head video), accent ticks, and unified moment snapshot", () => {
    const timeline = extractSemanticTimeline(sampleStoryboard, 12)
    expect(timeline.duration).toBe(12)
    expect(timeline.hasTranscript).toBe(true)
    expect(timeline.scenes).toHaveLength(2)
    expect(timeline.words).toHaveLength(5)
    // Full-duration base talking-head video is NOT tagged; only motion card + vacuum pause earn restrained inline tags.
    expect(timeline.scriptEvents.map((e) => e.kind)).toEqual(["motion", "vacuum"])
    expect(timeline.scriptEvents[0].label).toBe("多巴胺曲线")
    expect(timeline.accentTicks.length).toBeGreaterThanOrEqual(2)
    expect(timeline.energyCurve.length).toBeGreaterThan(20)
    expect(extractSnippetForRange(timeline.words, 1.4, 3.9)).toBe("越渴越喝越喝越渴")

    // Unified range mention packs rich multi-modal context silently into quote.
    const rangeMention = buildTimelineTargetMention(
      { kind: "range", start: 1.5, end: 3.9 },
      { targetId: "out-1", movieLabel: "旗舰片", timeline },
    )
    expect(rangeMention.mention.label).toContain("越渴越喝越喝越渴")
    expect(rangeMention.mention.quote).toContain("scenes=sc-1")
    expect(rangeMention.mention.quote).toContain("clips=")
    expect(rangeMention.mention.quote).toContain("clip-curve(program)")
    expect(rangeMention.mention.quote).toContain("music_act=")
    expect(rangeMention.mention.quote).toContain("energy=")
  })

  it("removes Premiere cosplay (no staircase motion lane, ◆ keyframes, VU meter, or Active Craft tab) and opens unified popover immediately", () => {
    const timeline = extractSemanticTimeline(sampleStoryboard, 12)
    const onSeek = vi.fn()
    const onCiteTarget = vi.fn(() => true)
    const onSendTargetDirect = vi.fn(() => true)

    const { container } = render(
      <SemanticTimelineDrawer
        data={timeline}
        currentSeconds={2.4}
        playing={false}
        layout="vertical-split"
        onSeek={onSeek}
        onPlay={vi.fn()}
        onPause={vi.fn()}
        onCiteTarget={onCiteTarget}
        onSendTargetDirect={onSendTargetDirect}
      />,
    )

    // Core Unified Opus Clip Script Canvas + 3-Layer Pure AffectUI Director's Choreography Score (动效 / 画面 / 声景).
    expect(container.querySelector('[data-slot="human-script-panel"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="script-continuous-canvas"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="script-word-pill"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="script-scene-card"]')).toBeNull()
    expect(container.querySelector('[data-slot="script-word-timestamp"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="rhythm-xray-strip"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="choreography-readout"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="mastering-console"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="mastering-level-meter"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="daw-stem-telemetry"]')).toBeTruthy()
    // Named visual craft / motion cue lane replaces mute unlabeled bars; empty caption gray boxes are eliminated.
    expect(container.querySelector('[data-slot="timeline-lane-craft"]')).toBeTruthy()
    const craftChip = container.querySelector<HTMLButtonElement>('[data-slot="craft-cue-chip"]')
    expect(craftChip).toBeTruthy()
    expect(craftChip?.getAttribute("title")).toContain("多巴胺曲线")
    expect(container.querySelector('[data-slot="timeline-lane-story"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="timeline-lane-soundscape"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="voice-cadence-bars"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="emotion-energy-curve"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="timeline-vacuum"]')).toBeTruthy()
    expect(container.querySelectorAll('[data-slot="timeline-accent-tick"]').length).toBeGreaterThan(0)
    // Zero empty caption boxes, zero split 3-row NLE audio cosplay, zero minimap/zoom clutter!
    expect(container.querySelector('[data-slot="timeline-lane-v3"]')).toBeNull()
    expect(container.querySelector('[data-slot="timeline-lane-voice"]')).toBeNull()
    expect(container.querySelector('[data-slot="timeline-lane-sfx"]')).toBeNull()
    expect(container.querySelector('[data-slot="timeline-lane-words"]')).toBeNull()
    expect(container.querySelector('[data-slot="timeline-overview-minimap"]')).toBeNull()
    expect(screen.queryByRole("button", { name: "workbench.timeline.zoomToggleZoom" })).toBeNull()
    expect(screen.queryByRole("button", { name: "workbench.timeline.zoomToggleFit" })).toBeNull()
    // Raw low/medium/high energy bins AND machine act_N IDs are suppressed from text clutter; real musical form roles stay.
    expect(isMeaningfulMusicRole("medium")).toBe(false)
    expect(isMeaningfulMusicRole("low")).toBe(false)
    expect(isMeaningfulMusicRole("act_1")).toBe(false)
    expect(isMeaningfulMusicRole("act_2")).toBe(false)
    expect(isMeaningfulMusicRole("section_3")).toBe(false)
    expect(isMeaningfulMusicRole("climax")).toBe(true)

    // Truthful telemetry: climax [2, 6] has high drums & nearby SFX, vacuum [5.5, 6.2] zeros stems cleanly, resolve [6, 12] has 0 drums.
    const atClimax = sampleMomentTelemetry(timeline, 2.5)
    expect(atClimax.inVacuum).toBe(false)
    expect(atClimax.stems?.drums).toBeGreaterThan(0.8)
    expect(atClimax.activeMotionCount).toBeGreaterThan(0)
    expect(atClimax.nearbySfx?.label).toBe("心跳低频撞击")
    const atVacuum = sampleMomentTelemetry(timeline, 5.8)
    expect(atVacuum.inVacuum).toBe(true)
    expect(atVacuum.stems?.drums).toBe(0)
    expect(atVacuum.stems?.bass).toBe(0)
    const atResolve = sampleMomentTelemetry(timeline, 7.0)
    expect(atResolve.inVacuum).toBe(false)
    expect(atResolve.stems?.drums).toBe(0)

    // Zero NLE cosplay / inline script badge noise / scene annotate button clutter.
    expect(container.querySelector('[data-slot="timeline-lane-motion"]')).toBeNull()
    expect(container.querySelector('[data-slot="timeline-keyframe"]')).toBeNull()
    expect(container.querySelector('[data-slot="timeline-vu-meter"]')).toBeNull()
    expect(container.querySelector('[data-slot="script-event-badge"]')).toBeNull()
    expect(screen.queryByRole("meter")).toBeNull()
    expect(screen.queryByText("workbench.timeline.craftTab")).toBeNull()
    expect(screen.queryByText("workbench.timeline.annotateThis")).toBeNull()
    expect(screen.queryByRole("button", { name: "workbench.timeline.selectSegment" })).toBeNull()

    // Exact touching word boundaries ("画" [1.5, 2.1] -> "画，" [2.1, 2.7]) NEVER highlight the previous word!
    expect(findActiveWordIndex(timeline.words, 2.1)).toBe(1)
    expect(findActiveWordIndex(timeline.words, 2.105)).toBe(1)
    expect(findActiveWordIndex(timeline.words, 2.7)).toBe(2)

    // Single-click ordinary word = optimistic zero-flicker lock + pure seek slightly inside word (never pops annotation dialog or slips backward).
    const wordButtons = screen.getAllByRole("button", { name: "越喝" })
    fireEvent.click(wordButtons[1])
    expect(onSeek).toHaveBeenCalledWith(2.705)
    expect(wordButtons[1].getAttribute("data-active")).toBe("true")
    expect(screen.queryByRole("dialog")).toBeNull()

    // Double-click a named Craft Cue capsule = immediately opens unified popover targeting that exact clip!
    fireEvent.doubleClick(craftChip!)
    const craftInput = screen.getByLabelText("workbench.timeline.notePlaceholder")
    fireEvent.change(craftInput, { target: { value: "曲线入场晚半拍" } })
    fireEvent.keyDown(craftInput, { key: "Enter" })
    expect(onCiteTarget).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "clip",
        displayLabel: "多巴胺曲线",
      }),
      "曲线入场晚半拍",
    )

    // Double-click a Story chapter on the filmstrip = immediately opens unified popover with Voice Mic & preview loop -> ⌘↵ direct send.
    const chapterEl = screen.getByTitle(/飙升之后的低谷/)
    fireEvent.doubleClick(chapterEl)
    const rangeInput = screen.getByLabelText("workbench.timeline.notePlaceholder")
    expect(screen.getByRole("button", { name: "voiceRecorder.dictate" })).toBeTruthy()
    expect(screen.getByRole("button", { name: "workbench.timeline.previewRange" })).toBeTruthy()
    fireEvent.change(rangeInput, { target: { value: "这段情绪太干了，加鼓点" } })
    fireEvent.keyDown(rangeInput, { key: "Enter", metaKey: true })
    expect(onSendTargetDirect).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "range", start: 0, end: 6 }),
      "这段情绪太干了，加鼓点",
    )
  })

  it("supports mobile compact X-Ray strip + 2-tap touch phrase selection into bottom-sheet Note Popover", () => {
    mockMobile = true
    const timeline = extractSemanticTimeline(sampleStoryboard, 12)
    const onSeek = vi.fn()
    const onCiteTarget = vi.fn(() => true)

    const { container } = render(
      <SemanticTimelineDrawer
        data={timeline}
        currentSeconds={2.1}
        playing={false}
        layout="mobile"
        onSeek={onSeek}
        onPlay={vi.fn()}
        onPause={vi.fn()}
        onCiteTarget={onCiteTarget}
      />,
    )

    // Mobile renders compact X-Ray strip + touch-friendly script (NO Active Moment debug tab).
    expect(container.querySelector('[data-slot="rhythm-xray-strip"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="human-script-panel"]')).toBeTruthy()
    expect(screen.queryByText("workbench.timeline.momentTab")).toBeNull()

    // Tap Select Phrase -> tap start word -> tap end word -> immediately opens unified popover.
    fireEvent.click(screen.getByRole("button", { name: "workbench.timeline.selectPhrase" }))
    fireEvent.click(screen.getAllByRole("button", { name: "越渴" })[0])
    fireEvent.click(screen.getAllByRole("button", { name: "越喝" })[1])

    const input = screen.getByLabelText("workbench.timeline.notePlaceholder")
    fireEvent.change(input, { target: { value: "这句停顿半拍再顶出来" } })
    fireEvent.keyDown(input, { key: "Enter" })
    expect(onCiteTarget).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "range",
        start: 1.5,
        end: 3.3,
        snippet: "越渴越喝越喝",
      }),
      "这句停顿半拍再顶出来",
    )
  })

  it("hides script panel on pure-visual videos without narration and strips raw machine IDs", () => {
    expect(isMachineId("obj_seq_b56a034f11ce")).toBe(true)
    expect(isMachineId("多巴胺曲线")).toBe(false)

    const visualOnlyRaw: RawStoryboardRead = {
      storyboard: {
        duration_seconds: 10,
        scenes: [
          {
            scene_id: "s1",
            number: 1,
            label: "产品展示",
            range_seconds: { start: 0, end: 10 },
            clips: [
              {
                clip_id: "clip_abc123",
                object_id: "obj_seq_b56a034f11ce",
                object_kind: "program",
                track_role: "graphics",
                label: "obj_seq_b56a034f11ce",
                range_seconds: { start: 1, end: 6 },
              },
            ],
          },
        ],
      },
      music_arc: {
        sections: [{ start_s: 0, end_s: 10, role: "groove" }],
      },
    }

    const timeline = extractSemanticTimeline(visualOnlyRaw, 10)
    expect(timeline.hasTranscript).toBe(false)
    expect(timeline.scriptEvents[0].label).toBe("")
    expect(timeline.motionSpans).toHaveLength(1)

    // Stretched Cinema Deck renders 4-stem DAW telemetry, multi-frame filmstrip contact sheet, and lane-aware AI hover insight card.
    const { container: stretchContainer } = render(
      <RhythmXRayStrip
        data={timeline}
        currentSeconds={2.5}
        playing
        stretch
        sceneThumbs={{ s1: "data:image/jpeg;base64,AAAA" }}
        stripFrames={[
          { time: 1.5, url: "data:image/jpeg;base64,FRAME1" },
          { time: 4.5, url: "data:image/jpeg;base64,FRAME2" },
          { time: 7.5, url: "data:image/jpeg;base64,FRAME3" },
        ]}
        hoverThumb="data:image/jpeg;base64,BBBB"
        selectedRange={null}
        onSelectedRangeChange={vi.fn()}
        onSeek={vi.fn()}
        onPause={vi.fn()}
        onOpenAnnotation={vi.fn()}
      />,
    )
    expect(stretchContainer.querySelector('[data-slot="daw-stem-telemetry"]')).toBeTruthy()
    expect(stretchContainer.querySelectorAll('[data-slot="scene-filmstrip-thumb"]').length).toBeGreaterThanOrEqual(2)
    const rail = stretchContainer.querySelector<HTMLElement>('[data-slot="semantic-timeline-rail"]')!
    vi.spyOn(rail, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 500, 120))
    const soundLane = stretchContainer.querySelector<HTMLElement>('[data-slot="timeline-lane-soundscape"]')!
    fireEvent.pointerEnter(soundLane)
    fireEvent.pointerMove(rail, { pointerType: "mouse", clientX: 250 })
    const peek = stretchContainer.querySelector('[data-slot="timeline-hover-peek"]')
    expect(peek).toBeTruthy()
    expect(peek?.getAttribute("data-hover-lane")).toBe("soundscape")

    const { container } = render(
      <SemanticTimelineDrawer
        data={timeline}
        currentSeconds={2.5}
        playing={false}
        onSeek={vi.fn()}
        onPlay={vi.fn()}
        onPause={vi.fn()}
        onCiteTarget={vi.fn(() => true)}
      />,
    )

    expect(container.querySelector('[data-slot="human-script-panel"]')).toBeNull()
    expect(container.querySelector('[data-slot="rhythm-xray-strip"]')).toBeTruthy()
    expect(container.textContent).not.toContain("obj_seq_b56a034f11ce")
  })

  it("never pollutes the Craft lane with base sequence video shots or raw act_N music IDs on multi-shot montages", () => {
    const montageRaw: RawStoryboardRead = {
      storyboard: {
        duration_seconds: 30,
        scenes: [
          {
            scene_id: "s1",
            number: 1,
            range_seconds: { start: 0, end: 10 },
            clips: [
              { clip_id: "v1", object_id: "o1", object_kind: "video", track_role: "video", range_seconds: { start: 0, end: 5 } },
              { clip_id: "v2", object_id: "o2", object_kind: "video", track_role: "video", range_seconds: { start: 5, end: 10 } },
              { clip_id: "p1", object_id: "op1", object_kind: "program", track_role: "graphics", label: "Opening Title", range_seconds: { start: 0, end: 4 } },
            ],
          },
          {
            scene_id: "s2",
            number: 2,
            range_seconds: { start: 10, end: 30 },
            clips: [
              { clip_id: "v3", object_id: "o3", object_kind: "video", track_role: "video", range_seconds: { start: 10, end: 20 } },
              { clip_id: "v4", object_id: "o4", object_kind: "video", track_role: "video", range_seconds: { start: 20, end: 30 } },
              { clip_id: "adj1", object_id: "oadj1", object_kind: "adjustment", track_role: "adjustment", range_seconds: { start: 20, end: 25 } },
              { clip_id: "p2", object_id: "op2", object_kind: "program", track_role: "graphics", label: "Closing Lockup", range_seconds: { start: 25, end: 30 } },
            ],
          },
        ],
      },
      music_arc: {
        sections: [
          { start_s: 0, end_s: 15, role: "act_1" },
          { start_s: 15, end_s: 30, role: "act_2" },
        ],
      },
    }

    const timeline = extractSemanticTimeline(montageRaw, 30)
    const craft = buildDirectorCraftCues(timeline)
    // Only the 3 real craft layers (Opening Title, Adjustment color grade, Closing Lockup) appear — zero base video shots!
    expect(craft.cues.map((c) => c.kind)).toEqual(["motion", "grade", "motion"])
    expect(craft.cues.map((c) => c.label)).toEqual(["Opening Title", "", "Closing Lockup"])
    expect(craft.rowCount).toBe(1)

    const { container } = render(
      <RhythmXRayStrip
        data={timeline}
        currentSeconds={9}
        playing={false}
        stretch
        selectedRange={null}
        onSelectedRangeChange={vi.fn()}
        onSeek={vi.fn()}
        onPause={vi.fn()}
        onOpenAnnotation={vi.fn()}
      />,
    )
    expect(container.querySelectorAll('[data-slot="craft-cue-chip"]')).toHaveLength(3)
    expect(container.textContent).not.toContain("act_1")
    expect(container.textContent).not.toContain("act_2")
  })
})
