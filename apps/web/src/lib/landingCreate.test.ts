import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { consumeLandingCreate, oauthNextPath, stageLandingCreate } from "./landingCreate"

const values = new Map<string, string>()
const sessionStorage = {
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => void values.set(key, value),
  removeItem: (key: string) => void values.delete(key),
}

describe("landing create handoff", () => {
  beforeEach(() => {
    values.clear()
    vi.stubGlobal("window", { sessionStorage })
  })

  afterEach(() => vi.unstubAllGlobals())

  it.each([
    "/",
    "/terms",
    "/privacy/",
    "/s/moon",
    "/s/moon/",
    "/engine",
    "/studio",
    "/desktop",
    "/mcp",
    "/gallery",
    "/compare/ai-native-vs-editor-plugins",
    "/use-cases/product-launch",
  ])("returns OAuth from %s to Home", (path) => {
    expect(oauthNextPath(path)).toBe("/home")
  })

  it("stages and consumes a plain prompt handoff once", () => {
    stageLandingCreate({ prompt: "  Make a 45s launch film  " })
    expect(consumeLandingCreate()).toEqual({ prompt: "Make a 45s launch film" })
    expect(consumeLandingCreate()).toBeNull()
  })

  it("preserves the current route unless a creation is pending, without consuming it on OAuth start", () => {
    const handoff = { referenceDemoSlug: "moon" }
    expect(oauthNextPath("/projects/draft")).toBe("/projects/draft")
    stageLandingCreate(handoff)
    expect(oauthNextPath("/projects/draft")).toBe("/home")
    expect(consumeLandingCreate()).toEqual(handoff)
    expect(consumeLandingCreate()).toBeNull()
  })

  it("preserves the exact Skill and prompt once", () => {
    const handoff = {
      skill: {
        kind: "builtin",
        skill_id: "minimalist-product-ad",
        version: "2.2.0",
      },
      promptKey: "landing.gallery.items.product-promo.prompt",
    } as const

    stageLandingCreate(handoff)
    expect(consumeLandingCreate()).toEqual(handoff)
    expect(consumeLandingCreate()).toBeNull()
  })

  it("rejects a handoff that is not a landing Skill prefill", () => {
    values.set(
      "repurposer:landing-create",
      JSON.stringify({
        skill: { kind: "external", skill_version_id: "external-version" },
        promptKey: "recipes.shelf.demos.text-short-genesis.prompt",
      }),
    )
    expect(consumeLandingCreate()).toBeNull()
  })
})
