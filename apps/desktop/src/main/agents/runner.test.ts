import assert from "node:assert/strict"
import { mkdtemp, rm, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

import { createAgyParser } from "./providers"
import { AgentRunner } from "./runner"
import { agentEnv, parseEnvBlock } from "./shellEnv"
import type { ProviderAdapter } from "./types"

const FAKE = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "fake-cli.mjs")

/** A provider whose "binary" is node running the fake CLI, exposed on a temp PATH. */
async function fakeRunner(mode: string, extra: Partial<ProviderAdapter> = {}) {
  const bin = await mkdtemp(join(tmpdir(), "rookie-runner-"))
  await symlink(process.execPath, join(bin, "fakecli"))
  const adapter: ProviderAdapter = {
    id: "agy",
    label: "Fake",
    binary: "fakecli",
    versionArgs: ["--version"],
    envPrefixes: ["FAKE_"],
    buildArgs: () => [FAKE, mode],
    createParser: createAgyParser,
    ...extra,
  }
  const runner = new AgentRunner({
    adapters: { agy: adapter, "claude-code": adapter },
    shellEnv: async () => ({ PATH: bin, FAKE_TOKEN: "provider-secret" }),
    appEnv: { HOME: "/home/test", STRIPE_SECRET_KEY: "unrelated", PATH: "/usr/bin" },
  })
  return { runner, cleanup: () => rm(bin, { recursive: true, force: true }) }
}

const request = { provider: "agy" as const, prompt: "p", cwd: tmpdir(), access: "research" as const, timeoutSec: 30 }

test("a run returns the provider's structured result", async () => {
  const { runner, cleanup } = await fakeRunner("stream")
  const events: string[] = []
  const result = await runner.run(request, (e) => events.push(e.kind)).done
  await cleanup()
  assert.equal(result.status, "succeeded")
  assert.deepEqual(result.structured, { ok: true })
  assert.deepEqual(events, ["started"])
})

test("cancel kills the whole process tree", async () => {
  let pids: number[] = []
  const parser = createAgyParser()
  const { runner, cleanup } = await fakeRunner("hang", {
    createParser: () => ({
      push(line) {
        const msg = JSON.parse(line)
        if (msg.pids) pids = msg.pids
        return []
      },
      finish: parser.finish,
    }),
  })
  const handle = runner.run(request)
  while (pids.length < 2) await new Promise((r) => setTimeout(r, 50))
  assert.ok(runner.cancel(handle.runId))
  const result = await handle.done
  await new Promise((r) => setTimeout(r, 300))
  await cleanup()
  assert.equal(result.status, "cancelled")
  for (const pid of pids) assert.throws(() => process.kill(pid, 0), `pid ${pid} still alive`)
})

test("a missing binary fails clearly without spawning", async () => {
  const { runner, cleanup } = await fakeRunner("stream", { binary: "definitely-not-installed" })
  const result = await runner.run(request).done
  await cleanup()
  assert.equal(result.status, "failed")
  assert.match(result.error ?? "", /not installed/)
})

test("the child environment keeps provider vars and drops unrelated secrets", async () => {
  const { runner, cleanup } = await fakeRunner("env")
  const result = await runner.run(request).done
  await cleanup()
  const env = result.structured as Record<string, string>
  assert.equal(env.FAKE_TOKEN, "provider-secret")
  assert.equal(env.HOME, "/home/test")
  assert.equal(env.STRIPE_SECRET_KEY, undefined)
})

test("agentEnv allowlist and PATH fallbacks", () => {
  const env = agentEnv({ PATH: "/a", ANTHROPIC_API_KEY: "k", HTTPS_PROXY: "http://p", LC_ALL: "C" }, { DATABASE_URL: "x" }, ["ANTHROPIC_"])
  assert.equal(env.ANTHROPIC_API_KEY, "k")
  assert.equal(env.HTTPS_PROXY, "http://p")
  assert.equal(env.LC_ALL, "C")
  assert.equal(env.DATABASE_URL, undefined)
  assert.ok(env.PATH!.startsWith("/a:"))
  assert.ok(env.PATH!.includes("/opt/homebrew/bin"))
})

test("parseEnvBlock handles values containing '='", () => {
  assert.deepEqual(parseEnvBlock("A=1\0B=x=y\0\0"), { A: "1", B: "x=y" })
})
