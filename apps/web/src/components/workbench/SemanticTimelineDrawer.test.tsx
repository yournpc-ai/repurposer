// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  buildTimelineTargetMention,
  extractSemanticTimeline,
  extractSnippetForRange,
  isMachineId,
  isMeaningfulMusicRole,
  sampleMomentTelemetry,
  type RawStoryboardRead,
} from "@/lib/semanticTimeline"
import {
  findActiveWordIndex,
  RhythmXRayStrip,
  SemanticTimelineDrawer,
  VisualBeatSheetPanel,
} from "./SemanticTimelineDrawer"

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
    i18n: { language: "zh-CN" },
    t: (key: string, params?: Record<string, unknown>) =>
      params?.time
        ? `${key}:${String(params.time)}`
        : params?.number != null
          ? `${key}:${String(params.number)}`
          : params?.title
            ? `${key}:${String(params.title)}`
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
    { text: "越喝", start: 2.7, end: 3.3, clip_id: "voice-1", cue_id: "cue-1", emphasis: true },
    { text: "越渴", start: 3.3, end: 3.9, clip_id: "voice-1", cue_id: "cue-1", emphasis: true },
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
      { start_s: 0, end_s: 2, role: "sparse_intro", stem_shift: "vocal_pocket", drums: 0, bass: 0.2, melodic: 0.8 },
      { start_s: 2, end_s: 6, role: "climax", stem_shift: "climax_full", drums: 1.05, bass: 1.05, melodic: 1.05 },
      { start_s: 6, end_s: 12, role: "resolve", stem_shift: "drums_drop", drums: 0, bass: 0.15, melodic: 0.78 },
    ],
    beats: [0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0],
    vacuum_windows: [{ start_s: 5.5, end_s: 6.2, mode: "hard_stop_keep_tail" }],
  },
  director_score: {
    rhythm_axis: "先压后放：中段留白反转后推满鼓点",
    style_anchor: "孔版蓝图拼贴 · 暖纸底",
    visual_look: {
      look_id: "risograph-zine",
      title: "Risograph Zine Collage",
      title_zh: "孔版蓝图拼贴",
      medium: "mixed_collage",
      polarity: "warm",
      swatches: ["#F3EDE0", "#1D1B18", "#2151B5"],
      optics_summary: "editorial_mono · warm_paper",
      motion_damping: "Stepped editorial paper settles",
      invariants: ["Preserve >=35% warm paper breathing room"],
    },
    beats: [
      {
        scene_id: "sc-1",
        number: 1,
        start_s: 0,
        end_s: 6,
        title: "金句反转与多巴胺曲线",
        story_role: "climax",
        emotion_energy: 9,
        staging_mode: "high_impact",
        rationale: "读到金句时左侧曲线弹簧弹入，同步鼓点推满",
        sub_beats: [
          { id: "pb:1", at_s: 1.5, end_s: 5.2, label: "多巴胺曲线弹簧弹入", kind: "motion", clip_id: "clip-curve" },
          { id: "cam:1", at_s: 2.2, end_s: 3.8, label: "1.00×→1.14×", kind: "camera", detail: "zoom_in" },
        ],
        sound_cue: { stem_shift: "climax_full", drums: 1.0, bass: 1.0, melodic: 1.0 },
      },
      {
        scene_id: "sc-2",
        number: 2,
        start_s: 6,
        end_s: 12,
        title: "留白收束",
        story_role: "outro",
        emotion_energy: 3,
        staging_mode: "quiet_breath",
        rationale: "撤掉所有浮卡，只留安静眼神与旋律尾音",
        sub_beats: [],
        sound_cue: { stem_shift: "drums_drop", drums: 0, bass: 0.15, melodic: 0.78 },
      },
    ],
  },
}

beforeEach(() => {
  mockMobile = false
})

afterEach(cleanup)

