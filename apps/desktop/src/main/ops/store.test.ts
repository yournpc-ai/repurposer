import assert from "node:assert/strict"
import { test } from "node:test"
import { DatabaseSync } from "node:sqlite"

import { OpsStore } from "./store"

function freshStore(): { db: DatabaseSync; store: OpsStore } {
  const db = new DatabaseSync(":memory:")
  let tick = 0
  const store = new OpsStore(db, () => new Date(Date.UTC(2026, 11, 22, 10, 0, tick++)))
  return { db, store }
}

test("seedDefaults idempotently creates preset-rookie-growth only when empty", () => {
  const { store } = freshStore()
  store.seedDefaults()
  const profiles = store.listProfiles()
  assert.equal(profiles.length, 1)
  assert.equal(profiles[0]?.id, "preset-rookie-growth")
  assert.equal(profiles[0]?.name, "Rookie 官方增长")
  assert.deepEqual(profiles[0]?.platforms, ["youtube", "x", "xiaohongshu", "douyin"])
  assert.equal(profiles[0]?.isDefault, true)

  store.upsertProfile({
    id: "preset-rookie-growth",
    name: "Custom Name",
    niche: "AI",
    audience: "Devs",
    toneGuidelines: "Concise",
    ctaGoal: "Follow",
    isDefault: true,
  })
  store.seedDefaults()
  assert.equal(store.listProfiles().length, 1)
  assert.equal(store.getProfile("preset-rookie-growth")?.name, "Custom Name")

  // If a non-preset profile exists, seedDefaults should not add preset.
  const second = freshStore().store
  second.upsertProfile({
    name: "Indie Maker",
    niche: "SaaS",
    audience: "Founders",
    toneGuidelines: "Direct",
    ctaGoal: "Try now",
  })
  second.seedDefaults()
  assert.equal(second.listProfiles().length, 1)
})

test("profile default switching and cascading behaviors work properly", () => {
  const { store } = freshStore()
  store.seedDefaults()
  const p2 = store.upsertProfile({
    name: "Tech Deep Dive",
    niche: "AI Infra",
    audience: "Engineers",
    toneGuidelines: "Technical",
    ctaGoal: "Subscribe",
    platforms: ["youtube", "bilibili"],
    isDefault: true,
  })
  assert.equal(store.getDefaultProfile()?.id, p2.id)
  assert.equal(store.getProfile("preset-rookie-growth")?.isDefault, false)

  store.setDefaultProfile("preset-rookie-growth")
  assert.equal(store.getDefaultProfile()?.id, "preset-rookie-growth")
  assert.equal(store.getProfile(p2.id)?.isDefault, false)

  const acc = store.upsertWatchlist({
    profileId: p2.id,
    platform: "bilibili",
    handle: "@tech",
    displayName: "Tech Up",
    profileUrl: "https://space.bilibili.com/123",
    followerCount: 50000,
  })
  assert.equal(store.listWatchlist(p2.id).length, 1)

  store.removeProfile(p2.id)
  // ON DELETE SET NULL keeps watchlist row intact
  assert.equal(store.getWatchlistAccount(acc.id)?.profileId, null)
})

test("watchlist and viral items upsert preserves status unless explicitly changed", () => {
  const { store } = freshStore()
  const acc = store.upsertWatchlist({
    platform: "xiaohongshu",
    handle: "creator1",
    displayName: "创作者一号",
    profileUrl: "https://www.xiaohongshu.com/user/profile/123",
  })
  assert.equal(acc.lastCheckedAt, null)
  const touched = store.touchWatchlistChecked(acc.id)
  assert.ok(touched?.lastCheckedAt)

  const first = store.upsertViralItem({
    watchlistId: acc.id,
    platform: "xiaohongshu",
    postUrl: "https://www.xiaohongshu.com/explore/abc",
    author: "创作者一号",
    title: "3个AI剪辑技巧",
    views: 10000,
    likes: 500,
    bookmarks: 300,
    velocityScore: 1.5,
    hookBreakdown: {
      hookType: "listicle_hook",
      openingLine: "3个技巧省下2小时",
      coreValue: "高效工作流",
      ctaPattern: "收藏备用",
      whyItWorked: "高藏赞比",
    },
    composerPrompt: "参考制作",
  })
  store.updateViralItemStatus(first.id, "saved")

  // Re-upsert same postUrl refreshes metrics while preserving "saved" status.
  const refreshed = store.upsertViralItem({
    watchlistId: acc.id,
    platform: "xiaohongshu",
    postUrl: "https://www.xiaohongshu.com/explore/abc",
    author: "创作者一号",
    title: "3个AI剪辑技巧（更新）",
    views: 25000,
    likes: 1200,
    bookmarks: 900,
    velocityScore: 3.75,
  })
  assert.equal(refreshed.id, first.id)
  assert.equal(refreshed.status, "saved")
  assert.equal(refreshed.views, 25000)
  assert.equal(refreshed.hookBreakdown?.hookType, "listicle_hook")

  assert.equal(store.listViralItems({ platform: "xiaohongshu", status: "saved" }).length, 1)
  assert.equal(store.listViralItems({ platform: "youtube" }).length, 0)

  store.removeWatchlist(acc.id)
  assert.equal(store.listViralItems()[0]?.watchlistId, null)
})

test("publications CRUD and metric snapshots cascade deletion", () => {
  const { store } = freshStore()
  const pub = store.upsertPublication({
    projectId: "proj-1",
    outputId: "out-1",
    localVideoPath: "/tmp/demo.mp4",
    platform: "youtube",
    title: "Launch Demo",
    body: "Full walkthrough",
    tags: ["AI", "Launch"],
    status: "draft",
  })
  assert.equal(pub.aiLabeled, true)
  assert.equal(store.listPublications({ projectId: "proj-1" }).length, 1)

  const patched = store.patchPublication(pub.id, {
    status: "published",
    publishedUrl: "https://www.youtube.com/watch?v=xyz",
    publishedAt: "2026-12-22T12:00:00Z",
  })
  assert.equal(patched?.status, "published")
  assert.equal(patched?.publishedUrl, "https://www.youtube.com/watch?v=xyz")

  const snap1 = store.recordMetricSnapshot({
    publicationId: pub.id,
    capturedAt: "2026-12-22T13:00:00Z",
    windowTag: "24h",
    views: 500,
    likes: 40,
    bookmarks: 10,
  })
  const snap2 = store.recordMetricSnapshot({
    publicationId: pub.id,
    capturedAt: "2026-12-23T13:00:00Z",
    windowTag: "72h",
    views: 2500,
    likes: 180,
    bookmarks: 90,
  })
  assert.equal(store.listMetricSnapshots(pub.id).length, 2)
  assert.equal(store.listMetricSnapshots(pub.id)[0]?.id, snap2.id)
  assert.equal(store.latestMetricByPublication()[pub.id]?.id, snap2.id)
  assert.ok(snap1.id !== snap2.id)

  store.removePublication(pub.id)
  assert.equal(store.getPublication(pub.id), null)
  assert.equal(store.listMetricSnapshots(pub.id).length, 0)
})
