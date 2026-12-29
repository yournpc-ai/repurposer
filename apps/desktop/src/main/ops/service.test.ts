import assert from "node:assert/strict"
import { test } from "node:test"
import { DatabaseSync } from "node:sqlite"

import { OpsService, type OpsExtensionBridgeLike } from "./service"
import { OpsStore } from "./store"

function createEnv(bridgeOverrides: Partial<OpsExtensionBridgeLike> = {}) {
  const db = new DatabaseSync(":memory:")
  const store = new OpsStore(db)
  store.seedDefaults()

  const clipboard: string[] = []
  const openedUrls: string[] = []
  const revealedFiles: string[] = []
  const existingFiles = new Set<string>(["/videos/clip.mp4", "/videos/cover.png"])

  const bridge: OpsExtensionBridgeLike = {
    isConnected: () => true,
    getPlatformStatuses: () => ({ youtube: true, x: true, xiaohongshu: false }),
    ...bridgeOverrides,
  }

  const service = new OpsService({
    store,
    bridge,
    batchStaggerMs: 0,
    copyText: (text) => clipboard.push(text),
    openExternal: (url) => openedUrls.push(url),
    revealInFinder: (filePath) => revealedFiles.push(filePath),
    fileExists: (filePath) => existingFiles.has(filePath),
  })

  return { store, service, clipboard, openedUrls, revealedFiles, existingFiles }
}

test("scanWatchlistAccount computes velocity, hook breakdown, and composerPrompt", async () => {
  const { store, service } = createEnv({
    scoutProfile: async () => ({
      followerCount: 10000,
      items: [
        {
          title: "实测3个让AI剪辑快5倍的技巧",
          postUrl: "https://www.xiaohongshu.com/explore/111",
          views: 42000,
          likes: 1000,
          bookmarks: 650,
          comments: 120,
          snippet: "前3秒直接上前后对比效果。\n再拆解自动化工作流。",
        },
      ],
    }),
  })

  const acc = service.upsertWatchlist({
    platform: "xiaohongshu",
    handle: "xhs-pro",
    displayName: "效率实验室",
    profileUrl: "https://www.xiaohongshu.com/user/profile/1",
    followerCount: 5000,
  })

  const scan = await service.scanWatchlistAccount(acc.id)
  assert.equal(scan.scannedCount, 1)
  assert.equal(scan.newItems.length, 1)
  assert.equal(scan.needsLogin, false)
  assert.equal(scan.captchaDetected, false)

  const item = scan.newItems[0]!
  assert.equal(item.velocityScore, 4.2) // 42000 / updated followerCount 10000
  assert.equal(item.hookBreakdown?.hookType, "listicle_hook")
  assert.ok(item.hookBreakdown?.whyItWorked.includes("高收藏比"))
  assert.ok(item.composerPrompt.includes("AI 视频剪辑与独立产品增长"))
  assert.equal(store.getWatchlistAccount(acc.id)?.followerCount, 10000)
  assert.ok(store.getWatchlistAccount(acc.id)?.lastCheckedAt)

  // Rescanning same post returns 0 newItems
  const rescan = await service.scanWatchlistAccount(acc.id)
  assert.equal(rescan.scannedCount, 1)
  assert.equal(rescan.newItems.length, 0)
})

test("scanWatchlistAccount blocks unsupported platform (channels) and passes login/captcha flags", async () => {
  const { service } = createEnv({
    scoutProfile: async () => ({
      needsLogin: true,
      captchaDetected: false,
      items: [],
    }),
  })

  const ch = service.upsertWatchlist({
    platform: "channels",
    handle: "wx-ch",
    displayName: "视频号",
    profileUrl: "https://channels.weixin.qq.com/platform",
  })
  const blocked = await service.scanWatchlistAccount(ch.id)
  assert.ok(blocked.error?.includes("does not support scouting"))

  const yt = service.upsertWatchlist({
    platform: "youtube",
    handle: "@yt",
    displayName: "YT",
    profileUrl: "https://www.youtube.com/@yt",
  })
  const needsLogin = await service.scanWatchlistAccount(yt.id)
  assert.equal(needsLogin.needsLogin, true)
  assert.equal(needsLogin.scannedCount, 0)
})

test("generatePlatformCopies and createPublishBatch create grouped release pack records with shared batchId", async () => {
  const { service } = createEnv()
  const copies = await service.generatePlatformCopies({
    sourceTitle: "Rookie 一键多平台分发",
    sourceSummary: "导入原片自动切高光。\n一次生成8个平台文案。",
    platforms: ["youtube", "x", "xiaohongshu", "douyin"],
    baseTags: ["AI工具", "效率"],
    language: "zh",
  })
  assert.equal(copies.length, 4)
  for (const copy of copies) {
    assert.equal(copy.profileId, "preset-rookie-growth")
    assert.equal(copy.aiLabeled, true)
    assert.ok(copy.tags.length > 0)
  }

  const batch = service.createPublishBatch({
    projectId: "proj-42",
    outputId: "out-99",
    localVideoPath: "/videos/clip.mp4",
    coverPath: "/videos/cover.png",
    copies,
  })
  assert.equal(batch.length, 4)
  const sharedBatchId = batch[0]!.batchId
  assert.ok(sharedBatchId && sharedBatchId.length > 0)
  assert.ok(
    batch.every(
      (p) => p.status === "draft" && p.projectId === "proj-42" && p.batchId === sharedBatchId,
    ),
  )
})

