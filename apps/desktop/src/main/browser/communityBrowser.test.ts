import assert from "node:assert/strict"
import test from "node:test"

import {
  buildPlatformSearchUrl,
  hasPlatformLoginCookie,
  isAllowedCommunityUrl,
} from "./communityBrowserHelpers"

test("hasPlatformLoginCookie detects YouTube and X auth cookies accurately", () => {
  assert.equal(hasPlatformLoginCookie("youtube", [{ name: "VISITOR_INFO1_LIVE", value: "abc12345" }]), false)
  assert.equal(hasPlatformLoginCookie("youtube", [{ name: "SAPISID", value: "abc123456789" }]), true)
  assert.equal(hasPlatformLoginCookie("x", [{ name: "guest_id", value: "v1%3A123" }]), false)
  assert.equal(hasPlatformLoginCookie("x", [{ name: "auth_token", value: "abcdef1234567890" }]), true)
})

test("buildPlatformSearchUrl builds safe YouTube and X live search URLs", () => {
  const yt = buildPlatformSearchUrl("youtube", "AI video editing")
  assert.ok(yt.startsWith("https://www.youtube.com/results?"))
  assert.ok(yt.includes("AI+video+editing"))

  const x = buildPlatformSearchUrl("x", "remotion video agent")
  assert.ok(x.startsWith("https://x.com/search?"))
  assert.ok(x.includes("f=live"))
})

test("isAllowedCommunityUrl restricts reply assist strictly to https YouTube and X hosts", () => {
  assert.equal(isAllowedCommunityUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), true)
  assert.equal(isAllowedCommunityUrl("https://x.com/user/status/123456789"), true)
  assert.equal(isAllowedCommunityUrl("http://x.com/user/status/123"), false)
  assert.equal(isAllowedCommunityUrl("https://evil.example/x.com"), false)
})
