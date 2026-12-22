// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react"
import { TEXT_STYLE_PRESETS } from "@rookie/video-spec"
import { I18nextProvider } from "react-i18next"
import { afterEach, expect, it, vi } from "vitest"

import { createI18n } from "@/lib/i18n"
import { ThemeProvider, THEME_STORAGE_KEY } from "@/lib/theme/ThemeProvider"
import TextStyleLibraryPanel from "./TextStyleLibraryPanel"

vi.mock("@/lib/api", () => ({
  API_URL: "",
  apiFetch: async () => ({
    ok: true,
    json: async () => ({
      items: Object.keys(TEXT_STYLE_PRESETS).map((id) => ({
        id, name: id, name_zh: id, category: "spoken", summary: id, moods: [],
      })),
    }),
  }),
}))

afterEach(() => {
  cleanup()
  localStorage.clear()
  document.documentElement.classList.remove("dark")
})

it.each(["dark", "light"] as const)("previews the six %s caption tokens with their real paint", async (theme) => {
  localStorage.setItem(THEME_STORAGE_KEY, theme)
  const i18n = createI18n(theme === "light" ? "zh" : "en")
  render(
    <ThemeProvider>
      <I18nextProvider i18n={i18n}>
        <TextStyleLibraryPanel hideToolbar />
      </I18nextProvider>
    </ThemeProvider>,
  )
  expect(await screen.findAllByRole("article")).toHaveLength(6)
  const preview = (name: string) =>
    screen.getByRole("article", { name }).querySelector<HTMLElement>('[aria-hidden="true"]')!
  const clean = preview("clean")
  expect(clean.querySelector("[style*='text-shadow']") !== null).toBe(theme === "dark")
  if (theme === "dark") expect(clean.innerHTML).toContain("rgba(0, 0, 0, 0.45)")
  expect(preview("outline").innerHTML).toContain("rgba(15, 15, 18, 0.92)")
  expect(preview("yellow_pop").innerHTML).toContain("rgba(17, 17, 20, 0.95)")
  expect(preview("glass").innerHTML).toContain("blur(12px)")
  expect(preview("subtitle_box").innerHTML).toContain("rgba(15, 18, 24, 0.74)")
  const labelStrip = preview("label_strip")
  expect(labelStrip.querySelectorAll("[style*='background-color']")).toHaveLength(1)
  expect(labelStrip.innerHTML).toContain(theme === "dark" ? "rgba(24, 24, 27, 0.95)" : "rgb(254, 240, 138)")
  for (const id of Object.keys(TEXT_STYLE_PRESETS)) {
    expect(i18n.exists(`chat.activitySemantic.textPresets.${id}`)).toBe(true)
    expect(i18n.exists(`visualGallery.textStyleSummaries.${id}`)).toBe(true)
  }
})
