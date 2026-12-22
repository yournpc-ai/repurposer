// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import en from "@/lib/i18n/locales/en"
import {
  SOCIAL_PLATFORM_CATALOG,
  getDesktopOpsBridge,
  type DesktopCreatorProfile,
  type DesktopMetricSnapshot,
  type DesktopOpsBridge,
  type DesktopPublicationRecord,
  type DesktopViralItem,
  type DesktopWatchlistAccount,
  type SocialPlatformId,
} from "@/lib/opsTypes"
import { AnalyticsLoopSection } from "./AnalyticsLoopSection"
import { CommunityLeadsSection } from "./CommunityLeadsSection"
import { CreatorProfileSection } from "./CreatorProfileSection"
import { PublishHubSection } from "./PublishHubSection"
import { ViralRadarSection } from "./ViralRadarSection"

const { apiFetchMock, navigateMock, toastSuccessMock, toastInfoMock, toastErrorMock } = vi.hoisted(() => ({
  apiFetchMock: vi.fn(),
  navigateMock: vi.fn(),
  toastSuccessMock: vi.fn(),
  toastInfoMock: vi.fn(),
  toastErrorMock: vi.fn(),
}))

vi.mock("@/lib/api", () => ({
  apiFetch: apiFetchMock,
}))

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigateMock,
}))

vi.mock("sonner", () => ({
  toast: {
    success: toastSuccessMock,
    info: toastInfoMock,
    error: toastErrorMock,
  },
}))

function lookupEn(key: string, vars?: Record<string, unknown>): string {
  const parts = key.split(".")
  let cur: unknown = en
  for (const part of parts) {
    if (cur && typeof cur === "object" && part in cur) {
      cur = (cur as Record<string, unknown>)[part]
    } else {
      return key
    }
  }
  if (typeof cur !== "string") return key
  if (!vars) return cur
  return cur.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, k: string) =>
    vars[k] !== undefined ? String(vars[k]) : "",
  )
}

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, vars?: Record<string, unknown>) => lookupEn(key, vars),
    i18n: { language: "en" },
  }),
}))

