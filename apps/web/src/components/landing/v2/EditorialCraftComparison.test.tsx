// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

let language = "zh-CN"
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
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
  globalThis.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver
})

afterEach(cleanup)

describe("EditorialCraftComparison", () => {
  it.each(["zh-CN", "en"])("pairs each edit with its technique caption in %s", (locale) => {
    language = locale
    const zh = locale === "zh-CN"
    const { container } = render(
      <ReducedMotionProvider>
        <EditorialCraftComparison />
      </ReducedMotionProvider>,
    )
    const heading = screen.getByRole("heading", { level: 2 })
    expect(heading.children).toHaveLength(2)
    expect(heading.firstElementChild?.textContent).toBe(
      zh ? "同一张照片，两种剪法。" : "One photo, two edits.",
    )
    expect(screen.getAllByText("CRAFTED.")).toHaveLength(2)
    const edits = screen.getAllByRole("figure")
    expect(edits).toHaveLength(2)
    expect(edits[0].querySelector("figcaption")?.textContent).toContain(zh ? "淡入淡出" : "fades")
    expect(edits[1].querySelector("figcaption")?.textContent).toContain("J-cut")
    for (const edit of edits) {
      expect(edit.querySelector('[data-craft-motion="playhead"]')).toBeTruthy()
      expect(edit.lastElementChild?.tagName).toBe("FIGCAPTION")
    }
    expect(container.querySelector("dl")).toBeNull()
    expect(screen.queryByRole("button")).toBeNull()
    expect(screen.queryByRole("table")).toBeNull()
    expect(
      screen.queryByText(/为什么选择 Rookie|Why choose Rookie|五大核心竞争力|Five Core Advantages/),
    ).toBeNull()
  })
})
