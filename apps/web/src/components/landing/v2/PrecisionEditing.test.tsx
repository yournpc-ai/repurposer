// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { I18nextProvider } from "react-i18next"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { createI18n } from "@/lib/i18n"
import { PrecisionEditing } from "./PrecisionEditing"
import { useCutPlayback, type Phase } from "./useCutPlayback"

vi.mock("../motion", () => ({ useReducedMotion: () => true }))
vi.mock("./AtmosphereBackdrop", () => ({ AtmosphereBackdrop: () => null }))
vi.mock("motion/react", async importOriginal => ({
  ...await importOriginal<typeof import("motion/react")>(),
  useInView: () => true,
}))

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(4)
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue()
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function showDemo(locale: "en" | "zh") {
  const { container } = render(
    <I18nextProvider i18n={createI18n(locale)}>
      <PrecisionEditing />
    </I18nextProvider>,
  )
  return container.querySelector("#workflow video") as HTMLVideoElement
}

it.each(["en", "zh"] as const)("offers a paused comparison without requiring scroll in %s", locale => {
  const video = showDemo(locale)
  expect(screen.getByRole("heading", { level: 2 }).textContent).toContain(
    locale === "zh" ? "每一帧，" : "Your call.",
  )
  expect(screen.getByText(/Interactive demo|交互演示/)).toBeTruthy()
  expect(video.getAttribute("src")).toBe("/landing/review/echo.mp4")
  expect(screen.getByText(/Let the ripples spread|等水波荡开/)).toBeTruthy()
  expect(video.currentTime).toBeCloseTo(11.3)
  for (const version of ["v1", "v2"]) {
    const button = screen.getByRole("radio", { name: version })
    fireEvent.click(button)
    expect(button.getAttribute("aria-checked")).toBe("true")
    expect(video.currentTime).toBeCloseTo(version === "v1" ? 5.3 : 11.3)
    expect(screen.getByRole("slider").getAttribute("aria-label")).toContain(version)
  }
  expect(video.play).not.toHaveBeenCalled()
})

it("keeps the viewer's chosen timestamp across cuts and clamps the last frame", () => {
  const video = showDemo("en")
  const slider = screen.getByRole("slider")
  fireEvent.change(slider, { target: { value: "4.7" } })
  expect(video.currentTime).toBeCloseTo(10.7)
  fireEvent.click(screen.getByRole("radio", { name: "v1" }))
  expect(video.currentTime).toBeCloseTo(4.7)
  fireEvent.change(slider, { target: { value: "6" } })
  expect(video.currentTime).toBeCloseTo(6 - 1 / 30)
})

it("plays the two endings in order and holds the revised shot", async () => {
  vi.useFakeTimers()
  const video = showDemo("en")
  const replay = screen.getByRole("button", { name: "Replay changes" })
  fireEvent.click(replay)
  expect(video.currentTime).toBeCloseTo(4.25)
  expect(replay.getAttribute("aria-pressed")).toBe("true")
  video.currentTime = 5.92
  await act(async () => { await vi.advanceTimersByTimeAsync(40) })
  expect(video.currentTime).toBeCloseTo(10.25)
  video.currentTime = 11.92
  await act(async () => { await vi.advanceTimersByTimeAsync(40) })
  expect(video.currentTime).toBeCloseTo(11.3)
  expect(replay.getAttribute("aria-pressed")).toBe("false")
  expect(video.play).toHaveBeenCalledTimes(2)
})

function ScrollDemo({ phase, visible = true }: { phase: Phase; visible?: boolean }) {
  const playback = useCutPlayback(phase, visible, false)
  return (
    <>
      <video ref={playback.player} muted={playback.muted} />
      <button onClick={playback.toggleMute}>sound</button>
      <button onClick={() => playback.choose("v2")}>compare</button>
    </>
  )
}

it("shows both cuts on scroll and releases the comparison on rollback", async () => {
  vi.useFakeTimers()
  const { container, rerender } = render(<ScrollDemo phase="note" />)
  const video = container.querySelector("video") as HTMLVideoElement
  rerender(<ScrollDemo phase="result" />)
  expect(video.currentTime).toBeCloseTo(4.65)
  video.currentTime = 5.85
  await act(async () => { await vi.advanceTimersByTimeAsync(40) })
  expect(video.currentTime).toBeCloseTo(10.65)
  video.currentTime = 11.35
  await act(async () => { await vi.advanceTimersByTimeAsync(40) })
  expect(video.currentTime).toBeCloseTo(11.3)
  rerender(<ScrollDemo phase="note" />)
  expect(video.currentTime).toBeCloseTo(4.9)
  rerender(<ScrollDemo phase="result" />)
  expect(video.currentTime).toBeCloseTo(4.65)
})

it("cancels the comparison on quick reversal, respects manual control and resets on exit", () => {
  const { container, rerender } = render(<ScrollDemo phase="opening" />)
  const video = container.querySelector("video") as HTMLVideoElement
  expect(video.currentTime).toBeCloseTo(4.05)
  rerender(<ScrollDemo phase="result" />)
  expect(video.currentTime).toBeCloseTo(4.65)
  rerender(<ScrollDemo phase="note" />)
  expect(video.currentTime).toBeCloseTo(4.9)
  rerender(<ScrollDemo phase="opening" />)
  expect(video.currentTime).toBeCloseTo(4.9)
  expect(video.play).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByText("sound"))
  fireEvent.click(screen.getByText("compare"))
  rerender(<ScrollDemo phase="note" />)
  expect(video.currentTime).toBeCloseTo(11.3)
  expect(video.muted).toBe(false)
  vi.mocked(video.pause).mockClear()
  rerender(<ScrollDemo phase="opening" visible={false} />)
  expect(video.pause).toHaveBeenCalled()
  expect(video.muted).toBe(true)
  rerender(<ScrollDemo phase="opening" />)
  expect(video.currentTime).toBeCloseTo(4.05)
})
