import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

import type { AgentRunner } from "../agents/runner"
import { LocalCliModelStore, matchQuotaForModel, parseAgyModelsOutput, parseAgyUsageOutput } from "./cliStore"

test("parseAgyModelsOutput collapses effort variants into unique model families with exact CLI effort tiers", () => {
  const sample = [
    "Fetching available models...",
    "gemini-4-neon-high            Gemini Neon (High)",
    "gemini-4-neon-xhigh           Gemini Neon (XHigh)",
    "gemini-4-neon-medium          Gemini Neon (Medium)",
    "gemini-4-neon-low             Gemini Neon (Low)",
    "gemini-4-carbon-medium        Gemini Carbon (Medium)",
    "gemini-4-carbon-high          Gemini Carbon (High)",
    "gemini-4-carbon-low           Gemini Carbon (Low)",
    "gemini-pro-orchestrator-neon  Orchestrator (Neon)",
    "claude-opus-5-5-low           Claude Opus 5.5 (Low)",
    "claude-opus-5-5-medium        Claude Opus 5.5 (Medium)",
    "claude-opus-5-5-high          Claude Opus 5.5 (High)",
    "",
  ].join("\n")

  const models = parseAgyModelsOutput(sample)
  assert.equal(models.length, 4)
  assert.equal(models[0]?.id, "gemini-4-neon-high")
  assert.equal(models[0]?.name, "Gemini Neon")
  assert.deepEqual(models[0]?.efforts, ["low", "medium", "high", "xhigh"])
  assert.equal(models[0]?.effortModelIds?.xhigh, "gemini-4-neon-xhigh")

  assert.equal(models[1]?.name, "Gemini Carbon")
  assert.deepEqual(models[1]?.efforts, ["low", "medium", "high"])

  assert.equal(models[2]?.name, "Orchestrator (Neon)")
  assert.equal(models[2]?.efforts, undefined)

  assert.equal(models[3]?.id, "claude-opus-5-5-high")
  assert.deepEqual(models[3]?.efforts, ["low", "medium", "high"])
})

test("LocalCliModelStore does not scan or enable models until explicitly authorized via forceRefresh", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rookie-cli-store-"))
  let detectCalls = 0
  const fakeRunner = {
    async detect(id: string) {
      detectCalls += 1
      return id === "agy"
        ? { id, installed: true, path: "/nonexistent/agy", version: "1.5.31" }
        : { id, installed: false }
    },
  } as unknown as AgentRunner

  try {
    const store = new LocalCliModelStore({
      dataDir: dir,
      workRoot: join(dir, "work"),
      runner: fakeRunner,
      shellEnv: async () => ({}),
    })

    // Fresh install: no scanning, no auto-enabled models
    assert.deepEqual(await store.listEnabledModels(), [])
    const before = await store.listProviders(false)
    assert.equal(detectCalls, 0)
    assert.equal(before.every((p) => p.scanned === false && p.installed === false), true)

    // User authorizes scan (forceRefresh = true)
    const after = await store.listProviders(true)
    assert.equal(detectCalls, 2)
    const agy = after.find((p) => p.id === "agy")
    assert.equal(agy?.scanned, true)
    assert.equal(agy?.installed, true)
    assert.ok((agy?.enabledModels.length ?? 0) > 0)

    // Subsequent calls remember authorization and return enabled models
    const enabled = await store.listEnabledModels()
    assert.ok(enabled.length > 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("parseAgyUsageOutput parses arbitrary quota windows and matchQuotaForModel routes Gemini vs Claude", () => {
  const sample = [
    "Gemini Models\tWeekly Limit Remaining\t88%\t2026-12-26T22:01:40Z",
    "Gemini Models\tFive Hour Limit Remaining\t91%\t2026-12-21T12:02:43Z",
    "Claude and GPT models\tWeekly Limit Remaining\t39%\t2026-12-24T20:26:36Z",
    "Claude and GPT models\tFive Hour Limit Remaining\t0%\t2026-12-21T11:24:12Z",
  ].join("\n")

  const quotas = parseAgyUsageOutput(sample)
  assert.equal(quotas.length, 2)
  assert.equal(quotas[0]?.group, "Gemini Models")
  assert.deepEqual(
    quotas[0]?.windows.map((w) => [w.label, w.remainingPct]),
    [
      ["5h limit", 91],
      ["Weekly limit", 88],
    ],
  )
  assert.deepEqual(
    quotas[1]?.windows.map((w) => [w.label, w.remainingPct]),
    [
      ["5h limit", 0],
      ["Weekly limit", 39],
    ],
  )

  // Also handles space-padded `agy usage` output with header & spinner carriage returns.
  const spaced = [
    "⠋ Fetching usage...\rQuota:",
    "Gemini Models          Weekly Limit Remaining     49%   2026-12-27 06:01 CST",
    "Gemini Models          Five Hour Limit Remaining  82%   2026-12-24 03:02 CST",
  ].join("\n")
  const spacedQuotas = parseAgyUsageOutput(spaced)
  assert.deepEqual(
    spacedQuotas[0]?.windows.map((w) => [w.label, w.remainingPct]),
    [
      ["5h limit", 82],
      ["Weekly limit", 49],
    ],
  )

  assert.equal(matchQuotaForModel("gemini-4-neon-high", quotas)?.group, "Gemini Models")
  assert.equal(matchQuotaForModel("claude-opus-5-5-high", quotas)?.group, "Claude and GPT models")
})
