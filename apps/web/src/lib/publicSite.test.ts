import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { buildSitemapXml, fallbackShowcaseEntries } from "./publicShowcase"
import { isPublicPathname, ROOKIE_ORIGIN, siteOrigin } from "./publicSite"

describe("Rookie public discovery", () => {
  it.each([undefined, "", "rookie.neuronworks.co.uk", " https://rookie.neuronworks.co.uk/ ", "javascript:alert(1)", "https://user:pass@example.org"])("normalizes %s to the official HTTPS origin", (value) => {
    expect(siteOrigin(value)).toBe("https://rookie.neuronworks.co.uk")
  })

  it("honors an alternate deployment origin without including paths", () => {
    expect(siteOrigin("preview.example.org/path")).toBe("https://preview.example.org")
  })

  it("links search crawlers and agents to the same origin as Studio", () => {
    const read = (name: string) => readFileSync(new URL("../../public/" + name, import.meta.url), "utf8")
    const sitemap = buildSitemapXml(fallbackShowcaseEntries(), ROOKIE_ORIGIN)
    const agents = read("llms.txt")
    const robots = read("robots.txt")

    expect(robots).toContain("Sitemap: " + ROOKIE_ORIGIN + "/sitemap.xml")
    expect(robots).toContain("User-agent: OAI-SearchBot\nAllow: /")
    for (const bot of ["GPTBot", "OAI-SearchBot", "ChatGPT-User", "ClaudeBot", "PerplexityBot", "Google-Extended"]) {
      const section = robots.split(`User-agent: ${bot}\n`)[1]?.split("\n\n")[0] ?? ""
      expect(section).toContain("Allow: /")
      expect(section).toContain("Disallow: /discover")
      expect(section).toContain("Disallow: /projects")
      expect(section).toContain("Disallow: /v/")
    }

    for (const [, loc] of sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)) {
      const url = new URL(loc)
      expect(url.origin).toBe(ROOKIE_ORIGIN)
      if (!url.pathname.startsWith("/api/") && url.pathname !== "/llms.txt") {
        expect(isPublicPathname(url.pathname)).toBe(true)
      }
    }
    expect(isPublicPathname("/home")).toBe(false)
    expect(isPublicPathname("/discover")).toBe(false)
    expect(isPublicPathname("/projects/123")).toBe(false)
    for (const source of [sitemap, agents]) {
      expect(source).toContain(ROOKIE_ORIGIN + "/api/v1/agent/skill.md")
      expect(source).toContain(ROOKIE_ORIGIN + "/engine")
      expect(source).toContain(ROOKIE_ORIGIN + "/studio")
      expect(source).toContain(ROOKIE_ORIGIN + "/desktop")
      expect(source).toContain(ROOKIE_ORIGIN + "/use-cases/product-launch")
      expect(source).toContain(ROOKIE_ORIGIN + "/use-cases/talking-head")
      expect(source).toContain(ROOKIE_ORIGIN + "/use-cases/explainers")
      expect(source).toContain(ROOKIE_ORIGIN + "/use-cases/saas-demos")
      expect(source).toContain(ROOKIE_ORIGIN + "/gallery")
      expect(source).toContain(ROOKIE_ORIGIN + "/mcp")
      expect(source).toContain(ROOKIE_ORIGIN + "/compare/ai-native-vs-editor-plugins")
      expect(source).not.toContain("repurposer.yournpc.ai")
    }
    expect(agents).toContain(ROOKIE_ORIGIN + "/api/v1/mcp")
    expect(sitemap).toContain("xmlns:video=\"http://www.google.com/schemas/sitemap-video/1.1\"")
    expect(sitemap).toContain(`${ROOKIE_ORIGIN}/s/product-promo-raycast-launch`)
    expect(sitemap).not.toContain("holiday")
    expect(sitemap).toContain("<video:content_loc>")
  })

  it("escapes XML special characters in dynamic sitemap entries", () => {
    const xml = buildSitemapXml(
      [
        {
          slug: "brand-a-and-b",
          title: "Brand A & B <Launch> \"Film\"",
          styleTag: "Promo & Demo",
          styleTagZh: "宣传片",
          src: "https://cdn.example.com/v.mp4?a=1&b=2",
          poster: "https://cdn.example.com/p.webp?x=1&y=2",
          aspect: "16:9",
          isTemplate: false,
        },
      ],
      ROOKIE_ORIGIN,
    )
    expect(xml).toContain("Brand A &amp; B &lt;Launch&gt; &quot;Film&quot;")
    expect(xml).toContain("https://cdn.example.com/v.mp4?a=1&amp;b=2")
  })
})
