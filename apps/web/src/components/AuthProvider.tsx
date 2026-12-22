import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { useNavigate, useRouterState } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import { getUser, getToken, setAuth, isAuthenticated, type AuthUser } from "@/lib/auth"
import { AccountSettingsProvider } from "./settings/AccountSettingsProvider"
import { apiPost, UNAUTHORIZED_EVENT } from "@/lib/api"
import {
  cancelGoogleOneTap,
  clearGoogleOneTapSuppression,
  fetchOAuthProviders,
  isGoogleOneTapSuppressed,
  loadGoogleIdentityScript,
  ONE_TAP_DELAY_MS,
  shouldShowGoogleOneTap,
} from "@/lib/googleOneTap"
import { consumeLandingCreate } from "@/lib/landingCreate"
import { AuthContext } from "@/lib/auth-context"
import { desktopBridge, useDesktopShell } from "@/lib/desktop"
import { LoginDialog } from "@/components/LoginDialog"

export function AuthProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation()
  const { isDesktop } = useDesktopShell()
  const [token, setToken] = useState<string | null>(null)
  const [user, setUser] = useState<AuthUser | null>(null)
  const authed = !!token
  const [loginOpen, setLoginOpen] = useState(false)
  const [mounted, setMounted] = useState(false)
  const [exchangingOAuth, setExchangingOAuth] = useState(false)
  const exchangingRef = useRef(false)
  const oauthStartedRef = useRef(false)
  const routerState = useRouterState()
  const pathname = routerState.location.pathname
  const isPublicPath =
    pathname === "/" ||
    /^\/s\/[^/]+\/?$/.test(pathname) ||
    /^\/v\/[^/]+\/?$/.test(pathname) ||
    /^\/(terms|privacy)\/?$/.test(pathname) ||
    /^\/desktop\/auth-complete\/?$/.test(pathname)
  const navigate = useNavigate()

  const refreshAuth = useCallback(() => {
    setToken(getToken())
    setUser(getUser())
  }, [])

  // Mount + social OAuth callback (?oauth_code=...) in one atomic step so
  // `exchangingOAuth` is raised in the exact same batch as `mounted` and never
  // flashes LoginDialog for a single frame (including under React StrictMode).
  useEffect(() => {
    refreshAuth()
    if (typeof window === "undefined") {
      setMounted(true)
      return
    }
    const url = new URL(window.location.href)
    const oauthCode = url.searchParams.get("oauth_code")
    const authError = url.searchParams.get("auth_error")

    if (!oauthCode && !authError) {
      setMounted(true)
      return
    }

    url.searchParams.delete("oauth_code")
    url.searchParams.delete("auth_error")
    window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`)

    if (authError) {
      setMounted(true)
      if (authError !== "cancelled") {
        toast.error(t("login.oauthFailed"))
      }
      return
    }
    if (!oauthCode || oauthStartedRef.current) {
      setMounted(true)
      return
    }

    oauthStartedRef.current = true
    exchangingRef.current = true
    setExchangingOAuth(true)
    setMounted(true)

    void (async () => {
      try {
        const res = await apiPost("/api/v1/auth/oauth/exchange", { code: oauthCode }, { toast: false })
        if (!res.ok) {
          toast.error(t("login.oauthFailed"))
          return
        }
        const data = (await res.json()) as { token: string; user: AuthUser }
        clearGoogleOneTapSuppression()
        setAuth(data.token, data.user)
        refreshAuth()
        setLoginOpen(false)
        const pathname = window.location.pathname
        if (pathname === "/" || /^\/s\/[^/]+\/?$/.test(pathname)) {
          void navigate({ to: "/home" })
        }
      } catch {
        toast.error(t("login.oauthFailed"))
      } finally {
        exchangingRef.current = false
        setExchangingOAuth(false)
      }
    })()
  }, [navigate, refreshAuth, t])

  // Rookie Desktop: browser OAuth completes in the system browser, and the desktop app
  // exchanges the PKCE-bound code and hands the session to this page.
  useEffect(() => {
    const auth = desktopBridge()?.auth
    if (!auth) return
    return auth.onSession(({ token: nextToken, user: nextUser }) => {
      clearGoogleOneTapSuppression()
      setAuth(nextToken, nextUser)
      refreshAuth()
      setLoginOpen(false)
      const current = window.location.pathname
      if (current === "/" || /^\/s\/[^/]+\/?$/.test(current)) void navigate({ to: "/home" })
    })
  }, [navigate, refreshAuth])

  // Keep Desktop's Plan A local-model relay tunnel synchronized with the active session.
  useEffect(() => {
    const models = desktopBridge()?.models
    if (!models) return
    void models.syncAuth(token).catch(() => undefined)
  }, [token])

  // Any API call that answers 401 (expired/invalid token) clears auth silently
  // on public landing pages; only protected studio routes force re-login.
  useEffect(() => {
    const onUnauthorized = () => {
      if (exchangingRef.current) return
      refreshAuth()
      if (!isPublicPath) {
        setLoginOpen(true)
      }
    }
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized)
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized)
  }, [refreshAuth, isPublicPath])

  const requireAuth = useCallback(
    async (callback?: () => void | Promise<void>) => {
      if (isAuthenticated()) {
        await callback?.()
      } else {
        setLoginOpen(true)
      }
    },
    []
  )

  const shouldBlock = mounted && !isPublicPath && !authed && !exchangingOAuth

  useEffect(() => {
    if (shouldBlock) {
      setLoginOpen(true)
    }
  }, [shouldBlock])

  const handleLoginOpenChange = useCallback(
    (open: boolean) => {
      if (!open && isDesktop && shouldBlock && !isAuthenticated()) return
      setLoginOpen(open)
      // Bounce home only when the dialog closed WITHOUT a login. `shouldBlock`
      // is stale here on the success path (setAuth → close → refreshAuth:
      // the authed state refreshes after this callback), so read the storage
      // synchronously — setAuth has already landed by the time we close.
      if (!open && !isAuthenticated()) {
        if (isPublicPath) consumeLandingCreate()
        if (shouldBlock) navigate({ to: "/" })
      }
    },
    [isDesktop, isPublicPath, shouldBlock, navigate]
  )

  const handleLoginSuccess = useCallback(() => {
    clearGoogleOneTapSuppression()
    refreshAuth()
    // The landing page is marketing-only — a fresh login there has nothing
    // to stay for, so carry the user into the studio. On protected pages the
    // close handler above already keeps the user in place.
    if (isPublicPath) {
      void navigate({ to: "/home" })
    }
  }, [refreshAuth, navigate, isPublicPath])

  // Restrained Google One Tap: only on unauthenticated landing/showcase visits,
  // delayed past first paint, non-blocking when Google is unreachable, never
  // overlapping LoginDialog, and suppressed for the session after manual logout.
  useEffect(() => {
    if (
      !mounted ||
      authed ||
      loginOpen ||
      exchangingOAuth ||
      desktopBridge() !== null ||
      !shouldShowGoogleOneTap(pathname) ||
      isGoogleOneTapSuppressed()
    ) {
      cancelGoogleOneTap()
      return
    }

    let cancelled = false
    const timer = window.setTimeout(() => {
      void (async () => {
        const providers = await fetchOAuthProviders()
        if (cancelled || !providers.google || !providers.googleClientId) return

        const gsi = await loadGoogleIdentityScript()
        if (cancelled || !gsi || isAuthenticated() || exchangingRef.current) return

        try {
          gsi.initialize({
            client_id: providers.googleClientId,
            auto_select: false,
            cancel_on_tap_outside: true,
            context: "signin",
            use_fedcm_for_prompt: true,
            itp_support: true,
            callback: ({ credential }) => {
              if (!credential || isAuthenticated() || exchangingRef.current) return
              exchangingRef.current = true
              setExchangingOAuth(true)
              void (async () => {
                try {
                  const res = await apiPost(
                    "/api/v1/auth/oauth/google/one-tap",
                    { credential },
                    { toast: false }
                  )
                  if (!res.ok) {
                    toast.error(t("login.oauthFailed"))
                    return
                  }
                  const data = (await res.json()) as { token: string; user: AuthUser }
                  clearGoogleOneTapSuppression()
                  setAuth(data.token, data.user)
                  refreshAuth()
                  setLoginOpen(false)
                } catch {
                  toast.error(t("login.oauthFailed"))
                } finally {
                  exchangingRef.current = false
                  setExchangingOAuth(false)
                }
              })()
            },
          })
          gsi.prompt()
        } catch {
          // One Tap is strictly progressive enhancement; stay silent on SDK failure.
        }
      })()
    }, ONE_TAP_DELAY_MS)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
      cancelGoogleOneTap()
    }
  }, [mounted, authed, loginOpen, exchangingOAuth, pathname, refreshAuth, t])

  return (
    <AuthContext.Provider
      value={{
        isAuthenticated: authed,
        user,
        updateUser: (updated) => {
          if (!token || getToken() !== token || getUser()?.id !== updated.id) return
          setAuth(token, updated)
          setUser(updated)
        },
        loginOpen,
        setLoginOpen,
        requireAuth,
        refreshAuth,
      }}
    >
      <AccountSettingsProvider token={token}>{children}</AccountSettingsProvider>
      {isDesktop && !mounted && !isPublicPath ? (
        <div aria-hidden="true" className="fixed inset-0 z-[60] bg-background" />
      ) : null}
      <LoginDialog
        open={loginOpen || (isDesktop && shouldBlock)}
        onOpenChange={handleLoginOpenChange}
        onSuccess={handleLoginSuccess}
        surface={isDesktop && shouldBlock ? "desktop" : "modal"}
      />
      {shouldBlock && !loginOpen && !isDesktop && (
        <div className="fixed inset-0 z-40 bg-background/80 backdrop-blur-sm" />
      )}
    </AuthContext.Provider>
  )
}
