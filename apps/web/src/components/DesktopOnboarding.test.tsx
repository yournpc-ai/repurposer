// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { DesktopOnboarding, REPLAY_DESKTOP_ONBOARDING_EVENT } from "./DesktopOnboarding"

const savePref = vi.fn().mockResolvedValue(undefined)
const selectModel = vi.fn()
const listCliProviders = vi.fn()
const listEnabled = vi.fn()
const testCliProvider = vi.fn()
const launchCliLogin = vi.fn()

let mockIsDesktop = true
let mockScanned = false

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}))

vi.mock("motion/react", async () => {
  const React = await import("react")
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
    motion: {
      div: React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>((props, ref) =>
        React.createElement("div", { ...props, ref }),
      ),
    },
    useReducedMotion: () => true,
  }
})

vi.mock("@/lib/auth-context", () => ({
  useAuth: () => ({
    isAuthenticated: true,
    user: { id: "user-1", email: "sylas@example.com", name: "Sylas" },
  }),
}))

vi.mock("@/lib/theme/ThemeProvider", () => ({
  useTheme: () => ({ theme: "dark", setTheme: vi.fn() }),
}))

vi.mock("@/components/settings/account-settings-context", () => ({
  useAccountSettings: () => ({ busy: false, save: savePref }),
}))

vi.mock("@/lib/composerModels", () => ({
  useComposerModels: () => ({
    catalog: { models: ["MiniMax-M4"], default_model: "MiniMax-M4", output_usd_per_million: {}, media: {} },
    localModels: [],
    model: "MiniMax-M4",
    selectModel,
  }),
}))

vi.mock("@/lib/desktop", () => ({
  useDesktopShell: () => ({ isDesktop: mockIsDesktop }),
  desktopBridge: () =>
    mockIsDesktop
      ? {
          models: {
            listCliProviders,
            listEnabled,
            testCliProvider,
            launchCliLogin,
          },
        }
      : null,
}))

beforeEach(() => {
  mockIsDesktop = true
  mockScanned = false
  window.localStorage.clear()
  savePref.mockClear()
  selectModel.mockClear()
  listCliProviders.mockReset().mockImplementation(async (forceRefresh?: boolean) => {
    if (forceRefresh) mockScanned = true
    if (!mockScanned) {
      return [
        {
          id: "agy",
          name: "Antigravity (agy)",
          scanned: false,
          installed: false,
          enabledModels: [],
          loginCommand: "agy login",
          installUrl: "https://example.com",
        },
      ]
    }
    return [
      {
        id: "agy",
        name: "Antigravity (agy)",
        scanned: true,
        installed: true,
        version: "1.5.31",
        enabledModels: ["gemini-4-neon-high"],
        loginCommand: "agy login",
        installUrl: "https://example.com",
      },
    ]
  })
  listEnabled.mockReset().mockImplementation(async () =>
    mockScanned
      ? [
          {
            id: "cli:agy:gemini-4-neon-high",
            kind: "cli",
            name: "Gemini Neon (High)",
            description: "Antigravity local subscription",
            providerId: "agy",
          },
        ]
      : [],
  )
})

afterEach(() => {
  cleanup()
})

describe("DesktopOnboarding", () => {
  it("does not render on web", () => {
    mockIsDesktop = false
    const { container } = render(<DesktopOnboarding />)
    expect(container.querySelector('[data-slot="desktop-onboarding"]')).toBeNull()
  })

  it("skips Step 2 cleanly with zero local models shown in Step 3 when user opts not to scan", async () => {
    render(<DesktopOnboarding />)

    fireEvent.click(screen.getByText("desktopOnboarding.next"))
    expect(screen.getByText("desktopOnboarding.step2Title")).toBeTruthy()
    expect(screen.getByText("desktopOnboarding.skipAgentsNote")).toBeTruthy()

    // Skip local agent scan -> uses Rookie account credits
    fireEvent.click(screen.getByText("desktopOnboarding.skipAgents"))
    expect(listCliProviders).not.toHaveBeenCalledWith(true)
    expect(screen.getByText("desktopOnboarding.step3Title")).toBeTruthy()
    expect(screen.getByText("MiniMax M4")).toBeTruthy()
    expect(screen.queryByText("Gemini Neon (High)")).toBeNull()
  })

  it("walks through appearance -> authorized agent scan -> optional model -> persists completion and supports replay", async () => {
    render(<DesktopOnboarding />)

    // Step 1: Appearance & Language
    expect(screen.getByText("desktopOnboarding.step1Title")).toBeTruthy()
    fireEvent.click(screen.getByText("common.themeLight"))
    expect(savePref).toHaveBeenCalledWith({ theme: "light" })

    // Move to Step 2: Authorized local agent scan
    fireEvent.click(screen.getByText("desktopOnboarding.next"))
    expect(screen.getByText("desktopOnboarding.step2Title")).toBeTruthy()
    expect(listCliProviders).not.toHaveBeenCalledWith(true)

    fireEvent.click(screen.getByText("desktopOnboarding.scanButton"))
    await waitFor(() => expect(listCliProviders).toHaveBeenCalledWith(true))
    expect(await screen.findByText("Antigravity (agy)")).toBeTruthy()

    // Move to Step 3: Default chat model
    fireEvent.click(screen.getByText("desktopOnboarding.next"))
    expect(screen.getByText("desktopOnboarding.step3Title")).toBeTruthy()
    const cliOption = await screen.findByText("Gemini Neon (High)")
    fireEvent.click(cliOption)
    expect(selectModel).toHaveBeenCalledWith("cli:agy:gemini-4-neon-high")

    // Finish & persist
    fireEvent.click(screen.getByText("desktopOnboarding.enterApp"))
    expect(window.localStorage.getItem("rookie-desktop-onboarding-v1:user-1")).toBe("done")
    expect(screen.queryByText("desktopOnboarding.step3Title")).toBeNull()

    // Replay event re-opens at Step 1
    act(() => {
      window.dispatchEvent(new Event(REPLAY_DESKTOP_ONBOARDING_EVENT))
    })
    expect(await screen.findByText("desktopOnboarding.step1Title")).toBeTruthy()
  })
})
