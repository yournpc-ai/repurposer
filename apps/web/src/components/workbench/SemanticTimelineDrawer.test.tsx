// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  buildTimelineTargetMention,
  extractSemanticTimeline,
  isMachineId,
  type RawStoryboardRead,
} from "@/lib/semanticTimeline"
import { SemanticTimelineDrawer } from "./SemanticTimelineDrawer"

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
        narration: "瞬间飙升之后跌入低谷",
        range_seconds: { start: 0, end: 6 },
        clips: [
          {
            clip_id: "clip-curve",
            object_id: "dopamine-curve",
            object_kind: "program",
            track_role: "graphics",
            label: "多巴胺曲线",
            range_seconds: { start: 1, end: 5.5 },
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
    { text: "瞬间", start: 1.5, end: 2.1, clip_id: "voice-1" },
    { text: "飙升", start: 2.1, end: 2.7, clip_id: "voice-1" },
    { text: "之后", start: 2.7, end: 3.3, clip_id: "voice-1" },
    { text: "留白", start: 7.0, end: 7.8, clip_id: "voice-1" },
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

describe("semanticTimeline extraction & SemanticTimelineDrawer", () => {
  it("extracts scenes, words, keyframes, DAW music acts, vacuum windows, and real RMS curve", () => {
    const timeline = extractSemanticTimeline(sampleStoryboard, 12)
    expect(timeline.duration).toBe(12)
    expect(timeline.scenes).toHaveLength(2)
    expect(timeline.words).toHaveLength(4)
    expect(timeline.keyframes).toHaveLength(1)
    expect(timeline.keyframes[0]).toMatchObject({
      clipId: "clip-curve",
      animationId: "anim-scale",
      property: "scale",
      atFrame: 72,
      easing: "spring",
    })
    expect(timeline.sfxHits).toHaveLength(1)
    expect(timeline.musicActs).toHaveLength(3)
    expect(timeline.vacuums).toEqual([{ start: 5.5, end: 6.2, mode: "hard_stop_keep_tail" }])
    expect(timeline.bpm).toBe(120)
    expect(timeline.energyCurve.length).toBeGreaterThan(20)

    const kfMention = buildTimelineTargetMention(
      { kind: "keyframe", keyframe: timeline.keyframes[0] },
      { targetId: "out-1", movieLabel: "旗舰片" },
    )
    expect(kfMention.mention.quote).toContain("clip=clip-curve")
    expect(kfMention.mention.quote).toContain("animation=anim-scale")
    expect(kfMention.mention.quote).toContain("frame=72")
  })

  it("renders 3 desktop semantic lanes, supports clicking ◆ keyframes & dual-handle ranges with inline notes", () => {
    const timeline = extractSemanticTimeline(sampleStoryboard, 12)
    const onSeek = vi.fn()
    const onCiteTarget = vi.fn(() => true)
    const onSendTargetDirect = vi.fn(() => true)

    const { container } = render(
      <SemanticTimelineDrawer
        data={timeline}
        currentSeconds={2.4}
        playing={false}
        onSeek={onSeek}
        onPlay={vi.fn()}
        onPause={vi.fn()}
        onCiteTarget={onCiteTarget}
        onSendTargetDirect={onSendTargetDirect}
      />,
    )

    // All 3 semantic lanes + emotion-energy SVG + vacuum + SFX + word ticker rendered.
    expect(container.querySelector('[data-slot="timeline-lane-story"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="timeline-lane-motion"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="timeline-lane-sound"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="emotion-energy-curve"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="timeline-vacuum"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="timeline-sfx"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="timeline-word-ticker"]')).toBeTruthy()

    // Click ◆ keyframe diamond → seeks to 2.4s & opens inline note bar → Enter cites structured keyframe target + note.
    const kfBtn = container.querySelector('[data-slot="timeline-keyframe"]')!
    fireEvent.click(kfBtn)
    expect(onSeek).toHaveBeenCalledWith(2.4)
    const noteInput = screen.getByLabelText("workbench.timeline.notePlaceholder")
    fireEvent.change(noteInput, { target: { value: "弹跳力度再柔和一点" } })
    fireEvent.keyDown(noteInput, { key: "Enter" })
    expect(onCiteTarget).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "keyframe",
        keyframe: expect.objectContaining({ clipId: "clip-curve", animationId: "anim-scale" }),
      }),
      "弹跳力度再柔和一点",
    )

    // Quick dual-handle range → adjust start handle via keyboard → annotate range.
    fireEvent.click(screen.getByRole("button", { name: "workbench.timeline.selectSegment" }))
    const startHandle = container.querySelector('[data-slot="range-handle-start"]')!
    expect(startHandle).toBeTruthy()
    expect(container.querySelector('[data-slot="range-handle-end"]')).toBeTruthy()
    fireEvent.keyDown(startHandle, { key: "ArrowRight" })
    expect(onSeek).toHaveBeenCalled()

    fireEvent.click(screen.getByRole("button", { name: "workbench.timeline.annotateRange" }))
    const rangeInput = screen.getByLabelText("workbench.timeline.notePlaceholder")
    fireEvent.change(rangeInput, { target: { value: "这段鼓点提前半拍" } })
    fireEvent.keyDown(rangeInput, { key: "Enter", metaKey: true })
    expect(onSendTargetDirect).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "range" }),
      "这段鼓点提前半拍",
    )
  })

  it("switches cleanly to thumb-friendly Transcript + Active Moment tabs on mobile", async () => {
    mockMobile = true
    const timeline = extractSemanticTimeline(sampleStoryboard, 12)
    const onSeek = vi.fn()
    const onCiteTarget = vi.fn(() => true)

    render(
      <SemanticTimelineDrawer
        data={timeline}
        currentSeconds={2.4}
        playing={false}
        onSeek={onSeek}
        onPlay={vi.fn()}
        onPause={vi.fn()}
        onCiteTarget={onCiteTarget}
      />,
    )

    // Default mobile tab is Transcript with word tokens.
    const wordBtn = screen.getByRole("button", { name: "飙升" })
    fireEvent.click(wordBtn)
    expect(onSeek).toHaveBeenCalledWith(2.1)

    // Switch to Active Moment tab → lists scene, keyframe, clip, DAW act, SFX at 2.4s.
    fireEvent.click(screen.getByRole("radio", { name: "workbench.timeline.momentTab" }))
    expect(await screen.findByText("多巴胺曲线 · scale")).toBeTruthy()
    expect(screen.getByText("心跳低频撞击")).toBeTruthy()
    fireEvent.click(screen.getByText("多巴胺曲线 · scale"))
    const input = await screen.findByLabelText("workbench.timeline.notePlaceholder")
    fireEvent.change(input, { target: { value: "手机端调慢缓动" } })
    fireEvent.keyDown(input, { key: "Enter" })
    expect(onCiteTarget).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "keyframe" }),
      "手机端调慢缓动",
    )
  })

  it("strips raw machine IDs (obj_seq_*), clusters simultaneous keyframes, and builds curve even without music_arc", () => {
    expect(isMachineId("obj_seq_b56a034f11ce")).toBe(true)
    expect(isMachineId("obj_20b23c7")).toBe(true)
    expect(isMachineId("多巴胺曲线")).toBe(false)

    const rawWithoutMusicArc: RawStoryboardRead = {
      storyboard: {
        duration_seconds: 10,
        scenes: [
          {
            scene_id: "s1",
            number: 1,
            label: "第一幕",
            range_seconds: { start: 0, end: 10 },
            clips: [
              {
                clip_id: "clip_abc123",
                object_id: "obj_seq_b56a034f11ce",
                object_kind: "program",
                track_role: "graphics",
                label: "obj_seq_b56a034f11ce",
                range_seconds: { start: 1, end: 6 },
                animations: [
                  {
                    animation_id: "a1",
                    property: "scale",
                    keyframes: [{ at_seconds: 3.0, at_frame: 90, easing: "spring" }],
                  },
                  {
                    animation_id: "a2",
                    property: "opacity",
                    keyframes: [{ at_seconds: 3.05, at_frame: 92, easing: "ease_out" }],
                  },
                ],
              },
            ],
          },
        ],
      },
      words: [
        { text: "你", start: 2.0, end: 2.2 },
        { text: "只", start: 2.2, end: 2.4 },
        { text: "能", start: 2.4, end: 2.6 },
        { text: "不", start: 2.6, end: 2.8 },
        { text: "停", start: 2.8, end: 3.0 },
        { text: "地", start: 3.0, end: 3.2 },
        { text: "刷", start: 3.2, end: 3.5 },
      ],
    }

    const timeline = extractSemanticTimeline(rawWithoutMusicArc, 10)
    // Machine ID stripped → label is empty, kindFallback is "motion"
    expect(timeline.visualClips[0].label).toBe("")
    expect(timeline.visualClips[0].kindFallback).toBe("motion")
    // Simultaneous scale + opacity keyframes clustered into 1 clean diamond anchor
    expect(timeline.keyframes).toHaveLength(1)
    expect(timeline.keyframes[0].properties).toEqual(["scale", "opacity"])
    // Emotion curve falls back cleanly to real spoken cadence when waveforms/music_arc absent
    expect(timeline.energyCurve.length).toBeGreaterThan(20)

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
    expect(container.textContent).not.toContain("obj_seq_b56a034f11ce")
    expect(container.textContent).toContain("workbench.timeline.clipKinds.motion")
    expect(container.querySelector('[data-slot="emotion-energy-curve"]')).toBeTruthy()
    expect(container.querySelectorAll('[data-slot="timeline-keyframe"]')).toHaveLength(1)
  })

  it("renders portrait vertical-split console with live VU meter, upper Transcript/Active Craft deck, and DAW stem bars", async () => {
    const timeline = extractSemanticTimeline(sampleStoryboard, 12)
    const { container } = render(
      <SemanticTimelineDrawer
        data={timeline}
        currentSeconds={2.4}
        playing
        layout="vertical-split"
        stylePreset="Editorial Warm"
        onSeek={vi.fn()}
        onPlay={vi.fn()}
        onPause={vi.fn()}
        onCiteTarget={vi.fn(() => true)}
      />,
    )

    expect(container.querySelector('[data-layout="vertical-split"]')).toBeTruthy()
    // Live vertical VU meter is mounted with accessible meter role and active level
    const meter = screen.getByRole("meter", { name: "workbench.timeline.vuMeter" })
    expect(Number(meter.getAttribute("aria-valuenow"))).toBeGreaterThan(0)
    // Lower timeline canvas is simultaneously visible alongside upper transcript deck
    expect(container.querySelector('[data-slot="timeline-lane-story"]')).toBeTruthy()
    expect(screen.getByRole("button", { name: "飙升" })).toBeTruthy()

    // Switch upper deck to Active Craft → shows style preset & DAW 4-stem balance bars
    fireEvent.click(screen.getByRole("radio", { name: "workbench.timeline.craftTab" }))
    expect(await screen.findByText("Editorial Warm")).toBeTruthy()
    expect(screen.getByText("workbench.timeline.stemDrums")).toBeTruthy()
    expect(screen.getByText("workbench.timeline.stemBass")).toBeTruthy()
    expect(screen.getByText("workbench.timeline.stemMelodic")).toBeTruthy()
  })
})
