// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { I18nextProvider } from "react-i18next"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createI18n } from "@/lib/i18n"
import { fetchShowcaseDemos } from "@/lib/showcase"
import { FilmsMarquee } from "./FilmsMarquee"

const mockCreate = vi.fn()

vi.mock("../motion", () => ({ useReducedMotion: () => false }))
vi.mock("../useLandingCreate", () => ({ useLandingCreate: () => mockCreate }))
vi.mock("@/lib/showcase", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/showcase")>()
  return {
    ...actual,
    fetchShowcaseDemos: vi.fn(),
  }
})

beforeEach(() => {
  mockCreate.mockReset()
  // jsdom has no native modal lifecycle.
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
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
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal")
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close")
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
    const card = screen.getByRole("button", { name: /Watch film: KOVA ONE/ })
    const video = card.querySelector("video")!
    expect(card.textContent).not.toContain("--:--")
    Object.defineProperty(video, "duration", { configurable: true, value: 67.8 })
    fireEvent.durationChange(video)
    expect(card.textContent).toContain("1:08")
    expect(video.parentElement?.textContent).not.toContain("1:08")
    const duplicate = container.querySelector('.lv2-film[aria-hidden="true"] button')
    expect(duplicate?.getAttribute("tabindex")).toBe("-1")
  })

  it("opens portaled sound-on lightbox when a fallback film card is clicked and closes on Escape", () => {
    render(
      <I18nextProvider i18n={createI18n("en")}>
        <FilmsMarquee />
      </I18nextProvider>,
    )

    const cards = screen.getAllByRole("button", { name: /Watch film: Shaders/i })
    cards[0].scrollIntoView = vi.fn()
    fireEvent.click(cards[0])

    const dialog = screen.getByRole("dialog", { name: "Shaders — Where Agents Ship Magic" })
    expect(dialog.parentElement).toBe(document.body)
    const video = dialog.querySelector("video")
    expect(video?.controls).toBe(true)
    expect(video?.muted).toBe(false)

    fireEvent(dialog, new Event("cancel", { cancelable: true }))
    expect(document.activeElement).toBe(cards[0])
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("syncs live Discover demos from API and hands off referenceDemoSlug on template remix", async () => {
    vi.mocked(fetchShowcaseDemos).mockResolvedValue([
      {
        id: "demo-1",
        slug: "holiday-2026-story-journal",
        section: "year-in-review",
        category: "holiday",
        aspect: "16:9",
        styleTag: "Holiday Zine",
        styleTagZh: "圣诞画册",
        src: "https://example.com/zine.mp4",
        poster: "https://example.com/zine.webp",
        title: "Live Discover Exclusive Template",
        titleZh: "实时同步专属模板",
        prompt: "Turn my 2026 photos into a holiday zine",
        promptZh: "用 2026 照片做圣诞画册",
        featured: true,
        templateId: "tpl-2026",
      },
    ])

    render(
      <I18nextProvider i18n={createI18n("en")}>
        <FilmsMarquee />
      </I18nextProvider>,
    )

    const cards = await waitFor(() =>
      screen.getAllByRole("button", { name: /Watch film: Live Discover Exclusive Template/i }),
    )
    expect(cards).toHaveLength(1)
    expect(cards[0].textContent).toContain("Template")
    fireEvent.click(screen.getByRole("button", { name: "Use template: Live Discover Exclusive Template" }))
    expect(mockCreate).toHaveBeenCalledWith({ referenceDemoSlug: "holiday-2026-story-journal" })
    expect(screen.queryByRole("dialog")).toBeNull()
    mockCreate.mockClear()
    fireEvent.click(cards[0])

    const cta = screen.getByRole("button", { name: "Use template" })
    fireEvent.click(cta)
    expect(mockCreate).toHaveBeenCalledWith({ referenceDemoSlug: "holiday-2026-story-journal" })
  })
})
