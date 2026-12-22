import assert from "node:assert/strict"
import { test } from "node:test"

import { InvalidInput, automationInput, id, leadPatch, limit, optionalDay } from "./validate"

test("ids, days and limits are strictly shaped", () => {
  assert.equal(id("builtin-daily-leads"), "builtin-daily-leads")
  assert.throws(() => id("../etc"), InvalidInput)
  assert.throws(() => id(42), InvalidInput)
  assert.equal(optionalDay(undefined), undefined)
  assert.equal(optionalDay("2026-12-21"), "2026-12-21")
  assert.throws(() => optionalDay("2026-12-21; DROP"), InvalidInput)
  assert.throws(() => limit(10_000), InvalidInput)
})

test("automation input rejects unknown providers, kinds and oversize prompts", () => {
  const ok = automationInput({ name: " Leads ", kind: "leads", providerId: "agy", prompt: "find", timeoutSec: 600 })
  assert.equal(ok.name, "Leads")
  assert.throws(() => automationInput({ name: "x", kind: "leads", providerId: "bash", prompt: "p" }), InvalidInput)
  assert.throws(() => automationInput({ name: "x", kind: "shell", providerId: "agy", prompt: "p" }), InvalidInput)
  assert.throws(() => automationInput({ name: "x", kind: "leads", providerId: "agy", prompt: "p".repeat(8001) }), InvalidInput)
  assert.throws(() => automationInput({ name: "x", kind: "leads", providerId: "agy", prompt: "p", timeoutSec: 5 }), InvalidInput)
})

test("lead patch accepts only known fields with the right types", () => {
  assert.deepEqual(leadPatch({ commented: true, actualComment: "hi", commentUrl: "https://x.com/c" }), {
    videoCreated: undefined,
    commented: true,
    skipped: undefined,
    actualComment: "hi",
    commentUrl: "https://x.com/c",
    projectId: undefined,
    notes: undefined,
  })
  assert.throws(() => leadPatch({ commented: "yes" }), InvalidInput)
  assert.throws(() => leadPatch({ commentUrl: "javascript:alert(1)" }), InvalidInput)
  assert.equal(leadPatch({ projectId: null }).projectId, null)
})