function createMockOps(): DesktopOpsBridge {
  return {
    getOverview: vi.fn(async () => ({
      watchlistCount: 1,
      pendingViralCount: 1,
      publishedCount: 1,
      draftCount: 1,
      totalViews: 12400,
      activeProfileId: "preset-rookie-growth",
      weeklyDigest: "Top hook: split contrast in first 3s.",
    })),
    listProfiles: vi.fn(async () => []),
    upsertProfile: vi.fn(async (input) => ({
      id: input.id ?? "prof-new",
      name: input.name,
      niche: input.niche ?? "",
      targetAudience: input.targetAudience ?? "",
      toneRules: input.toneRules ?? "",
      ctaGoal: input.ctaGoal ?? "",
      keywords: input.keywords ?? [],
      primaryPlatforms: input.primaryPlatforms ?? [],
      isDefault: Boolean(input.isDefault),
      createdAt: "2026-12-22T00:00:00Z",
      updatedAt: "2026-12-22T00:00:00Z",
    })),
    setDefaultProfile: vi.fn(async () => null),
    removeProfile: vi.fn(async () => {}),
    listWatchlist: vi.fn(async () => []),
    upsertWatchlist: vi.fn(async (input) => ({
      id: input.id ?? "wl-new",
      profileId: input.profileId ?? null,
      platform: input.platform,
      handle: input.handle,
      displayName: input.displayName ?? input.handle,
      profileUrl: input.profileUrl,
      followerCount: input.followerCount ?? null,
      category: input.category ?? null,
      enabled: input.enabled ?? true,
      lastScannedAt: null,
      lastError: null,
      createdAt: "2026-12-22T00:00:00Z",
      updatedAt: "2026-12-22T00:00:00Z",
    })),
    removeWatchlist: vi.fn(async () => {}),
    scanWatchlistAccount: vi.fn(async (id) => ({
      accountId: id,
      foundCount: 3,
      insertedCount: 2,
    })),
    listViralItems: vi.fn(async () => []),
    updateViralItemStatus: vi.fn(async () => null),
    generatePlatformCopies: vi.fn(async (input) =>
      input.platforms.map((platform: SocialPlatformId) => ({
        platform,
        title: `${input.sourceTitle} (${platform})`,
        body: `${input.sourceSummary} — tailored for ${platform}`,
        tags: input.baseTags ?? ["rookie"],
        aiLabeled: true,
      })),
    ),
    listPublications: vi.fn(async () => []),
    createPublishBatch: vi.fn(async (input) =>
      input.copies.map(
        (
          copy: {
            platform: SocialPlatformId
            title: string
            body: string
            tags: string[]
            aiLabeled?: boolean
          },
          idx: number,
        ) => ({
        id: `pub-${idx}`,
        batchId: "batch-1",
        profileId: input.profileId ?? null,
        projectId: input.projectId ?? null,
        outputId: input.outputId ?? null,
        platform: copy.platform,
        title: copy.title,
        body: copy.body,
        tags: copy.tags,
        aiLabeled: Boolean(copy.aiLabeled),
        localVideoPath: input.localVideoPath ?? null,
        coverPath: input.coverPath ?? null,
        deliveryMode: "extension_prefill" as const,
        status: "draft" as const,
        publishedUrl: null,
        publishedAt: null,
        notes: null,
        createdAt: "2026-12-22T00:00:00Z",
        updatedAt: "2026-12-22T00:00:00Z",
      }),
      ),
    ),
    updatePublication: vi.fn(async () => null),
    removePublication: vi.fn(async () => {}),
    launchPublishPrefill: vi.fn(async () => ({
      ok: true,
      publication: null,
      via: "extension" as const,
    })),
    pickMediaFile: vi.fn(async () => "/tmp/demo.mp4"),
    listMetricSnapshots: vi.fn(async () => []),
    recordMetricSnapshot: vi.fn(async (input) => ({
      id: "snap-1",
      publicationId: input.publicationId,
      platform: input.platform ?? "youtube",
      windowTag: input.windowTag,
      views: input.views ?? null,
      likes: input.likes ?? null,
      bookmarks: input.bookmarks ?? null,
      comments: input.comments ?? null,
      shares: input.shares ?? null,
      completionRate: input.completionRate ?? null,
      notes: input.notes ?? null,
      capturedAt: "2026-12-22T01:00:00Z",
    })),
    syncCreatorMetrics: vi.fn(async () => ({ syncedCount: 2 })),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  if (typeof HTMLDialogElement !== "undefined") {
    HTMLDialogElement.prototype.showModal = function showModal() {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function close() {
      this.open = false
    }
  }
  if (typeof ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
  }
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  })
})

afterEach(() => {
  cleanup()
  delete (window as unknown as { rookieDesktop?: unknown }).rookieDesktop
})

describe("opsTypes contract", () => {
  it("defines 8 platforms with 7 supporting scouting", () => {
    expect(SOCIAL_PLATFORM_CATALOG).toHaveLength(8)
    expect(SOCIAL_PLATFORM_CATALOG.filter((p) => p.supportsScout)).toHaveLength(7)
    expect(
      SOCIAL_PLATFORM_CATALOG.find((p) => p.id === "channels")?.supportsScout,
    ).toBe(false)
  })

  it("returns null from getDesktopOpsBridge when preload bridge is absent", () => {
    expect(getDesktopOpsBridge()).toBeNull()
  })
})