test("launchPublishPrefill attaches media via extension and never auto-marks published", async () => {
  let receivedParams: Record<string, unknown> | null = null
  const registeredCalls: Array<{ filePath: string; mimeType: string }> = []

  const { service, store, clipboard, openedUrls } = createEnv({
    registerOneTimeMedia: (filePath, mimeType) => {
      registeredCalls.push({ filePath, mimeType })
      return {
        token: `tok-${registeredCalls.length}`,
        url: `http://127.0.0.1:47318/media/tok-${registeredCalls.length}`,
        filename: filePath.split("/").pop()!,
        mimeType,
        sizeBytes: 1024,
      }
    },
    openPublishPrefill: async (params) => {
      receivedParams = params as unknown as Record<string, unknown>
      return { opened: true, fileAttached: true, fieldsFilled: ["title", "body", "tags", "video"] }
    },
  })

  const pub = service.upsertPublication({
    platform: "xiaohongshu",
    localVideoPath: "/videos/clip.mp4",
    coverPath: "/videos/cover.png",
    title: "AI剪辑效率翻倍",
    body: "核心步骤都在这里",
    tags: ["AI视频", "效率"],
    aiLabeled: true,
  })

  const result = await service.launchPublishPrefill(pub.id)
  assert.equal(result.ok, true)
  assert.equal(result.via, "extension")
  assert.equal(result.status, "awaiting_user")
  assert.equal(result.fileAttached, true)
  assert.equal(result.copiedToClipboard, true)
  assert.equal(openedUrls.length, 0)
  assert.equal(clipboard.length, 1)
  assert.ok(clipboard[0]!.includes("#AI视频"))
  assert.deepEqual(registeredCalls, [
    { filePath: "/videos/clip.mp4", mimeType: "video/mp4" },
    { filePath: "/videos/cover.png", mimeType: "image/png" },
  ])
  assert.equal(receivedParams?.["mediaMimeType"], "video/mp4")
  assert.equal(receivedParams?.["coverMimeType"], "image/png")
  assert.equal(store.getPublication(pub.id)?.status, "awaiting_user")
})

test("launchPublishPrefill falls back to external browser and Finder reveal when extension disconnected", async () => {
  const { service, store, clipboard, openedUrls, revealedFiles } = createEnv({
    isConnected: () => false,
  })

  const pub = service.upsertPublication({
    platform: "douyin",
    localVideoPath: "/videos/clip.mp4",
    title: "Douyin Test",
    body: "Short hook copy",
    tags: ["AI"],
  })

  const result = await service.launchPublishPrefill(pub.id)
  assert.equal(result.ok, true)
  assert.equal(result.via, "external")
  assert.equal(result.status, "prefilled")
  assert.equal(result.copiedToClipboard, true)
  assert.equal(result.revealedFile, true)
  assert.equal(result.fileAttached, false)
  assert.equal(clipboard.length, 1)
  assert.deepEqual(openedUrls, ["https://creator.douyin.com/creator-micro/content/upload"])
  assert.deepEqual(revealedFiles, ["/videos/clip.mp4"])
  assert.equal(store.getPublication(pub.id)?.status, "prefilled")
})

test("launchPublishPrefill handles needsLogin/captchaDetected cleanly without marking awaiting_user", async () => {
  const { service, store } = createEnv({
    openPublishPrefill: async () => ({
      opened: false,
      needsLogin: false,
      captchaDetected: true,
      error: "Captcha shown",
    }),
  })
  const pub = service.upsertPublication({
    platform: "x",
    title: "Post",
    body: "Hello",
  })
  const result = await service.launchPublishPrefill(pub.id)
  assert.equal(result.ok, false)
  assert.equal(result.captchaDetected, true)
  assert.equal(store.getPublication(pub.id)?.status, "prefilled")
})

test("launchPublishPrefill uses native X intent URL with prefilled text", async () => {
  let seenUrl = ""
  const { service } = createEnv({
    openPublishPrefill: async (params) => {
      seenUrl = params.uploadUrl
      return { opened: true, fileAttached: false, fieldsFilled: [] }
    },
  })
  const pub = service.upsertPublication({
    platform: "x",
    title: "Launch Day",
    body: "Cut a 60s promo in 10 minutes",
    tags: ["AIvideo"],
  })
  const result = await service.launchPublishPrefill(pub.id)
  assert.equal(result.ok, true)
  assert.ok(seenUrl.startsWith("https://x.com/intent/post?text="))
  assert.ok(decodeURIComponent(seenUrl).includes("Cut a 60s promo in 10 minutes"))
  assert.deepEqual(result.fieldsFilled, ["body"])
})

