import {
  useCallback,
  useEffect,
  useState,
  type ReactNode,
} from "react"
import { useNavigate, useRouterState } from "@tanstack/react-router"
import { getUser, getToken, setAuth, isAuthenticated, type AuthUser } from "@/lib/auth"
import { AccountSettingsProvider } from "./settings/AccountSettingsProvider"
import { UNAUTHORIZED_EVENT } from "@/lib/api"
import { consumeLandingCreate } from "@/lib/landingCreate"
import { AuthContext } from "@/lib/auth-context"
import { LoginDialog } from "@/components/LoginDialog"

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setToken] = useState<string | null>(null)
  const [user, setUser] = useState<AuthUser | null>(null)
  const authed = !!token
  const [loginOpen, setLoginOpen] = useState(false)
  const [mounted, setMounted] = useState(false)
  const routerState = useRouterState()
  const pathname = routerState.location.pathname
  const isPublicPath = pathname === "/" || /^\/s\/[^/]+\/?$/.test(pathname)
  const navigate = useNavigate()

  const refreshAuth = useCallback(() => {
    setToken(getToken())
    setUser(getUser())
  }, [])

  useEffect(() => {
    setMounted(true)
    refreshAuth()
  }, [refreshAuth])

  // Any API call that answers 401 (expired/invalid token) clears auth silently
  // on public landing pages; only protected studio routes force re-login.
  useEffect(() => {
    const onUnauthorized = () => {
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

  const shouldBlock = mounted && !isPublicPath && !authed

  useEffect(() => {
    if (shouldBlock) {
      setLoginOpen(true)
    }
  }, [shouldBlock])

  const handleLoginOpenChange = useCallback(
    (open: boolean) => {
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
    [isPublicPath, shouldBlock, navigate]
  )

  const handleLoginSuccess = useCallback(() => {
    refreshAuth()
    // The landing page is marketing-only — a fresh login there has nothing
    // to stay for, so carry the user into the studio. On protected pages the
    // close handler above already keeps the user in place.
    if (isPublicPath) {
      void navigate({ to: "/home" })
    }
  }, [refreshAuth, navigate, isPublicPath])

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
      <LoginDialog
        open={loginOpen}
        onOpenChange={handleLoginOpenChange}
        onSuccess={handleLoginSuccess}
      />
      {shouldBlock && !loginOpen && (
        <div className="fixed inset-0 z-40 bg-background/80 backdrop-blur-sm" />
      )}
    </AuthContext.Provider>
  )
}
