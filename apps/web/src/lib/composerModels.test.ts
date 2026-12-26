// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  __resetComposerModelsCacheForTests,
  getCachedConversationModel,
  rememberConversationModel,
  resolveMediaModels,
  useComposerModels,
  type ComposerModelCatalog,
} from "./composerModels"
import {
  __resetReasoningEffortCacheForTests,
  getCachedConversationEffort,
  rememberConversationEffort,
  useReasoningEffort,
  type ReasoningEffort,
} from "./reasoningEffort"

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
  __resetComposerModelsCacheForTests()
  __resetReasoningEffortCacheForTests()
  delete (window as unknown as { rookieDesktop?: unknown }).rookieDesktop
  localStorage.clear()
  apiFetch.mockReset()
  apiFetch.mockResolvedValue({
    ok: true,
    json: async () => CATALOG,
  })
})

afterEach(() => {
  __resetComposerModelsCacheForTests()
  __resetReasoningEffortCacheForTests()
  delete (window as unknown as { rookieDesktop?: unknown }).rookieDesktop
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

  it("resolves and persists search model selection when exposed in catalog", async () => {
    const withSearch: ComposerModelCatalog = {
      ...CATALOG,
      media: { ...CATALOG.media, search: "minimax-search" },
      media_options: {
        ...CATALOG.media_options,
        search: [
          { id: "minimax-search", label: "MiniMax Search", provider: "minimax" },
          { id: "deepseek-search", label: "DeepSeek Search", provider: "deepseek" },
        ],
      },
    }
    apiFetch.mockResolvedValue({ ok: true, json: async () => withSearch })
    const { result } = renderHook(() => useComposerModels())

    await waitFor(() => expect(result.current.catalog).not.toBeNull())
    expect(result.current.mediaModels?.search).toBe("minimax-search")

    act(() => {
      result.current.selectMediaModel("search", "deepseek-search")
    })
    expect(result.current.mediaModels?.search).toBe("deepseek-search")
    expect(JSON.parse(localStorage.getItem("repurposer:media_models") ?? "{}")).toEqual({
      search: "deepseek-search",
    })
  })

  it("never flashes a persisted Desktop CLI model to cloud default while IPC/quotas load or on remount", async () => {
    localStorage.setItem("repurposer:chat_model", "cli:agy:gemini-4-neon-high")
    let resolveEnabled!: (list: unknown[]) => void
    const enabledPromise = new Promise<unknown[]>((resolve) => {
      resolveEnabled = resolve
    })
    // Simulate a slow `agy usage` quota probe that stays pending for seconds.
    const slowProvidersPromise = new Promise<unknown[]>(() => {})
    const syncDefaultModel = vi.fn().mockResolvedValue(undefined)

    ;(window as unknown as { rookieDesktop?: unknown }).rookieDesktop = {
      isDesktop: true,
      models: {
        listEnabled: vi.fn(() => enabledPromise),
        listCliProviders: vi.fn(() => slowProvidersPromise),
        onChanged: vi.fn(() => () => undefined),
      },
      automations: {
        syncDefaultModel,
      },
    }

    const observedModels: Array<string | null | undefined> = []
    const { result, unmount } = renderHook(() => {
      const sel = useComposerModels()
      observedModels.push(sel.model)
      return sel
    })

    // Cloud catalog arrives FIRST while `listEnabled()` is still pending.
    await waitFor(() => expect(result.current.catalog).not.toBeNull())
    expect(result.current.model).toBe("cli:agy:gemini-4-neon-high")
    expect(result.current.localModelsLoading).toBe(true)
    expect(observedModels).not.toContain("claude-sonnet-5.5")
    expect(syncDefaultModel).not.toHaveBeenCalledWith("claude-sonnet-5.5")

    // Fast `listEnabled()` resolves while slow `listCliProviders()` is STILL pending.
    await act(async () => {
      resolveEnabled([
        {
          id: "cli:agy:gemini-4-neon-high",
          kind: "cli",
          provider: "agy",
          providerLabel: "Antigravity",
          model: "gemini-4-neon-high",
          label: "Gemini Neon",
        },
      ])
      await enabledPromise
    })

    expect(result.current.localModelsLoading).toBe(false)
    expect(result.current.model).toBe("cli:agy:gemini-4-neon-high")
    expect(syncDefaultModel).toHaveBeenCalledWith("cli:agy:gemini-4-neon-high")

    // Switching back to another thread remounts the hook — warm cache prevents any flash at t=0.
    unmount()
    const remount = renderHook(() => useComposerModels())
    expect(remount.result.current.localModelsLoading).toBe(false)
    expect(remount.result.current.model).toBe("cli:agy:gemini-4-neon-high")
    expect(remount.result.current.localModels).toHaveLength(1)
  })

  it("isolates scoped conversation models from global localStorage changes and automations sync", async () => {
    localStorage.setItem("repurposer:chat_model", "gpt-5.2")
    const syncDefaultModel = vi.fn().mockResolvedValue(undefined)
    ;(window as unknown as { rookieDesktop?: unknown }).rookieDesktop = {
      isDesktop: true,
      models: {
        listEnabled: vi.fn().mockResolvedValue([
          {
            id: "cli:agy:gemini-4-neon-high",
            kind: "cli",
            provider: "agy",
            providerLabel: "Antigravity",
            model: "gemini-4-neon-high",
            label: "Gemini Neon",
          },
        ]),
        listCliProviders: vi.fn().mockResolvedValue([]),
        onChanged: vi.fn(() => () => undefined),
      },
      automations: { syncDefaultModel },
    }

    const onSelectA = vi.fn()
    const convA = renderHook(
      ({ boundModel, pending }: { boundModel: string | null; pending?: boolean }) =>
        useComposerModels({
          scoped: true,
          boundModel,
          onBoundModelChange: onSelectA,
          modelPending: pending,
        }),
      { initialProps: { boundModel: null as string | null, pending: true } },
    )

    // While history hasn't hydrated yet, scoped hook stays pending and never flashes global gpt-5.2.
    await waitFor(() => expect(convA.result.current.catalog).not.toBeNull())
    expect(convA.result.current.modelPending).toBe(true)
    expect(convA.result.current.model).toBeNull()

    // Hydrate Conversation A with deepseek-v4.1-flash — stays pinned despite global gpt-5.2.
    convA.rerender({ boundModel: "deepseek-v4.1-flash", pending: false })
    expect(convA.result.current.modelPending).toBe(false)
    expect(convA.result.current.model).toBe("deepseek-v4.1-flash")

    // Global HomeComposer changing to claude-opus-5.5 must NOT hijack Conversation A.
    const home = renderHook(() => useComposerModels())
    act(() => {
      home.result.current.selectModel("claude-opus-5.5")
    })
    expect(localStorage.getItem("repurposer:chat_model")).toBe("claude-opus-5.5")
    expect(convA.result.current.model).toBe("deepseek-v4.1-flash")

    // Conversation B bound to Desktop CLI model stays pinned to its own CLI model.
    const convB = renderHook(() =>
      useComposerModels({
        scoped: true,
        boundModel: "cli:agy:gemini-4-neon-high",
      }),
    )
    expect(convB.result.current.model).toBe("cli:agy:gemini-4-neon-high")

    // Selecting a model inside Conversation A routes to onBoundModelChange and never mutates global storage.
    act(() => {
      convA.result.current.selectModel("gemini-4-neon")
    })
    expect(onSelectA).toHaveBeenCalledWith("gemini-4-neon")
    expect(localStorage.getItem("repurposer:chat_model")).toBe("claude-opus-5.5")
    expect(syncDefaultModel).not.toHaveBeenCalledWith("deepseek-v4.1-flash")
    expect(syncDefaultModel).not.toHaveBeenCalledWith("cli:agy:gemini-4-neon-high")

    // Warm cache remembers per-conversation model independently.
    rememberConversationModel("conv-a", "deepseek-v4.1-flash")
    rememberConversationModel("conv-b", "cli:agy:gemini-4-neon-high")
    expect(getCachedConversationModel("conv-a")).toBe("deepseek-v4.1-flash")
    expect(getCachedConversationModel("conv-b")).toBe("cli:agy:gemini-4-neon-high")
  })

  it("isolates scoped reasoning effort per conversation from global preference", () => {
    localStorage.setItem("repurposer:reasoning_effort", "max")
    let convEffort: ReasoningEffort | null = "high"
    const onChange = vi.fn((next: ReasoningEffort) => {
      convEffort = next
    })

    const scopedHook = renderHook(
      ({ bound }: { bound: ReasoningEffort | null }) =>
        useReasoningEffort({ scoped: true, boundEffort: bound, onBoundEffortChange: onChange }),
      { initialProps: { bound: convEffort } },
    )
    const globalHook = renderHook(() => useReasoningEffort())

    expect(scopedHook.result.current[0]).toBe("high")
    expect(globalHook.result.current[0]).toBe("max")

    // Global change does not override scoped conversation effort.
    act(() => {
      globalHook.result.current[1]("low")
    })
    expect(globalHook.result.current[0]).toBe("low")
    expect(scopedHook.result.current[0]).toBe("high")

    // Scoped change updates only the conversation callback, not global localStorage.
    act(() => {
      scopedHook.result.current[1]("medium")
    })
    expect(onChange).toHaveBeenCalledWith("medium")
    expect(localStorage.getItem("repurposer:reasoning_effort")).toBe("low")

    rememberConversationEffort("conv-a", "high")
    rememberConversationEffort("conv-b", "xhigh")
    expect(getCachedConversationEffort("conv-a")).toBe("high")
    expect(getCachedConversationEffort("conv-b")).toBe("xhigh")
  })
})
