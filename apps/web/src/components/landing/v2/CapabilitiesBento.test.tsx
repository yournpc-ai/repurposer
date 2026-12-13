// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { I18nextProvider } from "react-i18next"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { createI18n } from "@/lib/i18n"
import { CapabilitiesBento } from "./CapabilitiesBento"
import { EmotionPreview } from "./StoryPreviews"

let reduced = true
let visible = true
vi.mock("../motion", () => ({ useReducedMotion: () => reduced }))
vi.mock("motion/react", async importOriginal => ({
  ...await importOriginal<typeof import("motion/react")>(),
  useInView: () => visible,
}))
vi.mock("./scroll-motion", () => ({
  RackFocusReveal: ({ children }: { children: React.ReactNode }) => children,
  DepthParallaxStage: ({ children }: { children: () => React.ReactNode }) => children(),
}))

beforeEach(() => {
  reduced = true
  visible = true
  vi.useFakeTimers()
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue()
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function page(locale: "en" | "zh") {
  return (
    <I18nextProvider i18n={createI18n(locale)}>
      <CapabilitiesBento />
    </I18nextProvider>
  )
}

it.each(["en", "zh"] as const)("leads with a creative choice in %s", locale => {
  render(page(locale))
  const lines = Array.from(screen.getByRole("heading", { level: 2 }).children, span => span.textContent)
  expect(lines).toEqual(locale === "en"
    ? ["Before the first cut.", "There’s a story to find."]
    : ["在第一刀之前。", "先找到值得讲的故事。"])
  expect(screen.getAllByRole("heading", { level: 3 }).map(h => h.textContent)).toEqual(
    locale === "en"
      ? ["Creative direction", "Emotional storytelling", "Motion design", "Color grading", "Review"]
      : ["创作构思", "情绪叙事", "动态设计", "电影调色", "审片"],
  )
})

it("lets the viewer step through or interrupt the director’s storyboard", () => {
  render(page("en"))
  const play = () => fireEvent.click(screen.getByRole("button", { name: "Play storyboard" }))
  const selected = () => screen.getByRole("button", { pressed: true, name: /Highlands|Edinburgh|Tea/ })
  play()
  act(() => vi.advanceTimersByTime(3000))
  expect(selected().textContent).toContain("Edinburgh")
  fireEvent.click(screen.getByRole("button", { name: /Highlands/ }))
  act(() => vi.advanceTimersByTime(3000))
  expect(selected().textContent).toContain("Highlands")
  play()
  for (let i = 0; i < 3; i++) act(() => vi.advanceTimersByTime(3000))
  expect(selected().textContent).toContain("Tea")
  expect(screen.getByRole("button", { name: "Play storyboard" })).toBeTruthy()
})

it("respects reduced motion, keeps sound opt-in and stops when out of view", () => {
  const { container, rerender } = render(<EmotionPreview locale="en" entered />)
  const video = container.querySelector("video")!
  expect(video.play).not.toHaveBeenCalled()
  expect(video.muted).toBe(true)
  fireEvent.click(screen.getByRole("button", { name: "Turn sound on" }))
  expect(video.play).toHaveBeenCalled()
  expect(video.muted).toBe(false)
  fireEvent.click(screen.getByRole("button", { name: "Playful" }))
  expect(video.src).toContain("/playful.mp4")
  vi.mocked(video.pause).mockClear()
  rerender(<EmotionPreview locale="en" entered={false} />)
  expect(video.pause).toHaveBeenCalled()
  expect(video.muted).toBe(true)
  vi.mocked(video.play).mockClear()
  rerender(<EmotionPreview locale="en" entered />)
  expect(video.play).not.toHaveBeenCalled()
})

it("keeps an explicit pause across soundtrack switches", () => {
  reduced = false
  const { container, rerender } = render(<EmotionPreview locale="en" entered />)
  const video = container.querySelector("video")!
  expect(video.play).toHaveBeenCalled()
  fireEvent.play(video)
  fireEvent.click(screen.getByRole("button", { name: "Pause film" }))
  vi.mocked(video.play).mockClear()
  fireEvent.click(screen.getByRole("button", { name: "Suspense" }))
  expect(video.src).toContain("/suspense.mp4")
  visible = false
  rerender(<EmotionPreview locale="en" entered />)
  visible = true
  rerender(<EmotionPreview locale="en" entered />)
  expect(video.play).not.toHaveBeenCalled()
})

it("pauses as soon as the monitor leaves, then resumes silently", () => {
  reduced = false
  const { container, rerender } = render(<EmotionPreview locale="en" entered />)
  const video = container.querySelector("video")!
  fireEvent.play(video)
  fireEvent.click(screen.getByRole("button", { name: "Turn sound on" }))
  expect(video.muted).toBe(false)
  vi.mocked(video.play).mockClear()
  visible = false
  rerender(<EmotionPreview locale="en" entered />)
  expect(video.pause).toHaveBeenCalled()
  expect(video.muted).toBe(true)
  visible = true
  rerender(<EmotionPreview locale="en" entered />)
  expect(video.play).toHaveBeenCalled()
  expect(video.muted).toBe(true)
})

it("shows the selected still on return without seeking an offscreen video", () => {
  const { rerender } = render(page("en"))
  const frame = () => screen.getByRole("img", { name: "Frame from the cozy cut" }).getAttribute("src")
  expect(frame()).toBe("/landing/story/cozy-5.7.jpg")
  fireEvent.click(screen.getByRole("button", { name: "00:03.7" }))
  visible = false
  rerender(page("en"))
  visible = true
  rerender(page("en"))
  expect(frame()).toBe("/landing/story/cozy-3.7.jpg")
  expect(screen.getByText("Let the music lead us inside.")).toBeTruthy()
})

it("keeps a manual grade when the card leaves and re-enters after blur", () => {
  const { rerender } = render(page("en"))
  const slider = screen.getByRole("slider") as HTMLInputElement
  fireEvent.change(slider, { target: { value: "73" } })
  fireEvent.blur(slider)
  visible = false
  reduced = false
  rerender(page("en"))
  visible = true
  rerender(page("en"))
  act(() => vi.advanceTimersByTime(4200))
  expect(slider.value).toBe("73")
})
