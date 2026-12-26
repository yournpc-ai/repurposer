// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { QuestionDock } from "./QuestionDock"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

type MockListener = () => void

class MockAudio {
  static instances: MockAudio[] = []
  static nextPlayError: Error | null = null

  src: string
  preload = ""
  currentTime = 0
  duration = Number.NaN
  paused = true
  ended = false
  listeners = new Map<string, Set<MockListener>>()
  play = vi.fn(() => {
    if (MockAudio.nextPlayError) {
      const err = MockAudio.nextPlayError
      MockAudio.nextPlayError = null
      return Promise.reject(err)
    }
    this.paused = false
    return Promise.resolve()
  })
  pause = vi.fn(() => {
    this.paused = true
  })

  constructor(src = "") {
    this.src = src
    MockAudio.instances.push(this)
  }

  addEventListener(type: string, listener: MockListener) {
    let set = this.listeners.get(type)
    if (!set) {
      set = new Set()
      this.listeners.set(type, set)
    }
    set.add(listener)
  }

  removeEventListener(type: string, listener: MockListener) {
    this.listeners.get(type)?.delete(listener)
  }

  emit(type: string) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener()
    }
  }
}

beforeEach(() => {
  MockAudio.instances = []
  MockAudio.nextPlayError = null
  vi.stubGlobal("Audio", MockAudio)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const musicTrackAudio = {
  kind: "music" as const,
  id: "track-midnight-pulse",
  url: "https://cdn.example.com/audio/midnight-pulse.mp3",
  title: "Midnight Pulse",
  duration_seconds: 107,
  start_seconds: 24,
  peaks: [0.1, 0.4, 0.8, 1.0, 0.5, 0.2, 0.9, 0.6],
}

describe("QuestionDock dedicated audio-item waveform UI", () => {
  it("never renders waveform or audio play button on ordinary choice questions even if audio metadata is attached", () => {
    const onAnswer = vi.fn()
    render(
      <QuestionDock
        kind="question"
        question="Pick a tone"
        inputKind="choice"
        options={[
          {
            id: "opt-1",
            label: "Editorial calm",
            description: "Plain text choice",
            audio: musicTrackAudio,
          },
        ]}
        onAnswer={onAnswer}
        answering={false}
      />,
    )

    expect(screen.getByText("Editorial calm")).toBeTruthy()
    expect(screen.queryByRole("slider")).toBeNull()
    expect(screen.queryByRole("button", { name: /play|pause/i })).toBeNull()
    expect(document.querySelectorAll(".ui-dcc__wave-bar")).toHaveLength(0)
  })

  it("renders track name, 48-bar waveform, and circular Play button for playable music options alongside plain non-audio options", () => {
    const onAnswer = vi.fn()
    const { container } = render(
      <QuestionDock
        kind="question"
        question="Choose background music"
        inputKind="music"
        recommendedId="custom"
        options={[
          {
            id: "custom",
            label: "定制原创配乐（推荐）",
            description: "Generate a bespoke cue tailored to the cut",
          },
          {
            id: "track-1",
            label: "Midnight Pulse",
            audio: musicTrackAudio,
          },
          {
            id: "none",
            label: "无配乐 · 纯人声与微拟音",
          },
        ]}
        onAnswer={onAnswer}
        answering={false}
      />,
    )

    // Plain options have no waveform or play button
    const customRow = screen.getByRole("option", { name: /定制原创配乐/ })
    expect(customRow.querySelector(".ui-dcc__wave")).toBeNull()
    expect(customRow.querySelector(".ui-dcc__audio-btn")).toBeNull()

    const noneRow = screen.getByRole("option", { name: /无配乐/ })
    expect(noneRow.querySelector(".ui-dcc__wave")).toBeNull()
    expect(noneRow.querySelector(".ui-dcc__audio-btn")).toBeNull()

    // Playable music option displays track name, duration, 48 bars, and circular play button
    const trackRow = screen.getByRole("option", { name: /Midnight Pulse/ })
    expect(trackRow.textContent).toContain("1:47")
    expect(trackRow.querySelectorAll(".ui-dcc__wave-bar")).toHaveLength(48)
    expect(trackRow.querySelector(".ui-dcc__audio-btn")).not.toBeNull()
    expect(container.querySelectorAll(".ui-dcc__wave")).toHaveLength(1)
  })

  it("plays audio and seeks to start_seconds on loadedmetadata without triggering onAnswer", async () => {
    const onAnswer = vi.fn()
    render(
      <QuestionDock
        kind="question"
        question="Choose background music"
        inputKind="music"
        options={[{ id: "track-1", label: "Midnight Pulse", audio: musicTrackAudio }]}
        onAnswer={onAnswer}
        answering={false}
      />,
    )

    const playBtn = screen.getByRole("button", { name: "Play music preview" })
    fireEvent.click(playBtn)

    expect(onAnswer).not.toHaveBeenCalled()
    expect(MockAudio.instances).toHaveLength(1)

    const instance = MockAudio.instances[0]
    expect(instance.src).toBe(musicTrackAudio.url)
    expect(instance.play).toHaveBeenCalledTimes(1)

    await act(async () => {
      instance.duration = 107
      instance.emit("loadedmetadata")
      instance.emit("playing")
    })

    // Hook-first seek jumped straight to start_seconds (24s)
    expect(instance.currentTime).toBe(24)
    expect(screen.getByRole("button", { name: "Pause preview" })).toBeTruthy()
    expect(screen.getByText("0:24 / 1:47")).toBeTruthy()

    // Pause toggles cleanly without selecting the option
    fireEvent.click(screen.getByRole("button", { name: "Pause preview" }))
    expect(instance.pause).toHaveBeenCalledTimes(1)
    expect(onAnswer).not.toHaveBeenCalled()
  })

  it("seeks to the clicked waveform fraction without triggering onAnswer", async () => {
    const onAnswer = vi.fn()
    render(
      <QuestionDock
        kind="question"
        question="Choose background music"
        inputKind="music"
        options={[{ id: "track-1", label: "Midnight Pulse", audio: musicTrackAudio }]}
        onAnswer={onAnswer}
        answering={false}
      />,
    )

    const slider = screen.getByRole("slider", { name: "Midnight Pulse waveform" })
    vi.spyOn(slider, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 200,
      bottom: 26,
      width: 200,
      height: 26,
      toJSON: () => ({}),
    })

    // Click at 50% across the waveform before playback started
    fireEvent.click(slider, { clientX: 100 })
    expect(onAnswer).not.toHaveBeenCalled()
    expect(MockAudio.instances).toHaveLength(1)

    const instance = MockAudio.instances[0]
    await act(async () => {
      instance.duration = 100
      instance.emit("loadedmetadata")
      instance.emit("playing")
    })
    expect(instance.currentTime).toBeCloseTo(50, 1)

    // Seek again while already loaded (to 25%)
    fireEvent.click(slider, { clientX: 50 })
    expect(instance.currentTime).toBeCloseTo(25, 1)
    expect(onAnswer).not.toHaveBeenCalled()
  })

  it("selects the option when clicking the row body", () => {
    const onAnswer = vi.fn()
    render(
      <QuestionDock
        kind="question"
        question="Choose background music"
        inputKind="music"
        options={[
          { id: "track-1", label: "Midnight Pulse", audio: musicTrackAudio },
          { id: "custom", label: "定制原创配乐（推荐）" },
        ]}
        onAnswer={onAnswer}
        answering={false}
      />,
    )

    fireEvent.click(screen.getByText("Midnight Pulse"))
    expect(onAnswer).toHaveBeenCalledTimes(1)
    expect(onAnswer).toHaveBeenCalledWith("track-1")
  })

  it("surfaces a visible error state when playback fails instead of silently resetting", async () => {
    const onAnswer = vi.fn()
    render(
      <QuestionDock
        kind="question"
        question="Choose narration voice"
        inputKind="voice"
        options={[
          {
            id: "voice-1",
            label: "Warm Narrator",
            audio: {
              kind: "voice",
              id: "v-1",
              url: "https://cdn.example.com/audio/broken.mp3",
              duration_seconds: 12,
            },
          },
        ]}
        onAnswer={onAnswer}
        answering={false}
      />,
    )

    // Deterministic fallback waveform still renders 48 bars when peaks are absent
    expect(document.querySelectorAll(".ui-dcc__wave-bar")).toHaveLength(48)

    fireEvent.click(screen.getByRole("button", { name: "Play voice preview" }))
    const instance = MockAudio.instances[0]

    await act(async () => {
      instance.emit("error")
    })

    const alert = screen.getByRole("alert")
    expect(alert.textContent).toContain("Audio unavailable")
    expect(screen.getByRole("button", { name: "Retry audio preview" }).getAttribute("data-status")).toBe("error")
    expect(onAnswer).not.toHaveBeenCalled()
  })

  it("renders 'use my own voice' as a native numbered option row (not a floating header bar) and expands recorder inline", () => {
    const onAnswer = vi.fn()
    const onFreeform = vi.fn()
    const { container } = render(
      <QuestionDock
        kind="question"
        question="全片想要纯音乐卡点驱动，还是配一段人声旁白？"
        inputKind="voice"
        options={[
          { id: "none", label: "纯视觉节奏驱动 · 无旁白" },
          {
            id: "v1",
            label: "配旁白 · 沉稳男声",
            audio: { kind: "voice", id: "v-1", url: "https://cdn.example.com/audio/v1.mp3", duration_seconds: 8 },
          },
          {
            id: "v2",
            label: "配旁白 · 知性女声",
            audio: { kind: "voice", id: "v-2", url: "https://cdn.example.com/audio/v2.mp3", duration_seconds: 9 },
          },
        ]}
        onAnswer={onAnswer}
        onFreeform={onFreeform}
        answering={false}
      />,
    )

    // No floating custom widget above options
    expect(container.querySelector(".ui-dcc__custom")).toBeNull()
    expect(screen.queryByText("voiceRecorder.recordInlineTrigger")).toBeNull()

    // Appended as a standard 4th numbered option row
    const optionRows = screen.getAllByRole("option")
    expect(optionRows).toHaveLength(4)
    expect(optionRows[3].textContent).toContain("voiceRecorder.optionTitle")

    // Clicking option #4 expands recorder inline beneath option #4 without calling onAnswer
    fireEvent.click(optionRows[3])
    expect(onAnswer).not.toHaveBeenCalled()
    expect(container.querySelector(".ui-dcc__opt-expand")).not.toBeNull()
    expect(screen.getByText("voiceRecorder.cloneTitle")).toBeTruthy()
  })

  it("reuses an LLM-authored 'use my own voice' placeholder option in-place without duplicating a 4th row", () => {
    const onAnswer = vi.fn()
    const onFreeform = vi.fn()
    render(
      <QuestionDock
        kind="question"
        question="选择旁白方案"
        inputKind="voice"
        options={[
          { id: "none", label: "无旁白" },
          {
            id: "v1",
            label: "系统男声",
            audio: { kind: "voice", id: "v-1", url: "https://cdn.example.com/audio/v1.mp3", duration_seconds: 8 },
          },
          { id: "own", label: "用我自己的声音", description: "现场录 10 秒声音" },
        ]}
        onAnswer={onAnswer}
        onFreeform={onFreeform}
        answering={false}
      />,
    )

    const optionRows = screen.getAllByRole("option")
    expect(optionRows).toHaveLength(3)
    fireEvent.click(optionRows[2])
    expect(onAnswer).not.toHaveBeenCalled()
    expect(screen.getByText("voiceRecorder.cloneTitle")).toBeTruthy()
  })
})
