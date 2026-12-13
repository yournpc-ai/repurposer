// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { I18nextProvider } from "react-i18next"
import { afterEach, expect, it, vi } from "vitest"

import { createI18n } from "@/lib/i18n"
import { CopyMcpPrompt } from "./CopyMcpPrompt"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function showButton(locale: "en" | "zh") {
  const i18n = createI18n(locale)
  render(
    <I18nextProvider i18n={i18n}>
      <CopyMcpPrompt className="" />
    </I18nextProvider>,
  )
  return i18n
}

it.each(["en", "zh"] as const)("copies the public install prompt in one click in %s", async locale => {
  vi.useFakeTimers()
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal("navigator", { clipboard: { writeText } })
  const i18n = showButton(locale)
  const label = locale === "en" ? "Copy MCP prompt" : "复制 MCP 提示词"
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: label })) })
  expect(writeText).toHaveBeenCalledTimes(1)
  expect(writeText).toHaveBeenCalledWith(i18n.t("apiKeys.installPrompt", {
    skillUrl: "https://rookie.neuronworks.co.uk/api/v1/agent/skill.md",
    mcpUrl: "https://rookie.neuronworks.co.uk/api/v1/mcp",
  }))
  expect(screen.getByText(i18n.t("apiKeys.copied"))).toBeTruthy()
  act(() => vi.advanceTimersByTime(2300))
  expect(screen.queryByText(i18n.t("apiKeys.copied"))).toBeNull()
})

it("keeps the same text available when the clipboard is blocked", async () => {
  const writeText = vi.fn().mockRejectedValue(new Error("denied"))
  vi.stubGlobal("navigator", { clipboard: { writeText } })
  const fallback = vi.spyOn(window, "prompt").mockReturnValue(null)
  showButton("en")
  await act(async () => { fireEvent.click(screen.getByRole("button")) })
  expect(fallback).toHaveBeenCalledWith("Copy this install prompt manually", writeText.mock.calls[0][0])
  expect(screen.queryByText("Copied")).toBeNull()
})
