// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { I18nextProvider } from "react-i18next"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createI18n } from "@/lib/i18n"
import { PresetsShowcase } from "./PresetsShowcase"
import { StudioShowcaseV2 } from "./StudioShowcaseV2"

vi.mock("../motion", () => ({ useReducedMotion: () => false }))
vi.mock("../useLandingCreate", () => ({ useLandingCreate: () => vi.fn() }))

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("StudioShowcaseV2", () => {
  it("fits the existing portrait talk to vertical frames in both layouts", () => {
    const { container } = render(<I18nextProvider i18n={createI18n("zh")}><StudioShowcaseV2 /></I18nextProvider>)
    fireEvent.click(screen.getByText("观点与讲解 · 口播"))
    const frames = Array.from(container.querySelectorAll("video")).filter(v => v.src.endsWith("talking-head.mp4"))
    expect(frames.length).toBeGreaterThan(0)
    for (const video of frames) expect(video.closest('[class*="aspect-[9/16]"]')).toBeTruthy()
  })

  it("renders modern right-side artifact tabs and opens a new v2 tab on targeted revision", () => {
    const { container } = render(
      <I18nextProvider i18n={createI18n("zh")}>
        <StudioShowcaseV2 />
      </I18nextProvider>,
    )

    const videos = container.querySelectorAll("video")
    expect(videos.length).toBeGreaterThanOrEqual(1)
    expect(videos[0].autoplay).toBe(true)

    // Switch right artifact tabs (Storyboard & Presets)
    fireEvent.click(screen.getByRole("tab", { name: "分镜方案" }))
    expect(screen.getByText(/点击任意一幕跳回视频/)).toBeTruthy()
    fireEvent.click(screen.getByRole("tab", { name: "所用预设" }))
    expect(screen.getByText(/Statement Hook \+ 对比分栏/)).toBeTruthy()

    // Trigger 1-click revision -> opens new "精修 · v2" tab
    const revBtns = screen.getAllByRole("button", { name: /白底加字幕胶囊/ })
    fireEvent.click(revBtns[0])
    act(() => {
      vi.advanceTimersByTime(650)
    })

    expect(screen.getByRole("tab", { name: "精修 · v2" }).getAttribute("aria-selected")).toBe("true")
    expect(screen.getAllByText(/抽检通过并精修字幕与标注/).length).toBeGreaterThan(0)
  })
})

describe("PresetsShowcase", () => {
  it("renders templates and studio presets without slash-skill syntax", () => {
    const { container } = render(
      <I18nextProvider i18n={createI18n("en")}>
        <PresetsShowcase />
      </I18nextProvider>,
    )
    expect(screen.getByText("Editing examples")).toBeTruthy()
    expect(screen.getByText("Motion Blocks")).toBeTruthy()
    expect(screen.getByText("Typography & Captions")).toBeTruthy()
    expect(screen.getByText("Sound Lab & Music")).toBeTruthy()
    expect(container.textContent).not.toContain("/promo-video")
    expect(container.textContent).not.toContain("/Promotional")
  })
})