describe("PublishHubSection", () => {
  it("generates platform copies, saves a batch, and triggers Chrome pre-fill", async () => {
    const ops = createMockOps()
    const onChanged = vi.fn()
    const existingPub: DesktopPublicationRecord = {
      id: "pub-existing",
      batchId: "batch-0",
      profileId: "preset-rookie-growth",
      projectId: null,
      outputId: null,
      platform: "xiaohongshu",
      title: "Launch trailer",
      body: "Fast breakdown",
      tags: ["ai", "video"],
      aiLabeled: true,
      localVideoPath: "/tmp/final.mp4",
      coverPath: null,
      deliveryMode: "extension_prefill",
      status: "draft",
      publishedUrl: null,
      publishedAt: null,
      notes: null,
      createdAt: "2026-12-22T00:00:00Z",
      updatedAt: "2026-12-22T00:00:00Z",
    }

    render(
      <PublishHubSection
        ops={ops}
        publications={[existingPub]}
        activeProfileId="preset-rookie-growth"
        onChanged={onChanged}
      />,
    )

    fireEvent.click(screen.getByRole("button", { name: en.ops.publish.newPackButton }))

    fireEvent.change(
      screen.getByPlaceholderText(en.ops.publish.sourceTitlePlaceholder),
      { target: { value: "60s launch cut" } },
    )
    fireEvent.click(screen.getByRole("button", { name: en.ops.publish.toggleDetailsShow }))
    fireEvent.change(
      screen.getByPlaceholderText(en.ops.publish.sourceSummaryPlaceholder),
      { target: { value: "Split contrast intro + real demo" } },
    )

    fireEvent.click(screen.getByRole("button", { name: en.ops.publish.generateCopies }))

    await waitFor(() => {
      expect(ops.generatePlatformCopies).toHaveBeenCalledWith(
        expect.objectContaining({
          sourceTitle: "60s launch cut",
          sourceSummary: "Split contrast intro + real demo",
          platforms: ["xiaohongshu", "douyin", "youtube", "x"],
        }),
      )
    })

    expect(await screen.findByText(en.ops.publish.generatedTitle)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: en.ops.publish.saveBatch }))

    await waitFor(() => {
      expect(ops.createPublishBatch).toHaveBeenCalledTimes(1)
    })

    fireEvent.click(screen.getByRole("button", { name: en.ops.publish.prefillUpload }))
    await waitFor(() => {
      expect(ops.launchPublishPrefill).toHaveBeenCalledWith("pub-existing")
    })
  })

  it("saves a single generated copy card and immediately triggers Chrome pre-fill", async () => {
    const ops = createMockOps()
    const onChanged = vi.fn()

    render(
      <PublishHubSection
        ops={ops}
        publications={[]}
        activeProfileId="preset-rookie-growth"
        onChanged={onChanged}
      />,
    )

    fireEvent.change(
      screen.getByPlaceholderText(en.ops.publish.sourceTitlePlaceholder),
      { target: { value: "Direct prefill test" } },
    )

    fireEvent.click(screen.getByRole("button", { name: en.ops.publish.generateCopies }))
    expect(await screen.findByText(en.ops.publish.generatedTitle)).toBeTruthy()

    const prefillButtons = screen.getAllByRole("button", {
      name: en.ops.publish.saveAndPrefill,
    })
    expect(prefillButtons.length).toBeGreaterThan(0)
    fireEvent.click(prefillButtons[0]!)

    await waitFor(() => {
      expect(ops.createPublishBatch).toHaveBeenCalledWith(
        expect.objectContaining({
          copies: [expect.objectContaining({ platform: "xiaohongshu" })],
        }),
      )
      expect(ops.launchPublishPrefill).toHaveBeenCalledWith("pub-0")
      expect(onChanged).toHaveBeenCalled()
    })
  })

  it("shows honest video-only info toast when file attached without fieldsFilled, and skips UUID auto-title", async () => {
    const ops = createMockOps()
    vi.mocked(ops.pickMediaFile).mockResolvedValueOnce(
      "/tmp/a1b2c3d4-e5f6-7890-abcd-ef1234567890.mp4",
    )
    vi.mocked(ops.launchPublishPrefill).mockResolvedValueOnce({
      ok: true,
      publication: null,
      via: "extension",
      fileAttached: true,
      fieldsFilled: [],
    })

    const existingPub: DesktopPublicationRecord = {
      id: "pub-video-only",
      batchId: "batch-0",
      profileId: "preset-rookie-growth",
      projectId: null,
      outputId: null,
      platform: "channels",
      title: "Short video",
      body: "Body copy",
      tags: [],
      aiLabeled: true,
      localVideoPath: "/tmp/demo.mp4",
      coverPath: null,
      deliveryMode: "extension_prefill",
      status: "draft",
      publishedUrl: null,
      publishedAt: null,
      notes: null,
      createdAt: "2026-12-22T00:00:00Z",
      updatedAt: "2026-12-22T00:00:00Z",
    }

    render(
      <PublishHubSection
        ops={ops}
        publications={[existingPub]}
        activeProfileId="preset-rookie-growth"
        onChanged={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByRole("button", { name: en.ops.publish.newPackButton }))
    fireEvent.click(screen.getByRole("button", { name: en.ops.publish.pickVideo }))
    await waitFor(() => {
      expect(ops.pickMediaFile).toHaveBeenCalledWith("video")
    })
    const titleInput = screen.getByPlaceholderText(
      en.ops.publish.sourceTitlePlaceholder,
    ) as HTMLInputElement
    expect(titleInput.value).toBe("")

    fireEvent.click(screen.getByRole("button", { name: en.ops.publish.closeComposer }))
    fireEvent.click(screen.getByRole("button", { name: en.ops.publish.prefillUpload }))
    await waitFor(() => {
      expect(toastInfoMock).toHaveBeenCalledWith(
        lookupEn("ops.publish.prefillVideoOnly", { platform: "WeChat Channels" }),
      )
      expect(screen.getByText(en.ops.publish.interventionTitleVideoOnly)).toBeTruthy()
      expect(screen.getByRole("button", { name: en.ops.publish.actionRetryPrefill })).toBeTruthy()
    })
  })
})

