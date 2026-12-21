import { useEffect, useId, useRef, useState } from "react"
import { Trans, useTranslation } from "react-i18next"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { toast } from "sonner"
import { ArrowLeft, ArrowRight, ExternalLink, X } from "@/components/ui/icons"

import { Button } from "@/components/ui/button-clean"
import { Dialog } from "@/components/ui/dialog-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import { OtpInput } from "@/components/ui/otp-input-clean"
import { TextField } from "@/components/ui/text-field-clean"
import { LEGAL_LINKS } from "@/components/landing/content"
import { LogoMark } from "@/components/LogoMark"

import { API_URL, apiPost, errorDetail } from "@/lib/api"
import { setAuth } from "@/lib/auth"
import { desktopBridge, type DesktopOAuthProvider } from "@/lib/desktop"
import {
  fetchOAuthProviders,
  getCachedOAuthProviders,
  type OAuthProviders,
} from "@/lib/googleOneTap"
import { oauthNextPath } from "@/lib/landingCreate"

function GoogleMark() {
  return (
    <svg viewBox="0 0 18 18" className="size-4" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62Z"
      />
      <path
        fill="#34A853"
        d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18Z"
      />
      <path
        fill="#FBBC05"
        d="M3.97 10.72A5.4 5.4 0 0 1 3.69 9c0-.6.1-1.18.28-1.72V4.95H.96A9 9 0 0 0 0 9c0 1.45.35 2.83.96 4.05l3.01-2.33Z"
      />
      <path
        fill="#EA4335"
        d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58Z"
      />
    </svg>
  )
}

function GithubMark() {
  return (
    <svg viewBox="0 0 16 16" className="size-4 fill-current" aria-hidden="true">
      <path d="M8 0C3.58 0 0 3.58 0 8a8 8 0 0 0 5.47 7.59c.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.65 7.65 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8 8 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  )
}

const CODE_LENGTH = 6
const RESEND_COOLDOWN_SECONDS = 60

interface LoginDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSuccess?: () => void
  surface?: "modal" | "desktop"
}

