import { createFileRoute } from "@tanstack/react-router"

import en from "@/lib/i18n/locales/en"
import { SOCIAL_CHANNELS } from "@/components/landing/content"
import { ReducedMotionProvider } from "@/components/landing/motion"
import { SkipToContent } from "@/components/landing/SkipToContent"
import { CapabilitiesBento } from "@/components/landing/v2/CapabilitiesBento"
import { getLandingV2Copy } from "@/components/landing/v2/copy"
import { CrewSection } from "@/components/landing/v2/CrewSection"
import { EditorialCraftComparison } from "@/components/landing/v2/EditorialCraftComparison"
import { FilmsMarquee } from "@/components/landing/v2/FilmsMarquee"
import { LandingV2Faq } from "@/components/landing/v2/LandingV2Faq"
import { LandingV2Footer } from "@/components/landing/v2/LandingV2Footer"
import { LandingV2Header } from "@/components/landing/v2/LandingV2Header"
import { LandingV2Hero } from "@/components/landing/v2/LandingV2Hero"
import { StudioShowcaseV2 } from "@/components/landing/v2/StudioShowcaseV2"
import { RemoteMcpSection } from "@/components/landing/v2/RemoteMcpSection"
import { PrecisionEditing } from "@/components/landing/v2/PrecisionEditing"

import { SITE_URL } from "@/lib/publicSite"

function buildStructuredData(description: string): string {
  const landingCopy = getLandingV2Copy("en")
  const sameAs = [
    SOCIAL_CHANNELS.x,
    SOCIAL_CHANNELS.discord,
    SOCIAL_CHANNELS.youtube,
    SOCIAL_CHANNELS.tiktok,
    SOCIAL_CHANNELS.threads,
    SOCIAL_CHANNELS.reddit,
  ].filter(Boolean)

  const graph = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebSite",
        "@id": `${SITE_URL}/#website`,
        name: "Rookie",
        url: SITE_URL,
        inLanguage: "en-US",
        description,
      },
      {
        "@type": "SoftwareApplication",
        "@id": `${SITE_URL}/#software`,
        name: "Rookie",
        alternateName: "Rookie AI Video Editor",
        url: SITE_URL,
        image: `${SITE_URL}/og.png`,
        softwareHelp: `${SITE_URL}/api/v1/agent/skill.md`,
        applicationCategory: "MultimediaApplication",
        applicationSubCategory: "AI Video Editor",
        operatingSystem: "Web",
        description,
        featureList: [
          "Shot selection, narration timing, sound mixing and targeted revisions in one cloud project",
          "Conversational video creation with a timed script, timestamp and box selection, and immutable v1/v2 versions",
          "Zero-credit subject & object matting, motion tracking, planar tracking and corner pinning, and rapid beat-locked montages",
          "Website URL capture to product launch films, pixel-sharp UI rebuilds, high-frame-rate 3D typography, and interactive data visuals",
          "Film-grade color grading, halation, bloom, grain, speed ramps, and layered track mattes",
          "Millisecond alignment to beats and word timestamps with four-bus audio mixing (dialogue, music, SFX, foley), J/L-cuts, and auto-ducking",
          "Sampled frame and audio review, 1080p MP4 delivery and Remote MCP project links for continuing edits in Studio",
        ],
        offers: {
          "@type": "Offer",
          price: "0",
          priceCurrency: "EUR",
          description: "Free signup credits with pay-as-you-go top-ups; no subscription required during beta.",
        },
        ...(sameAs.length > 0 ? { sameAs } : {}),
      },
      {
        "@type": "FAQPage",
        "@id": `${SITE_URL}/#faq`,
        mainEntity: landingCopy.faq.items.map((item) => ({
          "@type": "Question",
          name: item.question,
          acceptedAnswer: {
            "@type": "Answer",
            text: item.answer,
          },
        })),
      },
    ],
  }
  return JSON.stringify(graph).replace(/</g, "\\u003c")
}

export const Route = createFileRoute("/")({
  head: () => {
    // Both UI languages share one public URL and one English preview.
    const copy = en.landing.meta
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
        { property: "og:locale", content: "en_US" },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: copy.title },
        { name: "twitter:description", content: copy.description },
        { name: "twitter:image", content: `${SITE_URL}/og.png` },
      ],
      links: [
        { rel: "canonical", href: `${SITE_URL}/` },
        { rel: "help", type: "text/markdown", href: `${SITE_URL}/api/v1/agent/skill.md`, title: "Rookie Skill and MCP setup" },
        { rel: "alternate", type: "text/plain", href: `${SITE_URL}/llms.txt`, title: "LLM Summary" },
        // The locale rides a cookie, not the URL — alternates point at the
        // same page so crawlers know both languages live here.
        { rel: "alternate", hrefLang: "en", href: SITE_URL },
        { rel: "alternate", hrefLang: "zh", href: SITE_URL },
        { rel: "alternate", hrefLang: "x-default", href: SITE_URL },
      ],
      scripts: [
        {
          type: "application/ld+json",
          children: buildStructuredData(copy.description),
        },
      ],
    }
  },
  component: LandingPage,
})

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
          <EditorialCraftComparison />
          <CrewSection />
          <CapabilitiesBento />
          <PrecisionEditing />
          <RemoteMcpSection />
          <LandingV2Faq />
        </main>
        <LandingV2Footer />
      </div>
    </ReducedMotionProvider>
  )
}
