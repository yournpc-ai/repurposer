// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react"
import { I18nextProvider } from "react-i18next"
import { afterEach, expect, it, vi } from "vitest"

import { createI18n } from "@/lib/i18n"
import { LandingV2Faq } from "./LandingV2Faq"

let reduced = false
vi.mock("../motion", () => ({ useReducedMotion: () => reduced }))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  window.history.replaceState({}, "", "/")
  reduced = false
})

function faq() {
  return (
    <I18nextProvider i18n={createI18n("en")}>
      <LandingV2Faq />
    </I18nextProvider>
  )
}

it("resets questions on either edge and reveals them on reflow without a scroll", () => {
  const observe = vi.fn()
  const disconnect = vi.fn()
  type Entry = Pick<IntersectionObserverEntry, "target" | "isIntersecting"> & { boundingClientRect: { bottom: number } }
  let notify!: (entries: Entry[]) => void
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: typeof notify) { notify = callback }
    observe = observe
    disconnect = disconnect
  })
  const { container, rerender } = render(faq())
  const rows = Array.from(container.querySelectorAll("details"), item => item.parentElement!)
  expect(rows).toHaveLength(6)
  rows.forEach(row => expect(observe).toHaveBeenCalledWith(row))
  notify([
    { target: rows[0], isIntersecting: false, boundingClientRect: { bottom: 48 } },
    { target: rows[5], isIntersecting: false, boundingClientRect: { bottom: 982 } },
  ])
  expect(rows[0].dataset.edge).toBe("top")
  expect(rows[5].dataset.edge).toBe("bottom")
  notify([{ target: rows[5], isIntersecting: true, boundingClientRect: { bottom: 690 } }])
  expect(rows[5].dataset.edge).toBeUndefined()
  reduced = true
  rerender(faq())
  expect(disconnect).toHaveBeenCalled()
  expect(rows[0].dataset.edge).toBeUndefined()
})

it("keeps the pricing deep link accessible with reduced motion", () => {
  reduced = true
  window.history.replaceState({}, "", "/#pricing")
  const { container } = render(faq())
  expect(container.querySelector<HTMLDetailsElement>("#pricing")?.open).toBe(true)
  expect(container.querySelector("[data-edge]")).toBeNull()
})