export function LoginDialog({ open, onOpenChange, onSuccess, surface = "modal" }: LoginDialogProps) {
  const { t } = useTranslation()
  const [email, setEmail] = useState("")
  const [step, setStep] = useState<"email" | "code">("email")
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [loading, setLoading] = useState<"send" | "verify" | null>(null)
  const [code, setCode] = useState("")
  const descriptionId = useId()
  const reduceMotion = useReducedMotion()
  const [resendAt, setResendAt] = useState(0)
  const [now, setNow] = useState(0)
  const countdown = Math.max(0, Math.ceil((resendAt - now) / 1000))
  const [attempt, setAttempt] = useState(0)
  const [providers, setProviders] = useState<OAuthProviders>(
    () => getCachedOAuthProviders() ?? { google: false, github: false, googleClientId: null }
  )
  const pending = useRef<AbortController | null>(null)
  const sentToThisEmail = sentTo !== null && sentTo === email.trim()
  // Desktop app: OAuth runs in the system browser and returns through the rookie:// handler.
  const [browserLogin, setBrowserLogin] = useState<DesktopOAuthProvider | null>(null)

  useEffect(() => {
    if (!open) setBrowserLogin(null)
  }, [open])
  useEffect(() => {
    const auth = desktopBridge()?.auth
    if (!auth) return
    return auth.onError((reason) => {
      setBrowserLogin(null)
      if (reason !== "cancelled") toast.error(t("login.oauthFailed"))
    })
  }, [t])

  useEffect(() => () => pending.current?.abort(), [])
  useEffect(() => {
    if (!open) return
    let active = true
    void fetchOAuthProviders().then((resolved) => {
      if (active) setProviders(resolved)
    })
    return () => {
      active = false
    }
  }, [open])
  useEffect(() => {
    if (!resendAt) return
    const timer = setInterval(() => {
      const time = Date.now()
      setNow(time)
      if (time >= resendAt) setResendAt(0)
    }, 1000)
    return () => clearInterval(timer)
  }, [resendAt])

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      pending.current?.abort()
      pending.current = null
      setEmail("")
      setStep("email")
      setSentTo(null)
      setCode("")
      setResendAt(0)
      setLoading(null)
      setBrowserLogin(null)
    }
    onOpenChange(next)
  }

  const sendCode = async () => {
    const address = email.trim()
    if (!address || pending.current) return
    const request = new AbortController()
    pending.current = request
    setLoading("send")
    try {
      const res = await apiPost(
        "/api/v1/auth/send-code",
        { email: address },
        { toast: false, signal: request.signal },
      )
      if (!res.ok) {
        const message = errorDetail(await res.json().catch(() => null), t("login.sendFailed"))
        if (!request.signal.aborted) toast.error(message)
        return
      }
      if (request.signal.aborted) return
      setSentTo(address)
      setStep("code")
      setCode("")
      setAttempt((n) => n + 1)
      const time = Date.now()
      setNow(time)
      setResendAt(time + RESEND_COOLDOWN_SECONDS * 1000)
    } catch {
      if (!request.signal.aborted) toast.error(t("common.networkError"))
    } finally {
      if (pending.current === request) {
        pending.current = null
        setLoading(null)
      }
    }
  }

  const verify = async (code: string) => {
    if (code.length !== CODE_LENGTH || !sentTo || pending.current) return
    const request = new AbortController()
    pending.current = request
    setLoading("verify")
    try {
      const res = await apiPost(
        "/api/v1/auth/verify-code",
        { email: sentTo, code },
        { toast: false, signal: request.signal },
      )
      if (!res.ok) {
        const message = errorDetail(await res.json().catch(() => null), t("login.verifyFailed"))
        if (!request.signal.aborted) {
          toast.error(message)
          setCode("")
          setAttempt((n) => n + 1)
        }
        return
      }
      const data = await res.json()
      if (request.signal.aborted) return
      setAuth(data.token, data.user)
      handleOpenChange(false)
      onSuccess?.()
    } catch {
      if (!request.signal.aborted) toast.error(t("common.networkError"))
    } finally {
      if (pending.current === request) {
        pending.current = null
        setLoading(null)
      }
    }
  }

  const resend = sentToThisEmail && (
    <p className="text-center text-xs text-muted-foreground">
      {t("login.didntReceive")}{" "}
      {countdown > 0 ? (
        <span className="tabular-nums">{t("login.resendIn", { count: countdown })}</span>
      ) : (
        <button
          type="button"
          className="rounded-md font-medium text-foreground underline-offset-2 hover:underline"
          disabled={loading !== null}
          onClick={sendCode}
        >
          {t(loading === "send" ? "login.sending" : "login.resendCode")}
        </button>
      )}
    </p>
  )

  const isEmail = step === "email"
  const title = browserLogin ? t("login.desktop.waitingTitle") : t(isEmail ? "login.title" : "login.codeTitle")
  const complete = code.length === CODE_LENGTH
  const hasSocial = providers.google || providers.github
  const providerName = browserLogin === "github" ? "GitHub" : "Google"

  const startOAuth = (provider: "google" | "github") => {
    if (typeof window === "undefined") return
    const desktopAuth = desktopBridge()?.auth
    if (desktopAuth) {
      setBrowserLogin(provider)
      desktopAuth.startBrowserLogin(provider).catch(() => {
        setBrowserLogin(null)
        toast.error(t("login.oauthFailed"))
      })
      return
    }
    const nextPath = oauthNextPath(window.location.pathname)
    const origin = API_URL.trim().replace(/\/+$/, "") || window.location.origin
    window.location.assign(`${origin}/api/v1/auth/oauth/${provider}/start?next=${encodeURIComponent(nextPath)}`)
  }

  const cardBody = (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={browserLogin ? "browser" : step}
        initial={{ opacity: 0, y: reduceMotion ? 0 : 8 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: reduceMotion ? 0 : -8 }}
        transition={{ duration: reduceMotion ? 0 : 0.18 }}
        className="flex flex-col items-center text-center"
      >
        {surface === "desktop" ? <LogoMark className="mb-4 size-9" /> : null}
        <h2 className="text-2xl font-semibold tracking-tight text-foreground">{title}</h2>
        <p
          id={descriptionId}
          className="mt-2 max-w-[320px] text-sm leading-relaxed wrap-anywhere text-muted-foreground"
        >
          {browserLogin ? (
            t("login.desktop.waitingBody", { provider: providerName })
          ) : isEmail ? (
            t("login.subtitle")
          ) : (
            <Trans
              i18nKey="login.codeSubtitle"
              values={{ email: sentTo }}
              components={{ b: <span className="font-medium text-foreground" /> }}
            />
          )}
        </p>
        {browserLogin ? (
          <div className="mt-6 grid w-full gap-2.5">
            <Button
              variant="secondary"
              size="lg"
              className="w-full"
              icon={<ExternalLink className="size-4" />}
              onClick={() => startOAuth(browserLogin)}
            >
              {t("login.desktop.reopenBrowser")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              icon={<ArrowLeft className="size-3.5" />}
              onClick={() => setBrowserLogin(null)}
            >
              {t("login.backToSignIn")}
            </Button>
          </div>
        ) : isEmail ? (
          <form
            className="mt-6 grid w-full gap-3.5 text-left"
            onSubmit={(e) => {
              e.preventDefault()
              if (sentToThisEmail) setStep("code")
              else void sendCode()
            }}
          >
            <TextField
              aria-label={t("login.emailLabel")}
              id="login-email"
              type="email"
              size="lg"
              autoComplete="email"
              required
              autoFocus
              data-autofocus
              placeholder={t("login.emailPlaceholder")}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={loading !== null}
            />
            <Button
              type="submit"
              size="lg"
              className="w-full"
              loading={loading === "send"}
              iconRight={sentToThisEmail ? <ArrowRight className="size-4" /> : undefined}
              disabled={!email.trim() || loading !== null}
            >
              {t(loading === "send" ? "login.sending" : sentToThisEmail ? "login.enterCode" : "login.sendCode")}
            </Button>
            {hasSocial && (
              <>
                <div className="my-1 flex items-center gap-3">
                  <span className="h-px flex-1 bg-border" />
                  <span className="text-xs text-muted-foreground">{t("login.orDivider")}</span>
                  <span className="h-px flex-1 bg-border" />
                </div>
                <div className="grid gap-2.5">
                  {providers.google && (
                    <Button
                      variant="secondary"
                      size="lg"
                      className="w-full"
                      icon={<GoogleMark />}
                      disabled={loading !== null}
                      onClick={() => startOAuth("google")}
                    >
                      {t("login.continueWithGoogle")}
                    </Button>
                  )}
                  {providers.github && (
                    <Button
                      variant="secondary"
                      size="lg"
                      className="w-full"
                      icon={<GithubMark />}
                      disabled={loading !== null}
                      onClick={() => startOAuth("github")}
                    >
                      {t("login.continueWithGithub")}
                    </Button>
                  )}
                </div>
              </>
            )}
            <p className="mx-auto mt-1 max-w-[300px] text-center text-xs leading-relaxed text-muted-foreground">
              <Trans
                i18nKey="login.legalNotice"
                components={{
                  terms: (
                    <a
                      href={LEGAL_LINKS.terms}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline underline-offset-2 transition-colors hover:text-foreground"
                    />
                  ),
                  privacy: (
                    <a
                      href={LEGAL_LINKS.privacy}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline underline-offset-2 transition-colors hover:text-foreground"
                    />
                  ),
                }}
              />
            </p>
          </form>
        ) : (
          <>
            <form
              className="mt-6 grid w-full gap-5"
              onSubmit={(e) => {
                e.preventDefault()
                void verify(code)
              }}
            >
              <OtpInput
                key={attempt}
                value={code}
                onChange={setCode}
                onComplete={verify}
                length={CODE_LENGTH}
                inputLabel={t("login.codeLabel")}
                verifyingLabel={t("login.verifying")}
                separator
                align="center"
                autoFocus
                resendIn={0}
                disabled={loading === "send"}
                status={loading === "verify" ? "verifying" : "idle"}
              />
              <Button
                type="submit"
                size="lg"
                className="w-full"
                loading={loading === "verify"}
                disabled={!complete || loading !== null}
              >
                {t(loading === "verify" ? "login.verifying" : complete ? "login.verifyAndLogin" : "login.enterAllDigits")}
              </Button>
            </form>
            <div className="mt-4">{resend}</div>
            <div className="mt-2">
              <Button
                variant="ghost"
                size="sm"
                icon={<ArrowLeft className="size-3.5" />}
                disabled={loading !== null}
                onClick={() => {
                  setCode("")
                  setStep("email")
                }}
              >
                {t("login.backToSignIn")}
              </Button>
            </div>
          </>
        )}
      </motion.div>
    </AnimatePresence>
  )

  if (surface === "desktop") {
    if (!open) return null
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        aria-describedby={descriptionId}
        data-slot="desktop-signin"
        className="fixed inset-0 z-50 flex flex-col bg-[#0c0c0e] text-foreground select-none"
      >
        <div className="desktop-drag-region h-10 shrink-0" />
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <div className="w-full max-w-[380px] rounded-xl border border-white/[0.08] bg-[#131316] px-7 py-8">
            {cardBody}
          </div>
        </div>
      </div>
    )
  }

  return (
    <Dialog
      open={open}
      onOpenChange={handleOpenChange}
      fullscreen
      className="login-modal"
      title={title}
      aria-describedby={descriptionId}
    >
      <div className="overlay-surface relative max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-[400px] overflow-y-auto rounded-xl border border-subtle px-7 pt-9 pb-7 text-foreground">
        {cardBody}
        <div className="absolute end-2.5 top-2.5">
          <IconButton label={t("common.close")} icon={<X className="size-4" />} onClick={() => handleOpenChange(false)} />
        </div>
      </div>
    </Dialog>
  )
}
