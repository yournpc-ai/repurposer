// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react"
import { I18nextProvider } from "react-i18next"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { ReactNode } from "react"
import { AuthProvider } from "@/components/AuthProvider"
import { getToken, getUser } from "@/lib/auth"
import {
  clearGoogleOneTapSuppression,
  disableGoogleAutoSelect,
  isGoogleOneTapSuppressed,
  ONE_TAP_DELAY_MS,
  resetGoogleOneTapStateForTest,
  shouldShowGoogleOneTap,
  type GoogleCredentialResponse,
} from "@/lib/googleOneTap"
import { createI18n } from "@/lib/i18n"

const nav = vi.hoisted(() => ({ navigate: vi.fn(), pathname: "/" }))
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => nav.navigate,
  useRouterState: () => ({ location: { pathname: nav.pathname } }),
}))
vi.mock("@/components/settings/AccountSettingsProvider", () => ({
  AccountSettingsProvider: ({ children }: { children: ReactNode }) => children,
}))
vi.mock("@/components/LoginDialog", () => ({
  LoginDialog: () => null,
}))

const i18n = createI18n("en")

beforeEach(() => {
  nav.pathname = "/"
  nav.navigate.mockReset()
  localStorage.clear()
  sessionStorage.clear()
  resetGoogleOneTapStateForTest()
  delete window.google
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  delete window.google
})

it("limits One Tap eligibility to public acquisition routes", () => {
  expect(shouldShowGoogleOneTap("/")).toBe(true)
  expect(shouldShowGoogleOneTap("/s/moon")).toBe(true)
  expect(shouldShowGoogleOneTap("/s/moon/")).toBe(true)
  expect(shouldShowGoogleOneTap("/terms")).toBe(false)
  expect(shouldShowGoogleOneTap("/privacy")).toBe(false)
  expect(shouldShowGoogleOneTap("/home")).toBe(false)
  expect(shouldShowGoogleOneTap("/v/token-1")).toBe(false)
})

it("suppresses One Tap for the session on manual logout", () => {
  const disableAutoSelect = vi.fn()
  const cancel = vi.fn()
  window.google = {
    accounts: {
      id: {
        initialize: vi.fn(),
        prompt: vi.fn(),
        cancel,
        disableAutoSelect,
      },
    },
  }

  expect(isGoogleOneTapSuppressed()).toBe(false)
  disableGoogleAutoSelect()
  expect(isGoogleOneTapSuppressed()).toBe(true)
  expect(disableAutoSelect).toHaveBeenCalledTimes(1)
  expect(cancel).toHaveBeenCalledTimes(1)

  clearGoogleOneTapSuppression()
  expect(isGoogleOneTapSuppressed()).toBe(false)
})

it("prompts One Tap after delay on landing and exchanges credential for a Rookie session", async () => {
  let capturedCallback: ((res: GoogleCredentialResponse) => void) | undefined
  const initialize = vi.fn((cfg: { callback: (res: GoogleCredentialResponse) => void }) => {
    capturedCallback = cfg.callback
  })
  const prompt = vi.fn()
  const cancel = vi.fn()
  const disableAutoSelect = vi.fn()

  window.google = {
    accounts: { id: { initialize, prompt, cancel, disableAutoSelect } },
  }

  const fetchMock = vi.fn(async (url: string) => {
    const path = new URL(url).pathname
    if (path.endsWith("/api/v1/auth/providers")) {
      return Response.json({
        google: true,
        github: false,
        google_client_id: "651523023212-test.apps.googleusercontent.com",
      })
    }
    if (path.endsWith("/api/v1/auth/oauth/google/one-tap")) {
      return Response.json({
        token: "rookie-jwt-token",
        user: { id: "u-1", email: "alice@example.com", name: "Alice" },
      })
    }
    return Response.json({})
  })
  vi.stubGlobal("fetch", fetchMock)
  window.history.replaceState({}, "", "/")

  render(
    <I18nextProvider i18n={i18n}>
      <AuthProvider>
        <div>Landing</div>
      </AuthProvider>
    </I18nextProvider>
  )

  expect(prompt).not.toHaveBeenCalled()

  await act(async () => {
    await vi.advanceTimersByTimeAsync(ONE_TAP_DELAY_MS)
  })

  expect(initialize).toHaveBeenCalledWith(
    expect.objectContaining({
      client_id: "651523023212-test.apps.googleusercontent.com",
      auto_select: false,
      use_fedcm_for_prompt: true,
    })
  )
  expect(prompt).toHaveBeenCalledTimes(1)

  await act(async () => {
    capturedCallback?.({ credential: "fake-google-id-token" })
    await Promise.resolve()
    await Promise.resolve()
  })

  expect(fetchMock).toHaveBeenCalledWith(
    expect.stringContaining("/api/v1/auth/oauth/google/one-tap"),
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ credential: "fake-google-id-token" }),
    })
  )
  expect(getToken()).toBe("rookie-jwt-token")
  expect(getUser()).toEqual({ id: "u-1", email: "alice@example.com", name: "Alice" })
  expect(nav.navigate).not.toHaveBeenCalled()
})

it("stays silent when suppressed after logout or on non-acquisition routes", async () => {
  const prompt = vi.fn()
  window.google = {
    accounts: {
      id: {
        initialize: vi.fn(),
        prompt,
        cancel: vi.fn(),
        disableAutoSelect: vi.fn(),
      },
    },
  }
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        google: true,
        github: false,
        google_client_id: "cid-1",
      })
    )
  )

  disableGoogleAutoSelect()
  render(
    <I18nextProvider i18n={i18n}>
      <AuthProvider>
        <div>Landing</div>
      </AuthProvider>
    </I18nextProvider>
  )

  await act(async () => {
    await vi.advanceTimersByTimeAsync(ONE_TAP_DELAY_MS * 2)
  })
  expect(prompt).not.toHaveBeenCalled()

  cleanup()
  clearGoogleOneTapSuppression()
  nav.pathname = "/terms"

  render(
    <I18nextProvider i18n={i18n}>
      <AuthProvider>
        <div>Terms</div>
      </AuthProvider>
    </I18nextProvider>
  )

  await act(async () => {
    await vi.advanceTimersByTimeAsync(ONE_TAP_DELAY_MS * 2)
  })
  expect(prompt).not.toHaveBeenCalled()
})
