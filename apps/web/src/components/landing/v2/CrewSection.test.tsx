// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { I18nextProvider } from "react-i18next"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { createI18n } from "@/lib/i18n"
import { CrewBadge } from "./CrewBadge"
import { DISPLAY_CYCLE_MS } from "./CrewDisplay"
import { CrewSection } from "./CrewSection"

let reduce = false
let visible = true
vi.mock("../motion", () => ({ useReducedMotion: () => reduce }))
vi.mock("motion/react", () => ({ useInView: () => visible }))
vi.mock("./scroll-motion", () => ({
  RackFocusReveal: ({ children }: { children: React.ReactNode }) => children,
}))

beforeEach(() => {
  reduce = false
  visible = true
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function section(locale: "en" | "zh") {
  return (
    <I18nextProvider i18n={createI18n(locale)}>
      <CrewSection />
    </I18nextProvider>
  )
}

it.each(["en", "zh"] as const)("shows six distinct roles with localized copy in %s", locale => {
  const { container } = render(section(locale))
  expect(screen.getByRole("heading", { level: 2 }).textContent).toContain(
    locale === "en" ? "Six perspectives on your story." : "从六个视角，发现你的故事。",
  )
  expect(screen.getAllByRole("heading", { level: 3 }).map(h => h.textContent)).toEqual(
    locale === "en"
      ? ["Director", "Motion Designer", "Editor", "Colorist", "Sound Designer", "Reviewer"]
      : ["导演", "动态设计师", "剪辑师", "调色师", "声音设计师", "审片师"],
  )
  const ids = Array.from(container.querySelectorAll("svg [id]"), el => el.id)
  expect(new Set(ids).size).toBe(ids.length)
  expect(container.querySelectorAll('[data-active="false"]')).toHaveLength(6)
})

it("animates only the hovered device and returns each screen to its resting frame", () => {
  const { container } = render(section("en"))
  const badges = Array.from(container.querySelectorAll<HTMLElement>("[data-role]"))
  expect(badges).toHaveLength(6)
  for (const badge of badges) {
    const display = badge.querySelector('g[id$="icon"]')!
    const original = display.innerHTML
    fireEvent.pointerOver(badge, { pointerType: "mouse" })
    act(() => vi.advanceTimersByTime(DISPLAY_CYCLE_MS / 4))
    expect(container.querySelectorAll('[data-active="true"]')).toHaveLength(1)
    expect(display.innerHTML).not.toBe(original)
    fireEvent.pointerOut(badge)
    expect(display.innerHTML).toBe(original)
    expect(badge.dataset.active).toBe("false")
  }
})

it("plays one cycle on touch and stops off screen or with reduced motion", () => {
  const { container, rerender } = render(<CrewBadge id="director" />)
  const badge = container.querySelector<HTMLElement>('[data-role="director"]')!
  fireEvent.pointerUp(badge, { pointerType: "touch" })
  expect(badge.dataset.active).toBe("true")
  act(() => vi.advanceTimersByTime(DISPLAY_CYCLE_MS))
  expect(badge.dataset.active).toBe("false")

  fireEvent.pointerOver(badge, { pointerType: "mouse" })
  expect(badge.dataset.active).toBe("true")
  visible = false
  rerender(<CrewBadge id="director" />)
  expect(badge.dataset.active).toBe("false")
  visible = true
  reduce = true
  rerender(<CrewBadge id="director" />)
  fireEvent.pointerUp(badge, { pointerType: "touch" })
  expect(badge.dataset.active).toBe("false")
  expect(vi.getTimerCount()).toBe(0)
})
