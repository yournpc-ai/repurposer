import { useEffect } from "react"
import { HeadContent, Scripts, createRootRoute, Outlet } from "@tanstack/react-router"
import { createServerFn } from "@tanstack/react-start"
import { TanStackRouterDevtoolsPanel } from "@tanstack/react-router-devtools"
import { TanStackDevtools } from "@tanstack/react-devtools"
import { Toaster } from "@/components/ui/sonner"
import { I18nProvider } from "@/lib/i18n/I18nProvider"
import { ThemeProvider } from "@/lib/theme/ThemeProvider"

import { AuthProvider } from "@/components/AuthProvider"
import { SettingsDialogProvider } from "@/components/settings/SettingsDialog"
import {
  DesktopShellProvider,
  desktopPlatformFromUserAgent,
  detectDesktopOnClient,
  isDesktopUserAgent,
  type DesktopPlatform,
} from "@/lib/desktop"
import { LANG_COOKIE, normalizeLocale, readLangCookie, type Locale } from "@/lib/i18n"
import enLocale from "@/lib/i18n/locales/en"
import zhLocale from "@/lib/i18n/locales/zh"
import appCss from "../styles.css?url"

interface RootLoaderData {
  lang: Locale | null
  isDesktop: boolean
  desktopPlatform: DesktopPlatform | null
}

// Server-module imports are denied in the client bundle (import-protection),
// even behind a dynamic import — the cookie/UA read crosses via a server fn,
// whose handler is eliminated from the client build.
const readRootShellOnServer = createServerFn({ method: "GET" }).handler(
  async (): Promise<RootLoaderData> => {
    const { getCookie, getRequestHeader } = await import("@tanstack/react-start/server")
    const ua = getRequestHeader("user-agent")
    const isDesktop = isDesktopUserAgent(ua)
    return {
      lang: normalizeLocale(getCookie(LANG_COOKIE)),
      isDesktop,
      desktopPlatform: isDesktop ? desktopPlatformFromUserAgent(ua) : null,
    }
  },
)

export const Route = createRootRoute({
  loader: async (): Promise<RootLoaderData> => {
    // SSR: read the language cookie + RookieDesktop UA so the server renders the
    // exact language and desktop shell on first paint without flash or mismatch.
    if (typeof document === "undefined") {
      return await readRootShellOnServer()
    }
    const desktop = detectDesktopOnClient()
    return {
      lang: readLangCookie(),
      isDesktop: desktop.isDesktop,
      desktopPlatform: desktop.platform,
    }
  },
  head: ({ loaderData }) => {
    const copy = loaderData?.lang === "zh" ? zhLocale.landing.meta : enLocale.landing.meta
    return {
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: copy.title },
      { name: "description", content: copy.description },
      { name: "google-site-verification", content: "0ZGVkJx8VbgP4NnBfuaW44is7mVxyqOZizmB57g7Juk" },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      // Brand icons: SVG (dark-mode aware) for modern browsers, PNG fallbacks
      // for Safari tabs, apple-touch for iOS. Source of truth: LogoMark.tsx.
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
      { rel: "icon", type: "image/png", sizes: "32x32", href: "/icon-32.png" },
      { rel: "icon", type: "image/png", sizes: "16x16", href: "/icon-16.png" },
      { rel: "apple-touch-icon", href: "/icon-180.png" },
      { rel: "manifest", href: "/manifest.json" },
    ],
    scripts: [
      {
        children: `
          (function(){
            try {
              const theme = localStorage.getItem('repurposer-theme') || 'dark';
              const resolved = theme === 'system'
                ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
                : theme;
              if (resolved !== 'dark') document.documentElement.classList.remove('dark');
              else document.documentElement.classList.add('dark');
            } catch(e){}
          })();
        `,
      },
    ],
  }
  },
  component: RootComponent,
  shellComponent: RootDocument,
})

function RootComponent() {
  const { lang, isDesktop, desktopPlatform } = Route.useLoaderData()
  useEffect(() => {
    const timers = new WeakMap<Element, number>()
    const onScroll = (event: Event) => {
      const target = event.target === document ? document.documentElement : event.target
      if (!(target instanceof Element)) return
      if (!target.hasAttribute("data-scrolling")) {
        target.setAttribute("data-scrolling", "")
      }
      const prev = timers.get(target)
      if (prev !== undefined) window.clearTimeout(prev)
      timers.set(
        target,
        window.setTimeout(() => {
          target.removeAttribute("data-scrolling")
          timers.delete(target)
        }, 800),
      )
    }
    document.addEventListener("scroll", onScroll, { capture: true, passive: true })
    return () => document.removeEventListener("scroll", onScroll, { capture: true })
  }, [])
  return (
    <DesktopShellProvider value={{ isDesktop, platform: desktopPlatform }}>
      <ThemeProvider>
        <I18nProvider lang={lang}>
          <AuthProvider>
            <SettingsDialogProvider>
              <Outlet />
            </SettingsDialogProvider>
            <Toaster />
          </AuthProvider>
        </I18nProvider>
      </ThemeProvider>
    </DesktopShellProvider>
  )
}

function RootDocument({ children }: { children: React.ReactNode }) {
  // SSR renders in the cookie language — the document element must say the
  // same (search engines / screen readers read this, never the i18n state).
  const { lang, isDesktop, desktopPlatform } = Route.useLoaderData()
  return (
    <html
      lang={lang ?? "en"}
      className="dark"
      data-desktop={isDesktop ? "true" : undefined}
      data-desktop-platform={isDesktop && desktopPlatform ? desktopPlatform : undefined}
      suppressHydrationWarning
    >
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        {import.meta.env.DEV && import.meta.env.VITE_ROUTER_DEVTOOLS === "1" && (
          <TanStackDevtools
            config={{ position: "bottom-right" }}
            plugins={[{ name: "Tanstack Router", render: <TanStackRouterDevtoolsPanel /> }]}
          />
        )}
        <Scripts />
      </body>
    </html>
  )
}