describe("ViralRadarSection", () => {
  it("handles scan captcha warning and creates a Rookie project on Shoot in Rookie", async () => {
    const ops = createMockOps()
    vi.mocked(ops.scanWatchlistAccount).mockResolvedValueOnce({
      accountId: "wl-1",
      foundCount: 0,
      insertedCount: 0,
      captchaDetected: true,
    })
    apiFetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ id: "proj-42" }),
    })

    const account: DesktopWatchlistAccount = {
      id: "wl-1",
      profileId: "preset-rookie-growth",
      platform: "youtube",
      handle: "@benchcreator",
      displayName: "Bench Creator",
      profileUrl: "https://youtube.com/@benchcreator",
      followerCount: 85000,
      category: "AI tools",
      enabled: true,
      lastScannedAt: null,
      lastError: null,
      createdAt: "2026-12-22T00:00:00Z",
      updatedAt: "2026-12-22T00:00:00Z",
    }

    const viralItem: DesktopViralItem = {
      id: "v-1",
      watchlistAccountId: "wl-1",
      profileId: "preset-rookie-growth",
      platform: "youtube",
      externalId: "yt-1",
      authorHandle: "@benchcreator",
      authorName: "Bench Creator",
      title: "3-second product hook formula",
      sourceUrl: "https://youtube.com/watch?v=abc",
      thumbnailUrl: null,
      publishedAt: "2026-12-21T00:00:00Z",
      views: 150000,
      likes: 8200,
      bookmarks: 1900,
      comments: 420,
      velocityScore: 8.4,
      hookBreakdown: {
        openingHook: "Side-by-side before/after in 1.2s",
        pacingStructure: "Hook -> proof -> workflow -> CTA",
        takeaway: "Lead with visual contrast instead of logo",
      },
      composerPrompt: "Create a 45s promo with before/after contrast.",
      status: "new",
      projectId: null,
      createdAt: "2026-12-22T00:00:00Z",
      updatedAt: "2026-12-22T00:00:00Z",
    }

    render(
      <ViralRadarSection
        ops={ops}
        watchlist={[account]}
        viralItems={[viralItem]}
        activeProfileId="preset-rookie-growth"
        onChanged={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByRole("button", { name: en.ops.radar.scanNow }))
    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalledWith(
        lookupEn("ops.radar.scanCaptcha", { platform: "YouTube" }),
      )
    })

    fireEvent.click(screen.getByRole("button", { name: en.ops.radar.shootNow }))
    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenCalledWith(
        "/api/v1/projects",
        expect.objectContaining({ method: "POST" }),
      )
      expect(ops.updateViralItemStatus).toHaveBeenCalledWith("v-1", "filmed")
      expect(navigateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          to: "/projects/$id",
          params: { id: "proj-42" },
        }),
      )
    })
  })
})