describe("Dual-Plane Director's Score (Bipolar Horizon + Live Choreography Lens + Script)", () => {
  it("extracts director_score, planned energy curve, 4-stem bands, emphasis words, and rich multi-modal mention snapshot", () => {
    const timeline = extractSemanticTimeline(sampleStoryboard, 12)
    expect(timeline.duration).toBe(12)
    expect(timeline.hasTranscript).toBe(true)
    expect(timeline.rhythmAxis).toContain("留白反转")
    expect(timeline.visualLook?.lookId).toBe("risograph-zine")
    expect(timeline.directorBeats).toHaveLength(2)
    expect(timeline.plannedEnergyCurve.length).toBeGreaterThan(20)
    expect(timeline.stemBands).toHaveLength(3)
    expect(timeline.words.filter((w) => w.emphasis).map((w) => w.text)).toEqual(["越喝", "越渴"])
    expect(extractSnippetForRange(timeline.words, 1.4, 3.9)).toBe("越渴越喝越喝越渴")

    const rangeMention = buildTimelineTargetMention(
      { kind: "range", start: 1.5, end: 3.9 },
      { targetId: "out-1", movieLabel: "旗舰片", timeline },
    )
    expect(rangeMention.mention.label).toContain("越渴越喝越喝越渴")
    expect(rangeMention.mention.quote).toContain("scenes=sc-1")
    expect(rangeMention.mention.quote).toContain("story_role=climax")
    expect(rangeMention.mention.quote).toContain("planned_energy=9/10")
    expect(rangeMention.mention.quote).toContain("look=risograph-zine")
  })

  it("replaces truncated NLE tracks & fake dB meter with Bipolar Horizon + Playhead-Locked Choreography Lens", () => {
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

    // Pinned Live Choreography Lens shows untruncated beat rationale, sub-beats, soundscape, and Visual Look swatch anchor.
    expect(container.querySelector('[data-slot="live-choreography-lens"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="lens-rationale"]')?.textContent).toContain("左侧曲线弹簧弹入")
    expect(container.querySelector('[data-slot="lens-emotion-energy"]')?.textContent).toBe("9/10")
    const lookAnchor = container.querySelector<HTMLButtonElement>('[data-slot="lens-visual-look-anchor"]')
    expect(lookAnchor?.textContent).toContain("孔版蓝图拼贴")

    // Script preserves emphasized golden-quote words & inline vacuum breath marker.
    expect(container.querySelectorAll('[data-emphasis="true"]')).toHaveLength(2)
    expect(container.querySelector('[data-slot="script-vacuum-breath"]')).toBeTruthy()

    // Macro Horizon renders Full-Height Emotion Arc + Planned Dashed Arc + Sync Constellation + Filmstrip + 3-Bus Mix Dock.
    expect(container.querySelector('[data-slot="bipolar-emotion-horizon"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="emotion-energy-curve"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="planned-emotion-curve"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="voice-cadence-bars"]')).toBeNull()
    expect(container.querySelector('[data-slot="audio-mix-dock"]')).toBeTruthy()
    expect(container.querySelectorAll('[data-slot="mix-meter-column"]')).toHaveLength(3)
    expect(container.querySelector('[data-slot="daw-stem-barcode"]')).toBeNull()
    expect(container.querySelector('[data-slot="choreography-constellation"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="timeline-lane-story"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="timeline-vacuum"]')).toBeTruthy()

    // Abolished NLE cosplay: ZERO horizontal truncated `动效` text track, ZERO fake stereo dB meter, ZERO static DAW faders!
    expect(container.querySelector('[data-slot="timeline-lane-craft"]')).toBeNull()
    expect(container.querySelector('[data-slot="mastering-level-meter"]')).toBeNull()
    expect(container.querySelector('[data-slot="daw-stem-telemetry"]')).toBeNull()
    expect(screen.queryByRole("meter")).toBeNull()

    // Music role filter still suppresses machine IDs & raw energy bins.
    expect(isMeaningfulMusicRole("medium")).toBe(false)
    expect(isMeaningfulMusicRole("act_1")).toBe(false)
    expect(isMeaningfulMusicRole("climax")).toBe(true)

    // Truthful telemetry sampling.
    const atClimax = sampleMomentTelemetry(timeline, 2.5)
    expect(atClimax.inVacuum).toBe(false)
    expect(atClimax.stems?.drums).toBeGreaterThan(0.8)
    const atVacuum = sampleMomentTelemetry(timeline, 5.8)
    expect(atVacuum.inVacuum).toBe(true)
    expect(atVacuum.stems?.drums).toBe(0)

    // Exact touching word boundaries never slip backward.
    expect(findActiveWordIndex(timeline.words, 2.1)).toBe(1)
    expect(findActiveWordIndex(timeline.words, 2.7)).toBe(2)

    // 1-click on a Live Choreography Lens sub-beat chip seeks & opens unified RegionNotePopover directly!
    const subBeatChip = container.querySelector<HTMLButtonElement>('[data-slot="lens-sub-beat-chip"]')
    expect(subBeatChip?.textContent).toContain("多巴胺曲线弹簧弹入")
    fireEvent.click(subBeatChip!)
    const noteInput = screen.getByLabelText("workbench.timeline.notePlaceholder")
    fireEvent.change(noteInput, { target: { value: "等我说完越喝越渴再弹出来" } })
    fireEvent.keyDown(noteInput, { key: "Enter" })
    expect(onCiteTarget).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "sub_beat",
        displayLabel: "多巴胺曲线弹簧弹入",
      }),
      "等我说完越喝越渴再弹出来",
    )

    // 1-click on the Visual Look swatch anchor opens unified RegionNotePopover targeting the film's visual world!
    fireEvent.click(lookAnchor!)
    const lookInput = screen.getByLabelText("workbench.timeline.notePlaceholder")
    fireEvent.change(lookInput, { target: { value: "纸纹颗粒再轻一半" } })
    fireEvent.keyDown(lookInput, { key: "Enter", metaKey: true })
    expect(onSendTargetDirect).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "visual_look",
        displayLabel: "孔版蓝图拼贴",
      }),
      "纸纹颗粒再轻一半",
    )
  })

  it("supports mobile compact Bipolar Horizon + compact Live Choreography Lens + 2-tap phrase selection", () => {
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

    expect(container.querySelector('[data-slot="bipolar-emotion-horizon"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="live-choreography-lens"][data-compact="true"]')).toBeTruthy()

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

  it("supports pure-visual (no-voice) atmospheric cuts with VisualBeatSheetPanel and clean Bipolar Horizon", () => {
    expect(isMachineId("obj_seq_b56a034f11ce")).toBe(true)
    expect(isMachineId("暖光倒茶")).toBe(false)

    const kyotoRaw: RawStoryboardRead = {
      storyboard: {
        duration_seconds: 30,
        scenes: [
          {
            scene_id: "s1",
            number: 1,
            label: "冷雨屋檐",
            range_seconds: { start: 0, end: 20 },
            clips: [],
          },
          {
            scene_id: "s2",
            number: 2,
            label: "暖光倒茶",
            range_seconds: { start: 20, end: 30 },
            clips: [],
          },
        ],
      },
      music_arc: {
        bpm: 92,
        stems_available: true,
        sections: [
          { start_s: 0, end_s: 20, role: "act_1", stem_shift: "climax_full", drums: 0.85, bass: 0.6, melodic: 0.7 },
          { start_s: 20, end_s: 30, role: "act_2", stem_shift: "drums_drop", drums: 0.0, bass: 0.2, melodic: 0.65 },
        ],
      },
    }

    const timeline = extractSemanticTimeline(kyotoRaw, 30)
    expect(timeline.hasTranscript).toBe(false)
    expect(timeline.stemBands).toHaveLength(2)

    const onOpenAnnotation = vi.fn()
    const onSeek = vi.fn()
    const { container: sheetContainer } = render(
      <VisualBeatSheetPanel
        data={timeline}
        inspectSeconds={21}
        onSeek={onSeek}
        onPause={vi.fn()}
        onOpenAnnotation={onOpenAnnotation}
        onCollapse={vi.fn()}
      />,
    )
    expect(sheetContainer.querySelector('[data-slot="visual-beat-sheet"]')).toBeTruthy()
    expect(sheetContainer.querySelectorAll('[data-slot="visual-beat-row"]')).toHaveLength(2)
    expect(sheetContainer.textContent).not.toContain("act_1")
    expect(sheetContainer.textContent).not.toContain("act_2")

    const { container: deckContainer } = render(
      <RhythmXRayStrip
        data={timeline}
        currentSeconds={21}
        playing
        stretch
        sceneThumbs={{ s1: "data:image/jpeg;base64,AAAA", s2: "data:image/jpeg;base64,BBBB" }}
        stripFrames={[
          { time: 5, url: "data:image/jpeg;base64,F1" },
          { time: 15, url: "data:image/jpeg;base64,F2" },
          { time: 25, url: "data:image/jpeg;base64,F3" },
        ]}
        selectedRange={null}
        onSelectedRangeChange={vi.fn()}
        onSeek={vi.fn()}
        onPause={vi.fn()}
        onOpenAnnotation={vi.fn()}
      />,
    )
    expect(deckContainer.querySelector('[data-slot="daw-stem-barcode"]')).toBeNull()
    expect(deckContainer.querySelectorAll('[data-slot="scene-filmstrip-thumb"]').length).toBeGreaterThanOrEqual(2)
    expect(deckContainer.textContent).not.toContain("act_1")
  })
})
