// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { I18nextProvider } from "react-i18next"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createI18n } from "@/lib/i18n"
import { useReducedMotion } from "../motion"
import { StudioShowcaseV2 } from "./StudioShowcaseV2"

const create = vi.fn()
vi.mock("../motion", () => ({ useReducedMotion: vi.fn(() => false) }))
vi.mock("../useLandingCreate", () => ({ useLandingCreate: () => create }))

beforeEach(() => {
  create.mockReset()
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  })
  vi.mocked(useReducedMotion).mockReturnValue(false)
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function studio(lang: "en" | "zh") {
  return render(
    <I18nextProvider i18n={createI18n(lang)}>
      <StudioShowcaseV2 />
    </I18nextProvider>,
  ).container
}

function click(name: string | RegExp) {
  fireEvent.click(screen.getByRole("button", { name }))
}

function startDemo() {
  vi.useFakeTimers()
  const observations = new Map<Element, (ratio: number) => void>()
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private callback: IntersectionObserverCallback) {}
    observe(target: Element) {
      observations.set(target, ratio => this.callback(
        [{ target, isIntersecting: ratio > 0, intersectionRatio: ratio } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver,
      ))
    }
    disconnect() {}
  })
  const container = studio("en")
  const visibility = (target: Element, ratio: number) => act(() => observations.get(target)!(ratio))
  return { container, visibility }
}

function advance(...delays: number[]) {
  for (const ms of delays) act(() => { vi.advanceTimersByTime(ms) })
}