describe("AnalyticsLoopSection", () => {
  it("syncs metrics and displays latest snapshot numbers", async () => {
    const ops = createMockOps()
    const pub: DesktopPublicationRecord = {
      id: "pub-1",
      batchId: "batch-1",
      profileId: "preset-rookie-growth",
      projectId: null,
      outputId: null,
      platform: "youtube",
      title: "Demo launch",
      body: "Summary",
      tags: [],
      aiLabeled: false,
      localVideoPath: null,
      coverPath: null,
      deliveryMode: "extension_prefill",
      status: "published",
      publishedUrl: "https://youtube.com/watch?v=123",
      publishedAt: "2026-12-20T00:00:00Z",
      notes: null,
      createdAt: "2026-12-20T00:00:00Z",
      updatedAt: "2026-12-20T00:00:00Z",
    }
    const snap: DesktopMetricSnapshot = {
      id: "snap-0",
      publicationId: "pub-1",
      platform: "youtube",
      windowTag: "24h",
      views: 12400,
      likes: 640,
      bookmarks: 180,
      comments: 45,
      shares: 20,
      completionRate: 48.5,
      notes: null,
      capturedAt: "2026-12-21T00:00:00Z",
    }

    render(
      <AnalyticsLoopSection
        ops={ops}
        weeklyDigest="Top hook: split contrast in first 3s."
        publications={[pub]}
        snapshots={[snap]}
        onChanged={vi.fn()}
      />,
    )

    expect(screen.getAllByText("12.4K").length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText("48.5%")).toBeTruthy()
    expect(screen.getByText(en.ops.analytics.trendTitle)).toBeTruthy()
    expect(screen.getByText(en.ops.analytics.breakdownTitle)).toBeTruthy()

    const likesTab = screen.getByRole("tab", { name: new RegExp(en.ops.analytics.metricLikes) })
    fireEvent.click(likesTab)
    expect(likesTab.getAttribute("aria-selected")).toBe("true")

    fireEvent.click(
      screen.getByRole("button", {
        name: lookupEn("ops.analytics.syncPlatform", { platform: "YouTube" }),
      }),
    )
    await waitFor(() => {
      expect(ops.syncCreatorMetrics).toHaveBeenCalledWith("youtube")
    })
  })
})

describe("CreatorProfileSection", () => {
  it("marks built-in preset profile and hides its delete button", () => {
    const ops = createMockOps()
    const builtin: DesktopCreatorProfile = {
      id: "preset-rookie-growth",
      name: "Rookie Growth",
      niche: "AI video editor",
      targetAudience: "Founders",
      toneRules: "Direct and calm",
      ctaGoal: "Try demo",
      keywords: ["AI video"],
      primaryPlatforms: ["youtube", "x"],
      isDefault: true,
      isBuiltin: true,
      createdAt: "2026-12-22T00:00:00Z",
      updatedAt: "2026-12-22T00:00:00Z",
    }

    render(
      <CreatorProfileSection
        ops={ops}
        profiles={[builtin]}
        activeProfileId="preset-rookie-growth"
        onChanged={vi.fn()}
      />,
    )

    expect(screen.getByText(en.ops.profiles.builtinBadge)).toBeTruthy()
    expect(screen.getByText(en.ops.profiles.defaultBadge)).toBeTruthy()
    expect(screen.queryByRole("button", { name: en.common.delete })).toBeNull()
  })
})

