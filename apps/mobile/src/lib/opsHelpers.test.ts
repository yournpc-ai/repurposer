import assert from "node:assert/strict"
import test from "node:test"

import {
  buildPlatformCaption,
  buildSplitPlatformClipboard,
  checkCopyGuardrails,
  DEFAULT_ACCOUNT_PRESETS,
  estimateTeleprompterDurationSec,
  normalizeBaseUrl,
  parseSharedInboxPayload,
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
