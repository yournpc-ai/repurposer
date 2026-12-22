// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  resolveMediaModels,
  useComposerModels,
  type ComposerModelCatalog,
} from "./composerModels"

const apiFetch = vi.hoisted(() => vi.fn())
vi.mock("@/lib/api", () => ({ apiFetch }))

const CATALOG: ComposerModelCatalog = {
  models: [
    "deepseek-v4.1-flash",
    "claude-sonnet-5.5",
    "claude-opus-5.5",
    "gpt-5.2",
    "gemini-4-neon",
  ],
  output_usd_per_million: {
    "deepseek-v4.1-flash": 0.4,
    "claude-sonnet-5.5": 15,
    "claude-opus-5.5": 25,
    "gpt-5.2": 18,
    "gemini-4-neon": 12,
  },
  default_model: "claude-sonnet-5.5",
  media: {
    music: "music-3.0",
    video: "MiniMax-H3",
    voice: "speech-2.6-hd",
    image: "image-01",
  },
  media_options: {
    image: [
      { id: "image-01", label: "Image 01", provider: "minimax" },
      { id: "gpt-image-2", label: "GPT Image 2", provider: "b.ai" },
    ],
    video: [
      { id: "MiniMax-H3", label: "Hailuo H3", provider: "minimax" },
      { id: "seedance-2.0-mini", label: "Seedance 2.0 Mini", provider: "b.ai" },
    ],
    music: [{ id: "music-3.0", label: "Music 3.0", provider: "minimax" }],
  },
}

beforeEach(() => {
  localStorage.clear()
  apiFetch.mockReset()
  apiFetch.mockResolvedValue({
    ok: true,
    json: async () => CATALOG,
  })
})

afterEach(() => {
  localStorage.clear()
})

describe("resolveMediaModels", () => {
  it("returns null before catalog loads", () => {
    expect(resolveMediaModels(null, { image: "gpt-image-2" })).toBeNull()
  })

  it("uses valid preferences and falls back to catalog defaults otherwise", () => {
    expect(
      resolveMediaModels(CATALOG, {
        image: "gpt-image-2",
        video: "removed-model",
        voice: "custom-voice",
      }),
    ).toEqual({
      music: "music-3.0",
      video: "MiniMax-H3",
      voice: "speech-2.6-hd",
      image: "gpt-image-2",
    })
  })
})

describe("useComposerModels", () => {
  it("restores valid persisted media preferences and persists updates", async () => {
    localStorage.setItem(
      "repurposer:media_models",
      JSON.stringify({ image: "gpt-image-2", video: "unknown-video" }),
    )
    const { result } = renderHook(() => useComposerModels())

    await waitFor(() => expect(result.current.catalog).not.toBeNull())
    expect(result.current.model).toBe("claude-sonnet-5.5")
    expect(result.current.mediaModels).toEqual({
      music: "music-3.0",
      video: "MiniMax-H3",
      voice: "speech-2.6-hd",
      image: "gpt-image-2",
    })

    act(() => {
      result.current.selectMediaModel("video", "seedance-2.0-mini")
    })

    expect(result.current.mediaModels?.video).toBe("seedance-2.0-mini")
    expect(JSON.parse(localStorage.getItem("repurposer:media_models") ?? "{}")).toEqual({
      image: "gpt-image-2",
      video: "seedance-2.0-mini",
    })
  })

  it("syncs media_models across tabs via storage event and ignores corrupt JSON", async () => {
    localStorage.setItem("repurposer:media_models", "{not json")
    const { result } = renderHook(() => useComposerModels())

    await waitFor(() => expect(result.current.catalog).not.toBeNull())
    expect(result.current.mediaModels).toEqual(CATALOG.media)

    act(() => {
      localStorage.setItem(
        "repurposer:media_models",
        JSON.stringify({ video: "seedance-2.0-mini" }),
      )
      window.dispatchEvent(new StorageEvent("storage", { key: "repurposer:media_models" }))
    })

    expect(result.current.mediaModels).toEqual({
      music: "music-3.0",
      video: "seedance-2.0-mini",
      voice: "speech-2.6-hd",
      image: "image-01",
    })
  })
})