describe("StudioShowcaseV2", () => {
  it("shows two finished turns immediately and rotates only when each film ends", () => {
    const { container, visibility } = startDemo()
    expect(container.querySelector(".ui-as-main .thin-scroll")).toBeNull()
    for (const name of ["Stripe", "Fortitude", "Form", "Britain"]) {
      expect(screen.getByRole("button", { name, pressed: true })).toBeTruthy()
      expect(container.querySelectorAll('article[data-turn-status="completed"]')).toHaveLength(2)
      expect(container.querySelectorAll('[data-slot="work-fold"][data-collapsed="true"]')).toHaveLength(2)
      expect(container.querySelectorAll('[data-slot="message-action-bar"]')).toHaveLength(2)
      expect(container.querySelectorAll(".ui-th-message")).toHaveLength(2)
      expect(container.querySelector(".ui-conv-dots")).toBeNull()
      expect(screen.getByRole("textbox").textContent).toBe("Message Rookie…")
      expect(screen.getByRole("button", { name: "Revised cut", pressed: true })).toBeTruthy()
      const video = container.querySelector("video")!
      expect(video.muted).toBe(true)
      vi.mocked(video.play).mockClear()
      visibility(video.parentElement!, .4)
      expect(video.play).toHaveBeenCalledTimes(1)
      advance(60000)
      expect(container.querySelector("video")).toBe(video)
      fireEvent.ended(video)
    }
    expect(screen.getByRole("button", { name: "Stripe", pressed: true })).toBeTruthy()
    expect(create).not.toHaveBeenCalled()
  })

  it("lets visitors inspect either Worked fold without advancing the project", () => {
    const { container } = startDemo()
    fireEvent.click(screen.getAllByRole("button", { name: "Worked for 2s" })[0])
    click(/Reviewed the material and planned the opening/)
    const records = container.querySelectorAll('[data-slot="work-fold"]')
    expect(records[0].getAttribute("data-collapsed")).toBe("false")
    expect(records[0].querySelectorAll('[data-slot="action-run"] dd')).toHaveLength(2)
    expect(records[1].getAttribute("data-collapsed")).toBe("true")
    expect(screen.getByRole("button", { name: "Play" })).toBeTruthy()
    advance(40000)
    fireEvent.click(screen.getAllByRole("button", { name: "Resume demo" })[0])
    expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy()
    expect(screen.getByRole("button", { name: "Stripe", pressed: true })).toBeTruthy()
  })

  it("pauses offscreen and resumes the same cut at the current time", () => {
    const { container, visibility } = startDemo()
    const video = container.querySelector("video")!
    expect(video.play).not.toHaveBeenCalled()
    visibility(video.parentElement!, 1)
    video.currentTime = 12
    visibility(video.parentElement!, 0)
    expect(video.pause).toHaveBeenCalled()
    advance(60000)
    visibility(video.parentElement!, 1)
    expect(video.play).toHaveBeenCalledTimes(2)
    expect(video.currentTime).toBe(12)
    expect(container.querySelector("video")).toBe(video)
  })

  it("keeps the finished dialogue and offers play if autoplay is blocked", async () => {
    vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new DOMException("blocked", "NotAllowedError"))
    const { container, visibility } = startDemo()
    const video = container.querySelector("video")!
    await act(async () => { visibility(video.parentElement!, 1) })
    expect(screen.getByRole("button", { name: "Play" })).toBeTruthy()
    expect(container.querySelectorAll('article[data-turn-status="completed"]')).toHaveLength(2)
    click("Play")
    visibility(video.parentElement!, 1)
    expect(video.play).toHaveBeenCalledTimes(2)
  })

  it("starts a selected tab immediately and resets the cut when reselected", () => {
    const { container, visibility } = startDemo()
    click("Form")
    const video = container.querySelector("video")!
    visibility(video.parentElement!, 1)
    expect(video.play).toHaveBeenCalled()
    click("First cut")
    fireEvent.change(screen.getByRole("slider"), { target: { value: "8" } })
    expect(video.currentTime).toBe(8)
    click("Form")
    expect(container.querySelector("video")).not.toBe(video)
    expect(container.querySelector("video")?.currentTime).toBe(0)
    expect(container.querySelectorAll("article .ui-th-user")).toHaveLength(2)
    expect(screen.getByRole("button", { name: "Revised cut", pressed: true })).toBeTruthy()
  })

  it("switches the same project from the mobile affectUI control using the keyboard", () => {
    const { container } = startDemo()
    const mobile = screen.getByRole("radiogroup")
    fireEvent.keyDown(within(mobile).getByRole("radio", { name: "Stripe" }), { key: "ArrowRight" })
    expect(within(mobile).getByRole("radio", { name: "Fortitude", checked: true })).toBeTruthy()
    expect(screen.getByRole("button", { name: "Fortitude", pressed: true })).toBeTruthy()
    expect(container.querySelector(".ui-th-message")?.textContent).toMatch(/looks right at us/)
  })

  it("keeps reduced motion on a still and compares both openings at the same time", () => {
    vi.mocked(useReducedMotion).mockReturnValue(true)
    vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(HTMLMediaElement.HAVE_METADATA)
    const video = studio("zh").querySelector("video")!
    expect(video.currentTime).toBe(1.3)
    const closeUp = video.style.transform
    click("初剪")
    expect(video.style.transform).not.toBe(closeUp)
    click("修改版")
    expect(video.style.transform).toBe(closeUp)
    expect(screen.getByRole("button", { name: /在 49 美元上停两秒/ })).toBeTruthy()
    expect(video.play).not.toHaveBeenCalled()
    click("播放")
    expect(video.currentTime).toBe(0)
    fireEvent.timeUpdate(video, { target: { currentTime: 4 } })
    expect(video.style.transform).not.toBe(closeUp)
    fireEvent.ended(video)
    expect(screen.getByRole("button", { name: "播放" })).toBeTruthy()
    expect(video.isConnected).toBe(true)
    expect(create).not.toHaveBeenCalled()
    click("拍同款")
    expect(create).toHaveBeenCalledWith({ referenceDemoSlug: "product-promo-stripe-demo" })
  })

  it("seeks from the script, scrubs the cut and only hands off on Make a similar video", () => {
    const video = studio("en").querySelector("video")!
    click(/0:06 The currency/)
    expect(video.currentTime).toBe(6)
    fireEvent.change(screen.getByRole("slider"), { target: { value: "17" } })
    expect(video.currentTime).toBe(17)
    click("Pause")
    click("Unmute")
    expect(video.muted).toBe(false)
    expect(create).not.toHaveBeenCalled()
    click("Make a similar video")
    expect(create).toHaveBeenCalledWith({ referenceDemoSlug: "product-promo-stripe-demo" })
  })

  it.each(["zh", "en"] as const)("keeps the four %s projects available in the collapsed rail", lang => {
    const container = studio(lang)
    const sidebar = screen.getByRole("complementary")
    expect(within(sidebar).getByText(lang === "en" ? "After the tap" : "按下付款之后")).toBeTruthy()
    click(/切换侧边栏|Toggle Sidebar/)
    expect(sidebar.dataset.expanded).toBe("false")
    const projects = sidebar.querySelectorAll("button[aria-pressed]")
    expect(projects).toHaveLength(4)
    const urls = new Set<string>()
    for (const button of projects) {
      fireEvent.click(button)
      const video = container.querySelector("video")!
      urls.add(video.src)
      if (video.src.includes("fortitude")) expect(video.closest('[class*="aspect-[9/16]"]')).toBeTruthy()
    }
    expect(urls.size).toBe(4)
    expect(create).not.toHaveBeenCalled()
  })
})
