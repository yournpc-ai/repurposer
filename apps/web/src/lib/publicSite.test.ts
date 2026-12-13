import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { ROOKIE_ORIGIN, siteOrigin } from "./publicSite"

describe("Rookie public discovery", () => {
  it.each([undefined, "", "rookie.neuronworks.co.uk", " https://rookie.neuronworks.co.uk/ ", "javascript:alert(1)", "https://user:pass@example.org"])("normalizes %s to the official HTTPS origin", (value) => {
    expect(siteOrigin(value)).toBe("https://rookie.neuronworks.co.uk")
  })

  it("honors an alternate deployment origin without including paths", () => {
    expect(siteOrigin("preview.example.org/path")).toBe("https://preview.example.org")
  })

  it("links search crawlers and agents to the same origin as Studio", () => {
    const read = (name: string) => readFileSync(new URL("../../public/" + name, import.meta.url), "utf8")
    const sitemap = read("sitemap.xml")
    const agents = read("llms.txt")
    const robots = read("robots.txt")
    expect(robots).toContain("Sitemap: " + ROOKIE_ORIGIN + "/sitemap.xml")
    expect(robots).toContain("User-agent: OAI-SearchBot\nAllow: /")
    for (const [, loc] of sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)) {
      expect(new URL(loc).origin).toBe(ROOKIE_ORIGIN)
    }
    for (const source of [sitemap, agents]) {
      expect(source).toContain(ROOKIE_ORIGIN + "/api/v1/agent/skill.md")
      expect(source).not.toContain("repurposer.yournpc.ai")
    }
    expect(agents).toContain(ROOKIE_ORIGIN + "/api/v1/mcp")
  })
})
