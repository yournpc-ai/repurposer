// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeAll, describe, expect, it } from "vitest"
import { I18nextProvider } from "react-i18next"
import { createI18n } from "@/lib/i18n"
import { PlatformPhonePreview } from "./PlatformPhonePreview"
import { getPlatformSafeZone } from "@/lib/platformSafeZones"

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
})

afterEach(() => {
  cleanup()
})

function renderWithI18n(ui: React.ReactElement, lng: "en" | "zh" = "en") {
  const i18n = createI18n(lng)
  return render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>)
}

describe("PlatformPhonePreview", () => {
  it("renders live draft title, hashtags, and platform HUD chrome and switches between HUD, safe zones, and clean", () => {
    const { container } = renderWithI18n(
      <PlatformPhonePreview
        platform="tiktok"
        title="Three seconds decide retention"
        body="Cut the warm-up and start on the conflict."
        tags={["editing", "filmmaking"]}
        accountHandle="@rookie.lab"
      />,
      "en",
    )

    expect(screen.getByText("Three seconds decide retention")).toBeTruthy()
    expect(screen.getByText("#editing #filmmaking")).toBeTruthy()
    expect(screen.getByText("@rookie.lab")).toBeTruthy()
    expect(container.querySelector('[data-slot="platform-hud-mock"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="safe-zone-guides"]')).toBeNull()

    // Toggle safe-zone lines overlay in HUD mode
    fireEvent.click(screen.getByText("Show safe lines"))
    expect(container.querySelector('[data-slot="safe-zone-guides"]')).toBeTruthy()

    // Switch to Safe Zones mode
    fireEvent.click(screen.getByText("Safe zones"))
    expect(container.querySelector('[data-slot="safe-zone-guides"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="platform-hud-mock"]')).toBeNull()

    // Switch to Clean mode
    fireEvent.click(screen.getByText("Clean"))
    expect(container.querySelector('[data-slot="platform-safe-zone-overlay"]')).toBeNull()
  })

  it("matches single-source occlusion margins across mobile platforms and clean canvas", () => {
    const tiktok = getPlatformSafeZone("tiktok")
    const xhs = getPlatformSafeZone("xiaohongshu")
    const clean = getPlatformSafeZone("clean")

    expect(tiktok.hasFeedChrome).toBe(true)
    expect(tiktok.bottomRatio).toBe(0.24)
    expect(xhs.viewportAspect).toBe("3/4")
    expect(xhs.bottomRatio).toBe(0.17)
    expect(clean.hasFeedChrome).toBe(false)
  })
})
