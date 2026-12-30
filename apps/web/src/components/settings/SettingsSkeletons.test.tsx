// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import { I18nextProvider } from "react-i18next"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createI18n } from "@/lib/i18n"
import { CreditsSection } from "./CreditsSection"
import { ChannelsSection } from "./ChannelsSection"
import { SessionsSection } from "./AccountActivity"
import { PreferencesSection } from "./PreferencesSection"
import { ApiKeysSection } from "./ApiKeysSection"
import { AccountSettingsContext } from "./account-settings-context"
import { SettingsDialogContext } from "./settings-dialog-context"

const apiMock = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  apiGet: vi.fn(),
  apiDelete: vi.fn(),
  apiPost: vi.fn(),
}))

const channelsMock = vi.hoisted(() => ({
  status: "loading" as "loading" | "ready" | "error",
  refresh: vi.fn(),
  accountFor: vi.fn(),
  isConfigured: vi.fn(),
}))

vi.mock("@/lib/api", () => ({
  API_URL: "https://rookie.neuronworks.co.uk",
  WALLET_REFRESH_EVENT: "repurposer:wallet-refresh",
  apiFetch: apiMock.apiFetch,
  apiGet: apiMock.apiGet,
  apiDelete: apiMock.apiDelete,
  apiPost: apiMock.apiPost,
}))

vi.mock("@/lib/channels", () => ({
  PLATFORMS: ["linkedin", "tiktok"],
  connectChannel: vi.fn(),
  useChannels: () => channelsMock,
}))

vi.mock("@/lib/theme/ThemeProvider", () => ({
  useTheme: () => ({ theme: "dark", setTheme: vi.fn() }),
}))

vi.mock("@/lib/desktop", () => ({
  useDesktopShell: () => ({ isDesktop: false }),
}))

function renderWithProviders(ui: React.ReactNode, accountData: unknown = null) {
  const i18n = createI18n("en")
  return render(
    <I18nextProvider i18n={i18n}>
      <SettingsDialogContext.Provider
        value={{
          modalOpen: true,
          settingsOpen: true,
          apiKeysTab: "keys",
          setApiKeysTab: vi.fn(),
          openSettings: vi.fn(),
          openCreditTopup: vi.fn(),
          handleCheckoutReturn: vi.fn(),
          checkoutState: null,
          retryCheckoutCheck: vi.fn(),
          dismissCheckoutState: vi.fn(),
        }}
      >
        <AccountSettingsContext.Provider
          value={{
            data: accountData as never,
            busy: false,
            failed: false,
            reload: vi.fn(),
            save: vi.fn().mockResolvedValue(undefined),
          }}
        >
          {ui}
        </AccountSettingsContext.Provider>
      </SettingsDialogContext.Provider>
    </I18nextProvider>,
  )
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe("Settings AffectUI Clean skeletons", () => {
  it("renders AffectUI skeletons in CreditsSection while loading and swaps to data or retry", async () => {
    let resolveWallet!: (res: Response) => void
    let resolveIn!: (res: Response) => void
    let resolveOut!: (res: Response) => void

    apiMock.apiFetch.mockImplementation((url: string) => {
      if (url === "/api/v1/wallet") {
        return new Promise<Response>((resolve) => {
          resolveWallet = resolve
        })
      }
      if (url.includes("direction=in")) {
        return new Promise<Response>((resolve) => {
          resolveIn = resolve
        })
      }
      return new Promise<Response>((resolve) => {
        resolveOut = resolve
      })
    })

    const { container } = renderWithProviders(<CreditsSection />)

    // Balance + Top-ups table + Spending table should all render AffectUI skeletons
    expect(container.querySelectorAll(".ui-sklc").length).toBeGreaterThan(10)
    expect(container.querySelectorAll('[aria-busy="true"]').length).toBe(3)
    expect(container.textContent).not.toContain("…")

    resolveWallet(Response.json({ balance: 31760, held: 65 }))
    resolveIn(
      Response.json({
        items: [
          {
            id: "topup:1",
            family: "topup",
            amount: 5000,
            label: "Top-up",
            output_types: [],
            hint: null,
            project_name: null,
            created_at: "2026-12-05T22:25:00Z",
            payment_order_id: "order_41ea8d22",
            payment_provider: "stripe",
            payment_amount_minor: 5000,
            payment_currency: "eur",
            paid_at: "2026-12-05T22:25:00Z",
          },
        ],
        next_cursor: null,
        total: 1,
      }),
    )
    resolveOut(new Response(null, { status: 500 }))

    await waitFor(() => {
      expect(screen.getByText("31,760")).toBeTruthy()
      expect(screen.getByText("Stripe")).toBeTruthy()
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy()
    })
    expect(container.querySelectorAll(".ui-sklc").length).toBe(0)
  })

  it("renders AffectUI skeleton in ChannelsSection while loading", () => {
    channelsMock.status = "loading"
    const { container } = renderWithProviders(<ChannelsSection />)
    expect(screen.getByRole("status")).toBeTruthy()
    expect(container.querySelectorAll(".ui-sklc").length).toBeGreaterThan(0)
  })

  it("renders AffectUI skeleton in SessionsSection while loading then renders devices", async () => {
    let resolveSessions!: (res: Response) => void
    apiMock.apiGet.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveSessions = resolve
        }),
    )

    const { container } = renderWithProviders(<SessionsSection />)
    expect(screen.getByRole("status")).toBeTruthy()
    expect(container.querySelectorAll(".ui-sklc").length).toBeGreaterThan(0)

    resolveSessions(
      Response.json([
        {
          id: "sess-1",
          user_agent: "Mozilla/5.0 (Macintosh) Chrome/130.0",
          last_seen_at: "2026-12-30T10:00:00Z",
          current: true,
        },
      ]),
    )

    await waitFor(() => {
      expect(screen.getByText("Chrome · macOS")).toBeTruthy()
    })
    expect(container.querySelectorAll(".ui-sklc").length).toBe(0)
  })

  it("renders AffectUI skeleton for assistant preferences in PreferencesSection while loading", () => {
    const { container } = renderWithProviders(<PreferencesSection />, null)
    expect(screen.getByRole("status")).toBeTruthy()
    expect(container.querySelectorAll(".ui-sklc").length).toBeGreaterThan(0)
  })

  it("renders AffectUI skeleton in ApiKeysSection while loading keys", async () => {
    let resolveKeys!: (res: Response) => void
    apiMock.apiGet.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveKeys = resolve
        }),
    )

    const { container } = renderWithProviders(<ApiKeysSection />)
    expect(screen.getByRole("status")).toBeTruthy()
    expect(container.querySelectorAll(".ui-sklc").length).toBeGreaterThan(0)

    resolveKeys(Response.json({ items: [] }))

    await waitFor(() => {
      expect(container.querySelectorAll(".ui-sklc").length).toBe(0)
    })
  })
})
