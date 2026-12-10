// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { I18nextProvider } from "react-i18next"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { createI18n } from "@/lib/i18n"
import { PrecisionEditing } from "./PrecisionEditing"

vi.mock("../motion", () => ({ useReducedMotion: () => true }))
vi.mock("./AtmosphereBackdrop", () => ({ AtmosphereBackdrop: () => null }))

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it.each(["en", "zh"] as const)("compares the same frame without requiring scroll in %s", (locale) => {
  const { container } = render(
    <I18nextProvider i18n={createI18n(locale)}>
      <PrecisionEditing />
    </I18nextProvider>,
  )
  const section = container.querySelector("#workflow")
  const frame = section?.querySelector(".lv2-type-frame")
  expect(frame?.getAttribute("data-version")).toBe("v2")
  expect(screen.getByRole("heading", { level: 2 }).textContent).toContain(
    locale === "zh" ? "指哪，改哪。" : "Point to it.",
  )
  for (const version of ["v1", "v2"]) {
    const button = screen.getByRole("radio", { name: version })
    fireEvent.click(button)
    expect(button.getAttribute("aria-checked")).toBe("true")
    expect(frame?.getAttribute("data-version")).toBe(version)
    expect(frame?.querySelector(".lv2-type-target")?.textContent).toBe("MAKE IT CUT")
    expect(screen.getAllByText("00:08")).toHaveLength(2)
  }
})
