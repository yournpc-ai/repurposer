import assert from "node:assert/strict"
import { test } from "node:test"

import {
  adaptCopyForPlatform,
  ALL_SOCIAL_PLATFORMS,
  computeSaveRatio,
  computeVelocityScore,
  detectPlatformFromUrl,
  getSocialPlatformSpec,
  isAllowedSocialUrl,
  isSocialPlatformId,
  normalizeHashtags,
  SOCIAL_PLATFORMS,
} from "./platforms"

test("SOCIAL_PLATFORMS covers all 8 required platforms with expected capabilities", () => {
  assert.equal(ALL_SOCIAL_PLATFORMS.length, 8)
  assert.equal(SOCIAL_PLATFORMS.length, 8)
  assert.deepEqual(
    SOCIAL_PLATFORMS.map((p) => p.id),
    ["youtube", "x", "tiktok", "instagram", "xiaohongshu", "douyin", "bilibili", "channels"],
  )
  for (const spec of SOCIAL_PLATFORMS) {
    assert.equal(spec.supportsPublishPrefill, true)
    assert.ok(spec.uploadUrl.startsWith("https://"))
    assert.ok(spec.analyticsUrl.startsWith("https://"))
    assert.ok(spec.homeUrl.startsWith("https://"))
    if (spec.id === "channels") {
      assert.equal(spec.supportsScout, false)
      assert.equal(spec.supportsReply, false)
    } else {
      assert.equal(spec.supportsScout, true)
      assert.equal(spec.supportsReply, true)
    }
  }
  assert.equal(isSocialPlatformId("xiaohongshu"), true)
  assert.equal(isSocialPlatformId("unknown"), false)
  assert.equal(getSocialPlatformSpec("channels")?.region, "cn")
  assert.equal(getSocialPlatformSpec("missing"), null)
})

test("isAllowedSocialUrl and detectPlatformFromUrl enforce strict https + allowed hosts", () => {
  assert.equal(detectPlatformFromUrl("https://www.youtube.com/watch?v=abc"), "youtube")
  assert.equal(detectPlatformFromUrl("https://studio.youtube.com/channel/UC/videos/upload"), "youtube")
  assert.equal(detectPlatformFromUrl("https://x.com/rookie/status/123"), "x")
  assert.equal(detectPlatformFromUrl("https://twitter.com/rookie"), "x")
  assert.equal(detectPlatformFromUrl("https://www.tiktok.com/@creator/video/1"), "tiktok")
  assert.equal(detectPlatformFromUrl("https://www.instagram.com/reel/abc/"), "instagram")
  assert.equal(detectPlatformFromUrl("https://www.xiaohongshu.com/explore/123"), "xiaohongshu")
  assert.equal(detectPlatformFromUrl("https://creator.douyin.com/creator-micro/content/upload"), "douyin")
  assert.equal(detectPlatformFromUrl("https://www.bilibili.com/video/BV1xx"), "bilibili")
  assert.equal(detectPlatformFromUrl("https://channels.weixin.qq.com/platform/post/create"), "channels")

  assert.equal(isAllowedSocialUrl("https://www.xiaohongshu.com/explore/123"), true)
  assert.equal(isAllowedSocialUrl("http://www.youtube.com/watch?v=abc"), false)
  assert.equal(isAllowedSocialUrl("https://evil-youtube.com/watch?v=abc"), false)
  assert.equal(isAllowedSocialUrl("https://user:pass@x.com/home"), false)
  assert.equal(isAllowedSocialUrl("javascript:alert(1)"), false)
  assert.equal(isAllowedSocialUrl("not-a-url"), false)
})

test("normalizeHashtags strips leading hashes, trims, dedupes case-insensitively, and caps count", () => {
  const tags = normalizeHashtags(["#AI视频", "  ai视频  ", "##Growth", "growth", "", "   ", "Video Edit", "Extra"], 3)
  assert.deepEqual(tags, ["AI视频", "Growth", "VideoEdit"])
  assert.deepEqual(normalizeHashtags(["a", "b"], 0), [])
})

