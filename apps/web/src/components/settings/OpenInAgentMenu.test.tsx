// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { OpenInAgentMenu } from "./OpenInAgentMenu"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

const toastSuccess = vi.fn()
vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
  },
}))

afterEach(() => {
  cleanup()
  toastSuccess.mockReset()
  vi.restoreAllMocks()
})

describe("OpenInAgentMenu", () => {
  it("opens menu with current agent targets, copies project prompt, and opens docs", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    })

    const onOpenDocs = vi.fn()
    render(
      <OpenInAgentMenu
        projectId="prj_99"
        origin="https://app.rookie.ai"
        onOpenDocs={onOpenDocs}
      />,
    )

    const trigger = screen.getByRole("button", { name: "apiKeys.openInAgent" })
    fireEvent.click(trigger)

    expect(screen.getByRole("menuitem", { name: "Claude", hidden: true })).toBeTruthy()
    expect(screen.getByRole("menuitem", { name: "Claude Code", hidden: true })).toBeTruthy()
    expect(screen.getByRole("menuitem", { name: "ChatGPT", hidden: true })).toBeTruthy()
    expect(screen.getByRole("menuitem", { name: "Codex", hidden: true })).toBeTruthy()
    expect(screen.getByRole("menuitem", { name: "WorkBuddy", hidden: true })).toBeTruthy()
    expect(screen.getByRole("menuitem", { name: "DSH", hidden: true })).toBeTruthy()
    expect(screen.queryByRole("menuitem", { name: "Cursor", hidden: true })).toBeNull()

    fireEvent.click(
      screen.getByRole("menuitem", { name: "WorkBuddy", hidden: true }),
    )
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText.mock.calls[0][0]).toContain("projectId: prj_99")

    fireEvent.click(trigger)
    fireEvent.click(
      screen.getByRole("menuitem", {
        name: "apiKeys.copyProjectPrompt",
        hidden: true,
      }),
    )
    expect(writeText).toHaveBeenCalledTimes(2)

    fireEvent.click(trigger)
    fireEvent.click(
      screen.getByRole("menuitem", { name: "apiKeys.setupAndKeys", hidden: true }),
    )
    expect(onOpenDocs).toHaveBeenCalledTimes(1)
  })

  it("switches copy label when no projectId is provided", () => {
    render(<OpenInAgentMenu origin="https://app.rookie.ai" />)

    fireEvent.click(screen.getByRole("button", { name: "apiKeys.openInAgent" }))
    expect(
      screen.getByRole("menuitem", { name: "apiKeys.copyPrompt", hidden: true }),
    ).toBeTruthy()
    expect(
      screen.queryByRole("menuitem", { name: "apiKeys.setupAndKeys", hidden: true }),
    ).toBeNull()
  })
})
