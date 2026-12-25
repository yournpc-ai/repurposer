// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { I18nextProvider } from "react-i18next"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createI18n } from "@/lib/i18n"
import { fetchShowcaseDemos } from "@/lib/showcase"
import { FilmsMarquee } from "./FilmsMarquee"

vi.mock("../motion", () => ({ useReducedMotion: () => false }))
vi.mock("@/lib/showcase", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/showcase")>()
  return {
    ...actual,
    fetchShowcaseDemos: vi.fn(),
  }
})

beforeEach(() => {
  vi.mocked(fetchShowcaseDemos).mockRejectedValue(new Error("offline test fallback"))
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {})
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private cb: IntersectionObserverCallback) {}
      observe() {
        this.cb(
          [{ isIntersecting: true } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver,
        )
      }
      disconnect() {}
    },
  )
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("FilmsMarquee", () => {
  it("plays only visible previews and pauses each copy when it leaves the rail", () => {
    const observers = new Map<Element, (visible: boolean) => void>()
    vi.stubGlobal("IntersectionObserver", class {
      constructor(private cb: IntersectionObserverCallback) {}
      observe(target: Element) {
        observers.set(target, (isIntersecting) => this.cb(
          [{ target, isIntersecting } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver,
        ))
      }
      disconnect() {}
    })
    const { container } = render(
      <I18nextProvider i18n={createI18n("en")}>
        <FilmsMarquee />
      </I18nextProvider>,
    )
    const rail = container.querySelector("#films")!
    act(() => observers.get(rail)!(true))
    const videos = rail.querySelectorAll("video")
    expect(videos[0].preload).toBe("none")
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled()
    observers.get(videos[0])!(true)
    observers.get(videos[1])!(false)
    expect(vi.mocked(HTMLMediaElement.prototype.play).mock.contexts).toEqual([videos[0]])
    observers.get(videos[0])!(false)
    expect(vi.mocked(HTMLMediaElement.prototype.pause).mock.contexts).toContain(videos[0])
  })

  it("shows the media duration outside the picture and excludes loop copies from keyboard navigation", () => {
    const { container } = render(
      <I18nextProvider i18n={createI18n("en")}>
        <FilmsMarquee />
      </I18nextProvider>,
    )
    const card = screen.getByRole("figure", { name: /KOVA ONE/ })
    const video = card.querySelector("video")!
    expect(card.textContent).not.toContain("--:--")
    Object.defineProperty(video, "duration", { configurable: true, value: 67.8 })
    fireEvent.durationChange(video)
    expect(card.textContent).toContain("1:08")
    expect(video.parentElement?.textContent).not.toContain("1:08")
    const duplicate = container.querySelector('.lv2-film[aria-hidden="true"] button')
    expect(duplicate?.getAttribute("tabindex")).toBe("-1")
  })

  it("keeps fallback films inline with only a sound toggle and no card action", () => {
    render(<I18nextProvider i18n={createI18n("en")}><FilmsMarquee /></I18nextProvider>)
    const card = screen.getByRole("figure", { name: "Raycast — Your Shortcut to Everything" })
    const video = card.querySelector("video")!
    expect(video.controls).toBe(false)
    expect(video.muted && video.loop && video.playsInline).toBe(true)
    expect(document.getElementById("films")?.textContent).not.toContain("Template")
    expect(within(card).getAllByRole("button")).toHaveLength(1)
    fireEvent.click(video)
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(document.body.style.overflow).toBe("")
    expect(video.muted).toBe(true)

    const sound = within(card).getByRole("button", { name: "Play sound" })
    expect(video.parentElement?.contains(sound)).toBe(true)
    fireEvent.click(sound)
    expect(video.muted).toBe(false)
    expect(within(card).getByRole("button", { name: "Mute" })).toBe(sound)
    fireEvent.click(sound)
    expect(video.muted).toBe(true)
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("allows just one audible preview and restores silence when it pauses", () => {
    render(<I18nextProvider i18n={createI18n("en")}><FilmsMarquee /></I18nextProvider>)
    const [first, second] = screen.getAllByRole("figure")
    const firstVideo = first.querySelector("video")!
    const secondVideo = second.querySelector("video")!
    fireEvent.click(within(first).getByRole("button"))
    expect(firstVideo.muted).toBe(false)
    fireEvent.click(within(second).getByRole("button"))
    expect(firstVideo.muted).toBe(true)
    expect(secondVideo.muted).toBe(false)
    fireEvent.pause(secondVideo)
    expect(secondVideo.muted).toBe(true)
  })

  it.each([
    ["en", "Orbit", "Play sound", "Brand film", "Template"],
    ["zh", "星轨", "播放声音", "品牌短片", "模板"],
  ] as const)("shows a localized preview without template hints or briefs in %s",
    async (locale, title, sound, tag, template) => {
      vi.mocked(fetchShowcaseDemos).mockResolvedValue([{
        slug: "orbit", section: "brand-story", src: "/orbit.mp4", title: "Orbit", titleZh: "星轨",
        styleTag: "Brand film", styleTagZh: "品牌短片",
        prompt: "Make a similar video for ", promptZh: "帮我做一支同款：",
      }])
      render(<I18nextProvider i18n={createI18n(locale)}><FilmsMarquee /></I18nextProvider>)
      const card = await screen.findByRole("figure", { name: title })
      const rail = document.getElementById("films")!
      expect(rail.querySelector(".lv2-chapter-description")?.textContent).toMatch(/Discover|精选/)
      expect(rail.textContent).not.toContain(template)
      expect(within(card).getByText(tag)).toBeTruthy()
      expect(within(card).getByRole("button", { name: sound })).toBeTruthy()
      expect(card.textContent).not.toMatch(/Make a similar video for|帮我做一支同款/)
      fireEvent.click(card)
      expect(screen.queryByRole("dialog")).toBeNull()
    })

  it("labels real templates from Discover while keeping the card preview-only", async () => {
    vi.mocked(fetchShowcaseDemos).mockResolvedValue([
      {
        id: "demo-1",
        slug: "product-promo-nothing-brand",
        section: "product-ads",
        category: "product-ads",
        aspect: "16:9",
        styleTag: "Hardware Brand Film",
        styleTagZh: "硬件工业大片",
        src: "https://example.com/nothing.mp4",
        poster: "https://example.com/nothing.webp",
        title: "Live Discover Exclusive Template",
        titleZh: "实时同步专属模板",
        prompt: "Make a similar video for ",
        promptZh: "参考这支片子，帮我给这个产品做一支同款：",
        featured: true,
        templateId: "tpl-2026",
      },
    ])

    render(
      <I18nextProvider i18n={createI18n("en")}>
        <FilmsMarquee />
      </I18nextProvider>,
    )

    const card = await screen.findByRole("figure", { name: "Live Discover Exclusive Template" })
    expect(within(card).getByText("Template")).toBeTruthy()
    expect(screen.getByText(/Look for the Template label/)).toBeTruthy()
    expect(within(card).getByText("Hardware Brand Film")).toBeTruthy()
    expect(card.querySelector("video")?.src).toBe("https://example.com/nothing.mp4")
    expect(card.textContent).not.toContain("Make a similar video for")
    expect(within(card).getAllByRole("button")).toEqual([within(card).getByRole("button", { name: "Play sound" })])
    fireEvent.click(card)
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(sessionStorage.getItem("repurposer:landing-create")).toBeNull()
  })
})
