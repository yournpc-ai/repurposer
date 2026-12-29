import assert from "node:assert/strict"
import test from "node:test"

import {
  parseHackerNewsSearchJson,
  parseRedditSearchJson,
  parseYouTubeAutocompleteJson,
  parseYouTubeShortsFromHtml,
  scoutOverseasDemand,
} from "./overseasScout"

test("parseYouTubeAutocompleteJson extracts deduplicated search demand queries", () => {
  const list = parseYouTubeAutocompleteJson([
    "scorpio man",
    ["scorpio man empathy", "Scorpio Man Empathy", "scorpio man fearful avoidant", "  "],
  ])
  assert.deepEqual(list, ["scorpio man empathy", "scorpio man fearful avoidant"])
})

test("parseYouTubeShortsFromHtml extracts Shorts items from ytInitialData", () => {
  const payload = {
    contents: [
      {
        shortsLockupViewModel: {
          onTap: { innertubeCommand: { reelWatchEndpoint: { videoId: "shortXYZ123" } } },
          overlayMetadata: {
            primaryText: { content: "Before vs After AI Video Edit in 15s" },
            secondaryText: { content: "1.2M views" },
          },
        },
      },
    ],
  }
  const html = `<html><script>var ytInitialData = ${JSON.stringify(payload)};</script></html>`
  const items = parseYouTubeShortsFromHtml(html, 5)
  assert.equal(items.length, 1)
  assert.equal(items[0]?.url, "https://www.youtube.com/shorts/shortXYZ123")
  assert.equal(items[0]?.metricsText, "1.2M views")
})

test("parseRedditSearchJson ranks high-comment debate threads and computes debateRatio", () => {
  const items = parseRedditSearchJson({
    data: {
      children: [
        {
          data: {
            title: "Quiet post",
            permalink: "/r/mbti/comments/1/quiet/",
            subreddit_name_prefixed: "r/mbti",
            score: 10,
            num_comments: 2,
            selftext: "hello",
          },
        },
        {
          data: {
            title: "Why do Scorpio INTJ men shut down during conflict?",
            permalink: "/r/attachment_theory/comments/2/scorpio/",
            subreddit_name_prefixed: "r/attachment_theory",
            score: 80,
            num_comments: 190,
            selftext: "Every time I bring up feelings he withdraws...",
          },
        },
      ],
    },
  })
  assert.equal(items.length, 2)
  assert.equal(items[0]?.subreddit, "r/attachment_theory")
  assert.equal(items[0]?.debateRatio, 2.38)
})

test("parseHackerNewsSearchJson extracts real HN stories", () => {
  const stories = parseHackerNewsSearchJson({
    hits: [
      {
        objectID: "424242",
        title: "Show HN: AI before/after video editor",
        author: "founder1",
        url: "https://example.com/editor",
        points: 120,
        num_comments: 45,
      },
    ],
  })
  assert.equal(stories.length, 1)
  assert.equal(stories[0]?.hnUrl, "https://news.ycombinator.com/item?id=424242")
  assert.equal(stories[0]?.url, "https://example.com/editor")
})

test("scoutOverseasDemand aggregates all 4 public overseas sources without throwing on partial failure", async () => {
  const fakeFetch = (async (url: string | URL | Request) => {
    const u = String(url)
    if (u.includes("suggestqueries.google.com")) {
      return new Response(JSON.stringify(["ai editing", ["ai video editing before and after", "ai reels editor"]]), {
        status: 200,
      })
    }
    if (u.includes("youtube.com/results")) {
      const yt = {
        contents: [
          {
            videoRenderer: {
              videoId: "vid999",
              title: { simpleText: "Raw Footage to Viral Reel with AI" },
              ownerText: { runs: [{ text: "EditLab" }] },
              shortViewCountText: { simpleText: "420K views" },
            },
          },
        ],
      }
      return new Response(`<script>var ytInitialData = ${JSON.stringify(yt)};</script>`, { status: 200 })
    }
    if (u.includes("reddit.com/search.json")) {
      return new Response(
        JSON.stringify({
          data: {
            children: [
              {
                data: {
                  title: "Is AI editing killing manual retention edits?",
                  permalink: "/r/VideoEditing/comments/abc/ai/",
                  subreddit_name_prefixed: "r/VideoEditing",
                  score: 55,
                  num_comments: 130,
                  selftext: "Let's debate this...",
                },
              },
            ],
          },
        }),
        { status: 200 },
      )
    }
    return new Response("upstream hiccup", { status: 503 })
  }) as typeof fetch

  const bundle = await scoutOverseasDemand({
    queries: ["ai video editing"],
    fetchImpl: fakeFetch,
  })

  assert.equal(bundle.autocompleteSuggestions.length, 2)
  assert.equal(bundle.youtubeVideos.length, 1)
  assert.equal(bundle.redditDebates.length, 1)
  assert.equal(bundle.hackerNewsStories.length, 0)
})
