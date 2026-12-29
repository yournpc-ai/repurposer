import assert from "node:assert/strict"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"

import { createOpsIpcAdapter } from "./ipcAdapter"
import { OpsService, type OpsExtensionBridgeLike } from "./service"
import { OpsStore } from "./store"

function setup() {
  const db = new DatabaseSync(":memory:")
  const store = new OpsStore(db)
  store.seedDefaults()
  let copied = ""
  let openedUrl = ""
  const bridge: OpsExtensionBridgeLike = {
    isConnected: () => false,
    getPlatformStatuses: () => ({ youtube: false, x: false }),
  }
  const ops = new OpsService({
    store,
    bridge,
    copyText: (t) => {
      copied = t
    },
    openExternal: (u) => {
      openedUrl = u
    },
    fileExists: () => false,
  })
  const ipc = createOpsIpcAdapter(ops)
  return { db, store, ops, ipc, getCopied: () => copied, getOpenedUrl: () => openedUrl }
}

test("ipcAdapter maps creator profiles and protects built-in preset", () => {
  const { db, ipc } = setup()
  try {
    const seeded = ipc.listProfiles()
    assert.equal(seeded.length, 1)
    assert.equal(seeded[0]!.isBuiltin, true)
    assert.ok(seeded[0]!.primaryPlatforms.includes("youtube"))

    assert.throws(() => ipc.removeProfile("preset-rookie-growth"), /Built-in/)

    const created = ipc.upsertProfile({
      name: "独立开发日记",
      niche: "Indie Hacker",
      targetAudience: "Founders",
      toneRules: "Authentic, zero hype",
      ctaGoal: "Comments",
      keywords: ["buildinpublic", "saas"],
      primaryPlatforms: ["xiaohongshu", "x"],
    })
    assert.equal(created.targetAudience, "Founders")
    assert.equal(created.toneRules, "Authentic, zero hype")
    assert.deepEqual(created.primaryPlatforms, ["xiaohongshu", "x"])
    assert.equal(created.isBuiltin, false)

    ipc.removeProfile(created.id)
    assert.equal(ipc.listProfiles().length, 1)
  } finally {
    db.close()
  }
})

test("ipcAdapter maps viral status filmed <-> produced and publication/metrics overview", async () => {
  const { db, store, ipc, getCopied, getOpenedUrl } = setup()
  try {
    const viral = store.upsertViralItem({
      platform: "xiaohongshu",
      postUrl: "https://www.xiaohongshu.com/explore/abc123",
      author: "@indie",
      title: "3 分钟做一条爆款产品片",
      views: 50000,
      likes: 2000,
      bookmarks: 3200,
      comments: 140,
      velocityScore: 10,
      hookBreakdown: {
        hookType: "反差钩子",
        openingLine: "前3秒直出成片对比",
        coreValue: "演示痛点解决",
        ctaPattern: "引导评论领模板",
        whyItWorked: "强化前后对比",
      },
      composerPrompt: "拍一条20秒对比片",
    })

    const listed = ipc.listViralItems({ platform: "xiaohongshu" })
    assert.equal(listed.length, 1)
    assert.equal(listed[0]!.sourceUrl, "https://www.xiaohongshu.com/explore/abc123")
    assert.ok(listed[0]!.hookBreakdown?.openingHook.includes("前3秒直出成片对比"))

    const filmed = ipc.patchViralItem(viral.id, { status: "filmed", projectId: "proj-linked-1" })
    assert.equal(filmed?.status, "filmed")
    assert.equal(filmed?.projectId, "proj-linked-1")
    assert.equal(store.listViralItems()[0]!.status, "produced")
    assert.equal(store.listViralItems()[0]!.projectId, "proj-linked-1")

    const copies = await ipc.generatePlatformCopies({
      sourceTitle: "Rookie 一键剪辑产品片",
      sourceSummary: "演示用桌面端自动巡检并剪出高质量回应短片",
      platforms: ["xiaohongshu", "youtube"],
    })
    assert.equal(copies.length, 2)
    assert.ok(copies[0]!.aspectRatioHint)

    const batch = ipc.createPublishBatch({
      copies: copies.map((c) => ({
        platform: c.platform,
        title: c.title,
        body: c.body,
        tags: c.tags,
        aiLabeled: c.aiLabeled,
      })),
    })
    assert.equal(batch.length, 2)
    assert.ok(batch[0]!.batchId && batch[0]!.batchId === batch[1]!.batchId)

    const prefill = await ipc.launchPublishPrefill(batch[0]!.id)
    assert.equal(prefill.ok, true)
    assert.equal(prefill.via, "external")
    assert.ok(getCopied().length > 0)
    assert.ok(getOpenedUrl().includes("xiaohongshu.com"))

    const marked = ipc.updatePublication(batch[0]!.id, {
      status: "published",
      publishedUrl: "https://www.xiaohongshu.com/explore/pub999",
    })
    assert.equal(marked?.status, "published")

    const snap = ipc.recordMetricSnapshot({
      publicationId: batch[0]!.id,
      windowTag: "24h",
      views: 12000,
      likes: 600,
      bookmarks: 900,
      comments: 45,
      shares: 30,
      notes: "Strong retention in first 5s",
    })
    assert.equal(snap.platform, "xiaohongshu")
    assert.equal(snap.views, 12000)
    assert.equal(snap.notes, "Strong retention in first 5s")

    const overviewEn = ipc.getOverview("en")
    assert.ok(overviewEn.weeklyDigest.includes("Published 1 works"))

    const overview = ipc.getOverview()
    assert.equal(overview.publishedCount, 1)
    assert.equal(overview.totalViews, 12000)
    assert.equal(typeof overview.weeklyDigest, "string")
    assert.ok(overview.weeklyDigest.includes("12,000"))
    assert.equal(overview.platformBreakdown.length, 1)
  } finally {
    db.close()
  }
})
