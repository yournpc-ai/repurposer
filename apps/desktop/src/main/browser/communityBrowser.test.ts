import assert from "node:assert/strict"
import test from "node:test"

import {
  buildPlatformSearchUrl,
  hasPlatformLoginCookie,
  isAllowedCommunityUrl,
  parseYouTubeSearchHtml,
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

test("parseYouTubeSearchHtml extracts videos from ytInitialData without requiring a browser", () => {
  const payload = {
    contents: {
      twoColumnSearchResultsRenderer: {
        primaryContents: {
          sectionListRenderer: {
            contents: [
              {
                itemSectionRenderer: {
                  contents: [
                    {
                      videoRenderer: {
                        videoId: "xyz987654",
                        title: { runs: [{ text: "AI Video Editing Workflow 2026" }] },
                        ownerText: { runs: [{ text: "Creator Studio" }] },
                        publishedTimeText: { simpleText: "2 hours ago" },
                        shortViewCountText: { simpleText: "14K views" },
                        detailedMetadataSnippets: [
                          { snippetText: { runs: [{ text: "Testing fast cuts with AI" }] } },
                        ],
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      },
    },
  }
  const html = `<html><script>var ytInitialData = ${JSON.stringify(payload)};</script></html>`
  const items = parseYouTubeSearchHtml(html, 5)
  assert.equal(items.length, 1)
  assert.equal(items[0]?.url, "https://www.youtube.com/watch?v=xyz987654")
  assert.equal(items[0]?.title, "AI Video Editing Workflow 2026")
  assert.equal(items[0]?.author, "Creator Studio")
  assert.equal(items[0]?.publishedText, "2 hours ago")
  assert.equal(items[0]?.metricsText, "14K views")
})
