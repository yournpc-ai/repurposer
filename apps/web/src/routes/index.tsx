import { createFileRoute } from "@tanstack/react-router"

import en from "@/lib/i18n/locales/en"
import { SOCIAL_CHANNELS, SUPPORT_EMAIL } from "@/components/landing/content"
import { ReducedMotionProvider } from "@/components/landing/motion"
import { SkipToContent } from "@/components/landing/SkipToContent"
import { CapabilitiesBento } from "@/components/landing/v2/CapabilitiesBento"
import { getLandingV2Copy } from "@/components/landing/v2/copy"
import { CrewSection } from "@/components/landing/v2/CrewSection"
import { FilmsMarquee } from "@/components/landing/v2/FilmsMarquee"
import { LandingV2Faq } from "@/components/landing/v2/LandingV2Faq"
import { LandingV2Footer } from "@/components/landing/v2/LandingV2Footer"
import { LandingV2Header } from "@/components/landing/v2/LandingV2Header"
import { LandingV2Hero } from "@/components/landing/v2/LandingV2Hero"
import { StudioShowcaseV2 } from "@/components/landing/v2/StudioShowcaseV2"
import { PrecisionEditing } from "@/components/landing/v2/PrecisionEditing"

import { LEGAL_CONFIG } from "@/lib/legal"
import { SITE_URL } from "@/lib/publicSite"

function buildStructuredData(description: string): string {
  const landingCopy = getLandingV2Copy("en")
  const canonicalUrl = `${SITE_URL}/`
  const orgName = LEGAL_CONFIG.operatorNameEn.startsWith("[")
    ? "Rookie"
    : LEGAL_CONFIG.operatorNameEn
  const sameAs = [
    "https://github.com/sylasxu/rookie-mcp",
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
        "@type": "Organization",
        "@id": `${SITE_URL}/#organization`,
        name: orgName,
        alternateName: "Rookie",
        url: canonicalUrl,
        logo: {
          "@type": "ImageObject",
          url: `${SITE_URL}/icon-512.png`,
          width: 512,
          height: 512,
        },
        ...(SUPPORT_EMAIL ? { email: SUPPORT_EMAIL } : {}),
        ...(sameAs.length > 0 ? { sameAs } : {}),
      },
      {
        "@type": "WebSite",
        "@id": `${SITE_URL}/#website`,
        name: "Rookie",
        url: canonicalUrl,
        inLanguage: "en-US",
        description,
        publisher: { "@id": `${SITE_URL}/#organization` },
      },
      {
        "@type": "SoftwareApplication",
        "@id": `${SITE_URL}/#software`,
        name: "Rookie",
        alternateName: "Rookie AI Video Editor",
        url: canonicalUrl,
        image: `${SITE_URL}/og.png`,
        softwareHelp: `${SITE_URL}/api/v1/agent/skill.md`,
        applicationCategory: "MultimediaApplication",
        applicationSubCategory: "AI Video Editor",
        operatingSystem: "Web",
        description,
        publisher: { "@id": `${SITE_URL}/#organization` },
        featureList: [
          "AI-native cloud video engine with After Effects–class motion graphics, Studio WebGPU/TSL + path-traced 3D, DaVinci-class OKLCH film grading, and four-bus DAW audio built in—no local Adobe/CapCut install or external-editor MCP plugins required",
          "RAM-4 Emotion × Story computational filmmaking engine: continuous Valence × Arousal arcs, beat-level causal shifts, 6 classic narrative shapes (+ calm steady exemption), <5ms 24×24 SSM stagnation detection, and pre-render D3 affective blueprint",
          "Perceptual OKLCH color pipeline with Tinted Neutrals, lossless curated looks, per-film cool/warm @theme slots, film halation, bloom, grain, and anti-slop color telemetry",
          "Studio WebGPU + Three.js TSL shaders, offline physical path tracing with built-in 1.8 MB Intel OIDN denoising (seamless WebGL2 fallback), zero-credit CC0 .glb 3D library, track mattes, corner-pin tracking, and zero-credit subject matting in Studio",
          "AI-native four-bus DAW audio: ACE-Step 1.5 with 0.35s 4-stem arrangement, Qwen3-TTS with 50ms forced word alignment, 0ms vacuum windows, equal-power crossfades, J/L-cuts, and deterministic -16.0 LUFS mastering",
          "60fps Playwright website URL capture to product launch films, surgical 5-second UI clip swaps, and immutable v1/v2 versions",
          "LiveBench v2 Dual-Plane Director's Score: frame box-select, word-synced transcript, D3 affective blueprint pins, 16-LED 3-bus audio monitor, and zero-unmount Hold-B A/B comparison",
          "Full 60fps independent video review with HIVE blind audience causal checks, scene-cache reuse into 1080p MP4 export, and optional Streamable HTTP MCP (53 zero-credit tools) for Claude Code, Codex, and Cursor",
        ],
        offers: {
          "@type": "Offer",
          price: "0",
          priceCurrency: "USD",
          description: "Free signup credits with pay-as-you-go top-ups in USD; no subscription required during beta.",
        },
        ...(sameAs.length > 0 ? { sameAs } : {}),
      },
      {
        "@type": "VideoObject",
        "@id": `${SITE_URL}/#trailer`,
        name: "Rookie — AI Video Editor Product Launch Film",
        description,
        thumbnailUrl: landingCopy.hero.promoPosterUrl,
        contentUrl: landingCopy.hero.promoVideoUrl,
        embedUrl: canonicalUrl,
        duration: "PT1M31S",
        uploadDate: "2026-12-09",
        publisher: { "@id": `${SITE_URL}/#organization` },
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
    // Public search discovery targets a single clean English canonical URL.
    const copy = en.landing.meta
    const canonicalUrl = `${SITE_URL}/`
    return {
      meta: [
        { title: copy.title },
        { name: "description", content: copy.description },
        { property: "og:type", content: "website" },
        { property: "og:site_name", content: "Rookie" },
        { property: "og:url", content: canonicalUrl },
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
        { rel: "canonical", href: canonicalUrl },
        { rel: "help", type: "text/markdown", href: `${SITE_URL}/api/v1/agent/skill.md`, title: "Rookie Skill and MCP setup" },
        { rel: "alternate", type: "text/plain", href: `${SITE_URL}/llms.txt`, title: "LLM Summary" },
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
          <CrewSection />
          <CapabilitiesBento />
          <PrecisionEditing />
          <LandingV2Faq />
        </main>
        <LandingV2Footer />
      </div>
    </ReducedMotionProvider>
  )
}
