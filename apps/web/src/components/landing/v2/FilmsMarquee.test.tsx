// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { I18nextProvider } from "react-i18next"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createI18n } from "@/lib/i18n"
import { FilmsMarquee } from "./FilmsMarquee"

vi.mock("../motion", () => ({ useReducedMotion: () => false }))
vi.mock("../useLandingCreate", () => ({ useLandingCreate: () => vi.fn() }))

beforeEach(() => {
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
  it("opens portaled sound-on lightbox when a film card is clicked and closes on Escape", () => {
    render(
      <I18nextProvider i18n={createI18n("en")}>
        <FilmsMarquee />
      </I18nextProvider>,
    )

    const cards = screen.getAllByRole("button", { name: /Watch film: Shaders/i })
    fireEvent.click(cards[0])

    const dialog = screen.getByRole("dialog", { name: "Shaders — Beat-Driven Launch" })
    expect(dialog.parentElement).toBe(document.body)
    const video = dialog.querySelector("video")
    expect(video?.controls).toBe(true)
    expect(video?.muted).toBe(false)

    fireEvent.keyDown(window, { key: "Escape" })
    expect(screen.queryByRole("dialog")).toBeNull()
  })
})