describe("CommunityLeadsSection", () => {
  it("loads leads, opens pre-filled reply in Chrome, starts a Rookie project, and logs comments", async () => {
    const today = new Date()
    const dayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`
    const leadRecord = {
      id: "lead-1",
      day: dayStr,
      runId: "run-1",
      productName: "Acme AI Cut",
      postUrl: "https://www.youtube.com/watch?v=demo123",
      platform: "YouTube",
      websiteUrl: "https://acme.example",
      commentCount: 12,
      visualAngle: "Before/after timeline speed comparison",
      commentDraft: "Love the pacing here — here is a quick demo angle!",
      composerPrompt: "Create a 45s promo video for Acme AI Cut.",
      videoCreated: false,
      commented: false,
      skipped: false,
      actualComment: null,
      commentUrl: null,
      notes: null,
      projectId: null,
      createdAt: "2026-12-22T00:00:00Z",
      updatedAt: "2026-12-22T00:00:00Z",
    }

    const listMock = vi.fn(async () => [leadRecord])
    const summaryMock = vi.fn(async () => ({
      day: dayStr,
      leads: 1,
      videos: 0,
      comments: 0,
      skipped: 0,
    }))
    const updateMock = vi.fn(async (_id: string, patch: Record<string, unknown>) => ({
      ...leadRecord,
      ...patch,
    }))
    const openReplyMock = vi.fn(async () => ({ ok: true, via: "extension" as const }))
    const runNowMock = vi.fn(async () => ({}))

    ;(window as unknown as { rookieDesktop: unknown }).rookieDesktop = {
      leads: {
        list: listMock,
        summary: summaryMock,
        update: updateMock,
      },
      browser: {
        openReply: openReplyMock,
      },
      automations: {
        list: vi.fn(async () => [
          {
            id: "builtin-youtube-scout",
            name: "YouTube Scout",
            kind: "leads",
            platform: "youtube",
            searchQuery: null,
            providerId: "rookie",
            model: null,
            prompt: "Scout launches",
            timeoutSec: 300,
            enabled: true,
            cronExpr: "0 9 * * *",
            timezone: "UTC",
            catchUpOnWake: true,
            nextRunAt: null,
            createdAt: "2026-12-22T00:00:00Z",
            updatedAt: "2026-12-22T00:00:00Z",
          },
        ]),
        runNow: runNowMock,
        onRunEvent: vi.fn(() => () => {}),
      },
    }

    apiFetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ id: "proj-lead-1" }),
    })

    const onSummaryChange = vi.fn()
    render(<CommunityLeadsSection onSummaryChange={onSummaryChange} />)

    expect(await screen.findByText("Acme AI Cut")).toBeTruthy()
    expect(onSummaryChange).toHaveBeenCalledWith(
      expect.objectContaining({ leads: 1 }),
    )

    fireEvent.click(
      screen.getByRole("button", { name: en.ops.leads.openAndPrefill }),
    )
    await waitFor(() => {
      expect(openReplyMock).toHaveBeenCalledWith({
        platform: "youtube",
        url: leadRecord.postUrl,
        commentDraft: leadRecord.commentDraft,
      })
    })

    fireEvent.click(
      screen.getByRole("button", { name: en.automations.actions.markCommented }),
    )
    expect(await screen.findByText(en.automations.lead.commentDialogTitle)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: en.common.save }))
    await waitFor(() => {
      expect(updateMock).toHaveBeenCalledWith(
        "lead-1",
        expect.objectContaining({ commented: true, skipped: false }),
      )
    })

    fireEvent.click(
      screen.getByRole("button", { name: en.automations.actions.startVideo }),
    )
    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenCalledWith(
        "/api/v1/projects",
        expect.objectContaining({ method: "POST" }),
      )
      expect(navigateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          to: "/projects/$id",
          params: { id: "proj-lead-1" },
        }),
      )
    })
  })
})
