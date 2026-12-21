import assert from "node:assert/strict"
import { test } from "node:test"

import { normalizeLeads } from "./leads"

test("normalizeLeads keeps valid entries, dedupes by post URL and drops unsafe URLs", () => {
  const leads = normalizeLeads({
    leads: [
      { productName: "A", postUrl: "https://news.ycombinator.com/item?id=1", commentDraft: "d", composerPrompt: "p", commentCount: 3.6 },
      { productName: "A again", postUrl: "https://news.ycombinator.com/item?id=1", commentDraft: "d", composerPrompt: "p" },
      { productName: "B", postUrl: "javascript:alert(1)", commentDraft: "d", composerPrompt: "p" },
      { productName: "C", postUrl: "https://example.com/c", commentDraft: "", composerPrompt: "p" },
      { productName: "D", postUrl: "https://example.com/d", commentDraft: "d", composerPrompt: "p", websiteUrl: "file:///etc/passwd" },
    ],
  })
  assert.deepEqual(leads.map((l) => l.productName), ["A", "D"])
  assert.equal(leads[0]?.commentCount, 4)
  assert.equal(leads[1]?.websiteUrl, undefined)
})

test("normalizeLeads tolerates junk", () => {
  assert.deepEqual(normalizeLeads(null), [])
  assert.deepEqual(normalizeLeads({ leads: "nope" }), [])
})
