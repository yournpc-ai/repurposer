// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

let language = "zh-CN"
let visible = true
let reduced = false
vi.mock("motion/react", async (importOriginal) => ({
  ...await importOriginal<typeof import("motion/react")>(),
  useInView: () => visible,
}))
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { resolvedLanguage: language, language },
  }),
}))

import { ReducedMotionProvider } from "../motion"
import { EditorialCraftComparison } from "./EditorialCraftComparison"

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: reduced && query.includes("prefers-reduced-motion"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  globalThis.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  visible = true
  reduced = false
})

function example() {
  return (
    <ReducedMotionProvider>
      <EditorialCraftComparison />
    </ReducedMotionProvider>
  )
}

describe("EditorialCraftComparison", () => {
  it.each(["zh-CN", "en"])("lets visitors compare the same portrait in %s", (locale) => {
    language = locale
    const zh = locale === "zh-CN"
    render(example())
    expect(screen.getByRole("heading", { level: 2 }).children).toHaveLength(2)
    expect(screen.getByText(zh ? /先看见他的眼神/ : /notice his eyes first/)).toBeTruthy()
    const frame = screen.getByRole("img", { name: zh ? /黑色外套/ : /black jacket/ })
    const original = screen.getByRole("radio", { name: zh ? "原提案" : "Original" })
    const revised = screen.getByRole("radio", { name: zh ? "改稿" : "Revised" })
    fireEvent.click(revised)
    expect(screen.getByRole("img", { name: zh ? /人物身后/ : /behind him/ })).toBe(frame)
    expect(revised.getAttribute("aria-checked")).toBe("true")
    fireEvent.keyDown(revised, { key: "ArrowLeft" })
    expect(original.getAttribute("aria-checked")).toBe("true")
    expect(frame.getAttribute("data-cut")).toBe("original")
  })

  it("advances only with a loaded, visible image and keeps a manual choice", () => {
    vi.useFakeTimers()
    const { rerender, container } = render(example())
    const frame = screen.getByRole("img")
    act(() => vi.advanceTimersByTime(5000))
    expect(frame.getAttribute("data-cut")).toBe("original")
    fireEvent.load(container.querySelector("img")!)
    visible = false
    rerender(example())
    act(() => vi.advanceTimersByTime(5000))
    expect(frame.getAttribute("data-cut")).toBe("original")
    visible = true
    rerender(example())
    act(() => vi.advanceTimersByTime(3500))
    expect(frame.getAttribute("data-cut")).toBe("revised")
    fireEvent.click(screen.getAllByRole("radio")[0])
    act(() => vi.advanceTimersByTime(5000))
    expect(frame.getAttribute("data-cut")).toBe("original")
  })

  it("opens on the revised frame without autoplay when motion is reduced", () => {
    reduced = true
    render(example())
    expect(screen.getByRole("img").getAttribute("data-cut")).toBe("revised")
    fireEvent.click(screen.getAllByRole("radio")[0])
    expect(screen.getByRole("img").getAttribute("data-cut")).toBe("original")
  })
})
