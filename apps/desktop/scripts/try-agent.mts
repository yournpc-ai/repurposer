// Manual end-to-end check of a real local CLI run through the production runner code.
// Usage: pnpm --dir apps/desktop exec tsx scripts/try-agent.mts [agy|claude-code]
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { ADAPTERS } from "../src/main/agents/providers"
import { AgentRunner } from "../src/main/agents/runner"
import { loginShellEnv } from "../src/main/agents/shellEnv"
import type { ProviderId } from "../src/main/agents/types"
import { LEADS_SCHEMA, normalizeLeads } from "../src/main/tasks/leads"

const provider = (process.argv[2] ?? "agy") as ProviderId
let shell: Promise<Record<string, string>> | undefined
const runner = new AgentRunner({ adapters: ADAPTERS, shellEnv: () => (shell ??= loginShellEnv()) })

console.log("detect:", await runner.detect(provider))
const cwd = await mkdtemp(join(tmpdir(), "rookie-task-"))
const started = Date.now()
const result = await runner.run(
  {
    provider,
    cwd,
    access: "research",
    timeoutSec: 300,
    jsonSchema: LEADS_SCHEMA as unknown as Record<string, unknown>,
    prompt: [
      "Find 2 products launched on Show HN (news.ycombinator.com/show) in the last 7 days that would benefit from a short promo video.",
      "Use web search and read the pages. For each, return the exact Show HN post URL, the product website, a one-sentence visual angle,",
      "a specific, non-generic English comment draft that references something concrete in the post, and a composerPrompt asking Rookie",
      "to make a 20-second promo video for the product website.",
    ].join(" "),
  },
  (e) => console.log("event:", JSON.stringify(e)),
).done

console.log(`status: ${result.status} in ${((Date.now() - started) / 1000).toFixed(1)}s`)
if (result.error) console.log("error:", result.error)
console.log("usage:", result.usage)
console.log("leads:", JSON.stringify(normalizeLeads(result.structured), null, 2))