test("syncCreatorMetrics matches by URL or title, auto-imports unmatched works, and getOverview builds weeklyDigest", async () => {
  const { service, store } = createEnv({
    readCreatorMetrics: async () => ({
      items: [
        { postUrl: "https://youtube.com/watch?v=abc123&feature=share", views: 12000, likes: 400, bookmarks: 180, comments: 50 },
        { title: "Secondary Demo", views: 3000, likes: 100, bookmarks: 20, comments: 10 },
        { title: "Unmatched Video", postUrl: "https://www.youtube.com/watch?v=new777", views: 1000, likes: 40, bookmarks: 15, comments: 5 },
        { title: "Unmatched Video", postUrl: "https://www.youtube.com/watch?v=new777", views: 1200, likes: 45, bookmarks: 15, comments: 6 },
        { views: 500 },
      ],
    }),
  })

  const p1 = service.upsertPublication({
    platform: "youtube",
    title: "Primary Launch",
    body: "desc",
    status: "published",
    publishedUrl: "https://www.youtube.com/watch?v=abc123",
  })
  const p2 = service.upsertPublication({
    platform: "youtube",
    title: "Secondary Demo",
    body: "desc",
    status: "published",
    publishedUrl: "https://www.youtube.com/watch?v=other999",
  })

  const sync = await service.syncCreatorMetrics("youtube")
  assert.equal(sync.ok, true)
  assert.equal(sync.fetchedCount, 5)
  assert.equal(sync.matchedCount, 4)
  assert.equal(sync.snapshots[0]?.publicationId, p1.id)
  assert.equal(sync.snapshots[1]?.publicationId, p2.id)
  assert.equal(sync.snapshots[2]?.publicationId, sync.snapshots[3]?.publicationId)

  const importedId = sync.snapshots[2]!.publicationId
  assert.notEqual(importedId, p1.id)
  assert.notEqual(importedId, p2.id)
  const imported = store.getPublication(importedId)
  assert.equal(imported?.title, "Unmatched Video")
  assert.equal(imported?.status, "published")
  assert.equal(imported?.publishedUrl, "https://www.youtube.com/watch?v=new777")
  assert.equal(imported?.notes, "Imported from creator studio")
  assert.equal(imported?.profileId, "preset-rookie-growth")
  assert.equal(imported?.deliveryMode, "extension_prefill")

  const overview = service.getOverview()
  assert.equal(overview.extensionConnected, true)
  assert.equal(overview.platformStatuses.youtube, true)
  assert.equal(overview.platformStatuses.xiaohongshu, false)
  assert.equal(overview.counts.published, 3)
  assert.equal(overview.weeklyDigest.totalViews, 16200)
  assert.equal(overview.weeklyDigest.totalBookmarks, 215)
  assert.equal(overview.weeklyDigest.bestPlatform, "youtube")
  assert.ok(overview.weeklyDigest.tips.length >= 2)
})

test("syncCreatorMetrics auto-promotes awaiting_user records to published and backfills publishedUrl", async () => {
  const { service, store } = createEnv({
    readCreatorMetrics: async () => ({
      items: [
        {
          title: "Template Cut #1",
          postUrl: "https://www.xiaohongshu.com/explore/live888",
          views: 8400,
          likes: 310,
          bookmarks: 520,
          comments: 29,
        },
      ],
    }),
  })

  const pending = service.upsertPublication({
    platform: "xiaohongshu",
    title: "Template Cut #1",
    body: "Draft prefilled in Chrome",
    status: "awaiting_user",
    publishedUrl: null,
  })

  const sync = await service.syncCreatorMetrics("xiaohongshu")
  assert.equal(sync.ok, true)
  assert.equal(sync.promotedCount, 1)

  const updated = store.getPublication(pending.id)
  assert.equal(updated?.status, "published")
  assert.equal(updated?.publishedUrl, "https://www.xiaohongshu.com/explore/live888")
  assert.ok(updated?.publishedAt)
})

test("launchBatchPrefill opens all ready platforms in a release pack", async () => {
  const openedPlatforms: string[] = []
  const { service } = createEnv({
    openPublishPrefill: async (params) => {
      openedPlatforms.push(params.platform)
      return { opened: true, fileAttached: true, fieldsFilled: ["title", "body"] }
    },
  })

  const batch = service.createPublishBatch({
    copies: [
      { platform: "xiaohongshu", title: "XHS", body: "Body 1" },
      { platform: "youtube", title: "YT", body: "Body 2" },
    ],
  })

  const res = await service.launchBatchPrefill({ batchId: batch[0]!.batchId })
  assert.equal(res.total, 2)
  assert.equal(res.openedCount, 2)
  assert.equal(res.blockedCount, 0)
  assert.deepEqual(openedPlatforms, ["xiaohongshu", "youtube"])
})
