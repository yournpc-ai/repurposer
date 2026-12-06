import { createFileRoute } from "@tanstack/react-router"

import en from "@/lib/i18n/locales/en"
import zhLocale from "@/lib/i18n/locales/zh"
import { ReducedMotionProvider } from "@/components/landing/motion"
import { SkipToContent } from "@/components/landing/SkipToContent"
import { CapabilitiesBento } from "@/components/landing/v2/CapabilitiesBento"
import { CrewSection } from "@/components/landing/v2/CrewSection"
import { FilmsMarquee } from "@/components/landing/v2/FilmsMarquee"
import { LandingV2Faq } from "@/components/landing/v2/LandingV2Faq"
import { LandingV2Footer } from "@/components/landing/v2/LandingV2Footer"
import { LandingV2Header } from "@/components/landing/v2/LandingV2Header"
import { LandingV2Hero } from "@/components/landing/v2/LandingV2Hero"
import { StudioShowcaseV2 } from "@/components/landing/v2/StudioShowcaseV2"
import { WorkflowSteps } from "@/components/landing/v2/WorkflowSteps"

export const Route = createFileRoute("/")({
  head: (ctx) => {
    // Meta follows the SSR language (root loader's cookie read) so crawlers
    // and share cards get the same language the user would see. Client-side
    // re-runs fall back to EN — crawlers only ever read the SSR payload.
    // ctx.matches is typed to this route alone; widen to reach the root match.
    const matches = ctx.matches as ReadonlyArray<{
      routeId: string
      loaderData?: { lang?: string | null }
    }>
    const rootLoaderData = matches.find((m) => m.routeId === "__root__")
      ?.loaderData
    const zh = rootLoaderData?.lang === "zh"
    const copy = zh ? zhLocale.landing.meta : en.landing.meta
    return {
      meta: [
        { title: copy.title },
        { name: "description", content: copy.description },
        { property: "og:type", content: "website" },
        { property: "og:site_name", content: "Rookie" },
        { property: "og:url", content: SITE_URL },
        { property: "og:title", content: copy.title },
        { property: "og:description", content: copy.description },
        { property: "og:image", content: `${SITE_URL}/og.png` },
        { property: "og:image:width", content: "1200" },
        { property: "og:image:height", content: "630" },
        { property: "og:locale", content: zh ? "zh_CN" : "en_US" },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: copy.title },
        { name: "twitter:description", content: copy.description },
        { name: "twitter:image", content: `${SITE_URL}/og.png` },
      ],
      links: [
        { rel: "canonical", href: SITE_URL },
        // The locale rides a cookie, not the URL — alternates point at the
        // same page so crawlers know both languages live here.
        { rel: "alternate", hrefLang: "en", href: SITE_URL },
        { rel: "alternate", hrefLang: "zh", href: SITE_URL },
        { rel: "alternate", hrefLang: "x-default", href: SITE_URL },
      ],
    }
  },
  component: LandingPage,
})

const SITE_URL = "https://repurposer.ai"

function LandingPage() {
  return (
    <ReducedMotionProvider>
      <div id="top" className="lv2-page min-h-svh">
        <SkipToContent />
        <LandingV2Header />
        <main id="main-content">
          <LandingV2Hero />
          <StudioShowcaseV2 />
          <FilmsMarquee />
          <CrewSection />
          <CapabilitiesBento />
          <WorkflowSteps />
          <LandingV2Faq />
        </main>
        <LandingV2Footer />
      </div>
    </ReducedMotionProvider>
  )
}
