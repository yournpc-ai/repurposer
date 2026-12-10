// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { I18nextProvider } from "react-i18next"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createI18n } from "@/lib/i18n"
import { StudioShowcaseV2 } from "./StudioShowcaseV2"

vi.mock("@/lib/composerModels", () => ({
  useComposerModels: () => ({ catalog: null, model: null, selectModel: vi.fn() }),
}))
vi.mock("../motion", () => ({ useReducedMotion: () => false }))
vi.mock("../useLandingCreate", () => ({ useLandingCreate: () => vi.fn() }))

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  })
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("StudioShowcaseV2", () => {
  it("switches to the 9:16 cutout talking-head scenario cleanly in both layouts", () => {
    const { container } = render(
      <I18nextProvider i18n={createI18n("zh")}>
        <StudioShowcaseV2 />
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByText("9:16 抠像口播"))
    const frames = Array.from(container.querySelectorAll("video")).filter((v) =>
      v.src.includes("ads-creator-fortitude-talking-head"),
    )
    expect(frames.length).toBeGreaterThan(0)
    for (const video of frames) expect(video.closest('[class*="aspect-[9/16]"]')).toBeTruthy()
  })

  it("renders modern right-side artifact tabs and opens a new v2 tab on box-selected revision", () => {
    const { container } = render(
      <I18nextProvider i18n={createI18n("zh")}>
        <StudioShowcaseV2 />
      </I18nextProvider>,
    )

    const videos = container.querySelectorAll("video")
    expect(videos).toHaveLength(1)
    expect(container.querySelector(".ui-as-app .ui-as-main .ui-th-user__bubble")).toBeTruthy()
    expect(container.querySelector('[data-slot="chat-composer"].ui-crdc')).toBeTruthy()
    expect(container.querySelector('[data-slot="work-fold"]')).toBeTruthy()
    expect(videos[0].autoplay).toBe(false)
    expect(videos[0].preload).toBe("none")

    fireEvent.click(screen.getByRole("tab", { name: "分镜方案" }))
    expect(screen.getByText(/点击任意一幕跳回视频/)).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "确认分镜，查看初剪" }))
    expect(screen.getByText("分镜已确认")).toBeTruthy()

    // Trigger 1-click revision -> opens new "精修 · v2" tab
    const revBtns = screen.getAllByRole("button", { name: /框选营收曲线放大/ })
    fireEvent.click(revBtns[0])
    act(() => {
      vi.advanceTimersByTime(650)
    })

    expect(screen.getByRole("tab", { name: "精修 · v2" }).getAttribute("aria-selected")).toBe("true")
    const folds = container.querySelectorAll('[data-slot="work-fold"] button')
    expect(folds).toHaveLength(2)
    expect(folds[1].getAttribute("aria-expanded")).toBe("false")
    fireEvent.click(folds[1])
    expect(folds[1].getAttribute("aria-expanded")).toBe("true")
    expect(screen.getByText(/单幕增量热改完成/)).toBeTruthy()
  })
})
