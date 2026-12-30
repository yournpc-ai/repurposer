import assert from "node:assert/strict"
import test from "node:test"

import {
  buildPlatformCaption,
  buildSplitPlatformClipboard,
  checkCopyGuardrails,
  DEFAULT_ACCOUNT_PRESETS,
  estimateTeleprompterDurationSec,
  groupExportsByMaster,
  normalizeBaseUrl,
  parseSharedInboxPayload,
  resolveExportForPlatform,
} from "./opsHelpers"

test("checkCopyGuardrails catches astrology banned words and platform caps", () => {
  const psychAccount = DEFAULT_ACCOUNT_PRESETS.find((a) => a.id === "acct-four-lens-psych")!
  const issues = checkCopyGuardrails({
    platform: "xiaohongshu",
    title: "天蝎座男生会容易共情吗？算命都说100%准，速来加V看运势",
    body: "从四维人格交叉拆解天蝎男的防御机制。",
    bannedWords: psychAccount.bannedWords,
  })
  assert.ok(issues.some((i) => i.kind === "title_cap"))
  assert.ok(issues.some((i) => i.kind === "banned_word" && i.word === "算命"))
  assert.ok(issues.some((i) => i.kind === "banned_word" && i.word === "加V"))
})

test("buildPlatformCaption formats tags cleanly and obeys X 280 char limit", () => {
  const caption = buildPlatformCaption({
    platform: "x",
    title: "Before vs Rookie",
    body: "A".repeat(320),
    tags: ["#AI", "VideoEditing", "Rookie", "ExtraIgnoredTag"],
    ctaSuffix: "Comment RAW",
  })
  assert.ok(caption.length <= 280)
  assert.ok(caption.endsWith("…"))
})

test("normalizeBaseUrl and estimateTeleprompterDurationSec behave predictably", () => {
  assert.equal(normalizeBaseUrl("api.rookie.ai/"), "https://api.rookie.ai")
  assert.equal(normalizeBaseUrl("http://192.168.1.9:8000///"), "http://192.168.1.9:8000")
  assert.equal(estimateTeleprompterDurationSec(""), 0)
  const sec = estimateTeleprompterDurationSec("都说天蝎男没共情力？其实你完全搞反了。".repeat(7))
  assert.ok(sec >= 20 && sec <= 40)
})


test("buildSplitPlatformClipboard separates title and body+tags cleanly for Xiaohongshu", () => {
  const split = buildSplitPlatformClipboard({
    platform: "xiaohongshu",
    title: "天蝎男真的没共情吗？",
    body: "从四维人格拆解他的防御墙。",
    tags: ["星座心理", "MBTI"],
    ctaSuffix: "评论区聊聊",
  })
  assert.equal(split.titleText, "天蝎男真的没共情吗？")
  assert.ok(!split.bodyText.includes("天蝎男真的没共情吗？"))
  assert.ok(split.bodyText.includes("从四维人格拆解他的防御墙。"))
  assert.ok(split.bodyText.includes("#星座心理 #MBTI"))
})

test("parseSharedInboxPayload extracts platform, URL, and markdown template from shared links", () => {
  const parsed = parseSharedInboxPayload(
    "Crazy before/after retention edit https://www.youtube.com/shorts/abc123XYZ?feature=share",
  )
  assert.equal(parsed.platformLabel, "YouTube")
  assert.equal(parsed.url, "https://www.youtube.com/shorts/abc123XYZ?feature=share")
  assert.ok(parsed.suggestedTitle.startsWith("YouTube 灵感 ·"))
  assert.ok(parsed.markdownBody.includes("https://www.youtube.com/shorts/abc123XYZ?feature=share"))
})

test("groupExportsByMaster collapses master + variants and resolves dedicated MP4 and cloud copy per platform", () => {
  const groups = groupExportsByMaster([
    {
      id: "master-1",
      title: "天蝎 INTJ 恐惧回避冷战拆解",
      project_id: "proj-1",
      project_title: "四维人格第 1 期",
      video_url: "https://cdn.example/master-1.mp4",
      poster_url: "https://cdn.example/master-1.jpg",
      duration_seconds: 38,
      parent_output_id: null,
      target_platform: null,
      adaptation_mode: null,
      platform_copies: {
        xiaohongshu: {
          title: "天蝎男冷战不是不爱",
          body: "恐惧回避+蓝黄性格的内耗防御机制。",
          tags: ["星座心理", "MBTI"],
        },
      },
      created_at: "2026-12-30T00:10:00Z",
    },
    {
      id: "var-dy",
      title: "天蝎 INTJ 恐惧回避冷战拆解 · 抖音(去重微调版)",
      project_id: "proj-1",
      project_title: "四维人格第 1 期",
      video_url: "https://cdn.example/var-dy.mp4",
      poster_url: "https://cdn.example/var-dy.jpg",
      duration_seconds: 38,
      parent_output_id: "master-1",
      target_platform: "douyin",
      adaptation_mode: "subtle_dedup",
      platform_copies: {
        douyin: {
          title: "天蝎男一吵架就消失？其实他早就判了死刑",
          body: "评论区报你的星座+MBTI+依恋型！",
          tags: ["天蝎座", "依恋类型"],
        },
      },
      created_at: "2026-12-30T00:12:00Z",
    },
    {
      id: "var-ig",
      title: "天蝎 INTJ 恐惧回避冷战拆解 · Instagram Reels(去重微调版)",
      project_id: "proj-1",
      project_title: "四维人格第 1 期",
      video_url: "https://cdn.example/var-ig.mp4",
      poster_url: "https://cdn.example/var-ig.jpg",
      duration_seconds: 38,
      parent_output_id: "master-1",
      target_platform: "instagram_reels",
      adaptation_mode: "subtle_dedup",
      platform_copies: {},
      created_at: "2026-12-30T00:13:00Z",
    },
  ])

  assert.equal(groups.length, 1)
  const g = groups[0]!
  assert.equal(g.displayTitle, "天蝎 INTJ 恐惧回避冷战拆解")
  assert.equal(g.variantCount, 2)
  assert.equal(g.cloudCopyCount, 2)

  // Douyin gets dedicated variant + Douyin cloud copy
  const dy = resolveExportForPlatform(g, "douyin")
  assert.equal(dy.item.id, "var-dy")
  assert.equal(dy.isDedicatedVariant, true)
  assert.equal(dy.cloudCopy?.title, "天蝎男一吵架就消失？其实他早就判了死刑")

  // Instagram maps instagram_reels -> instagram dedicated variant
  const ig = resolveExportForPlatform(g, "instagram")
  assert.equal(ig.item.id, "var-ig")
  assert.equal(ig.isDedicatedVariant, true)

  // Xiaohongshu falls back to master MP4 while still delivering synced Xiaohongshu copy
  const xhs = resolveExportForPlatform(g, "xiaohongshu")
  assert.equal(xhs.item.id, "master-1")
  assert.equal(xhs.isDedicatedVariant, false)
  assert.equal(xhs.cloudCopy?.title, "天蝎男冷战不是不爱")
})
