import assert from "node:assert/strict"
import test from "node:test"

import { parseAgyModelsOutput } from "./cliStore"

test("parseAgyModelsOutput parses tab-separated agy models lines cleanly", () => {
  const sample = [
    "Fetching available models...",
    "gemini-4-neon-high\tGemini Neon (High)",
    "gemini-4-carbon-medium\tGemini Carbon (Medium)",
    "claude-opus-5-5-high\tClaude Opus 5.5 (High)",
    "",
  ].join("\n")

  const models = parseAgyModelsOutput(sample)
  assert.equal(models.length, 3)
  assert.equal(models[0]?.id, "gemini-4-neon-high")
  assert.equal(models[0]?.name, "Gemini Neon (High)")
  assert.equal(models[2]?.id, "claude-opus-5-5-high")
})