test("computeVelocityScore and computeSaveRatio calculate safely", () => {
  assert.equal(computeVelocityScore(25000, 10000), 2.5)
  assert.equal(computeVelocityScore(1234, 10000), 0.12)
  assert.ok(computeVelocityScore(5000, null, 200, 100) > computeVelocityScore(1000, null, 10, 0))
  assert.equal(computeVelocityScore(0, 0, 0, 0), 0)

  assert.equal(computeSaveRatio(50, 100), 0.5)
  assert.equal(computeSaveRatio(33, 100), 0.33)
  assert.equal(computeSaveRatio(10, 0), 0)
  assert.equal(computeSaveRatio(0, 0), 0)
})

test("adaptCopyForPlatform respects limits and creates native formats across all 8 platforms", () => {
  const longTitle = "如何用AI工具在10分钟内把长视频自动剪辑成适合多平台分发的高完播短视频合集"
  const longSummary =
    "第一步导入原片自动识别高光片段。\n第二步一键生成多平台原生口播字幕。\n第三步批量导出竖屏与横屏双版本。\n第四步配合数据复盘持续优化前3秒钩子，提升收藏和转化率。" +
    "补充说明：".repeat(30)

  for (const platform of ALL_SOCIAL_PLATFORMS) {
    const spec = getSocialPlatformSpec(platform)!
    const copy = adaptCopyForPlatform({
      platform,
      sourceTitle: longTitle,
      sourceSummary: longSummary,
      tags: ["#AI视频", "效率工具", "短视频", "剪辑", "增长", "独立开发", "工作流", "运营", "自媒体", "自动化", "AIGC"],
      ctaGoal: "收藏并关注获取模板",
      language: "zh",
    })
    assert.ok(copy.title.length <= spec.titleMaxLen, `${platform} title too long: ${copy.title.length} > ${spec.titleMaxLen}`)
    assert.ok(copy.body.length <= spec.bodyMaxLen, `${platform} body too long: ${copy.body.length} > ${spec.bodyMaxLen}`)
    assert.ok(copy.tags.length <= spec.maxTags, `${platform} tags too many: ${copy.tags.length} > ${spec.maxTags}`)
    assert.equal(copy.aiLabeled, true)
  }

  const xhs = adaptCopyForPlatform({
    platform: "xiaohongshu",
    sourceTitle: "AI剪辑工作流",
    sourceSummary: "自动找高光。\n自动配字幕。",
    language: "zh",
  })
  assert.ok(xhs.body.includes("• "))
  assert.ok(xhs.body.includes("#"))

  const bili = adaptCopyForPlatform({
    platform: "bilibili",
    sourceTitle: "AI剪辑实战",
    sourceSummary: "导入原片。\n导出成片。",
    language: "zh",
  })
  assert.ok(bili.body.includes("【本期简介】"))
  assert.ok(bili.body.includes("【核心看点】"))

  const x = adaptCopyForPlatform({
    platform: "x",
    sourceTitle: "Ship 8x faster with AI video repurposing",
    sourceSummary: "Turn one long product demo into platform-native clips in minutes with automatic highlights and captions.",
    tags: ["AI", "Video", "BuildInPublic", "Growth"],
    ctaGoal: "Bookmark for launch day",
    language: "en",
  })
  assert.ok(x.body.length <= 280)
  assert.ok(x.tags.length <= 3)

  const xDup = adaptCopyForPlatform({
    platform: "x",
    sourceTitle: "Ship faster with #AI",
    sourceSummary: "Ship faster with #AI",
    tags: ["ai", "Video", "BuildInPublic"],
    language: "en",
  })
  assert.ok(!xDup.body.includes("—"), `expected no duplicate separator in: ${xDup.body}`)
  assert.equal((xDup.body.match(/#ai/gi) ?? []).length, 1)
})
