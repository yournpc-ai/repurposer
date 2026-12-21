import { execFile, spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { createInterface } from "node:readline"

import { agentEnv, resolveBinary } from "./shellEnv"
import type { AgentEvent, AgentResult, AgentRunRequest, ProviderAdapter, ProviderId, ProviderStatus } from "./types"

const KILL_GRACE_MS = 5000
const HARD_TIMEOUT_SLACK_MS = 15000
const STDERR_LIMIT = 16 * 1024

export interface AgentRunnerOptions {
  adapters: Record<ProviderId, ProviderAdapter>
  /** Login-shell environment, resolved once and cached by the caller. */
  shellEnv: () => Promise<Record<string, string>>
  appEnv?: Record<string, string | undefined>
  maxConcurrent?: number
}

export interface RunHandle {
  runId: string
  done: Promise<AgentResult>
}

interface ActiveRun {
  child: ChildProcess
  reason?: "cancelled" | "timed_out"
  closed: Promise<void>
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Terminate the whole process group (CLIs spawn helpers), escalating to SIGKILL. */
function killGroup(child: ChildProcess): void {
  const pid = child.pid
  if (!pid) return
  const signal = (sig: NodeJS.Signals) => {
    try {
      process.kill(-pid, sig)
    } catch {
      child.kill(sig)
    }
  }
  signal("SIGTERM")
  setTimeout(() => {
    if (alive(pid) || child.exitCode === null) signal("SIGKILL")
  }, KILL_GRACE_MS).unref()
}

export class AgentRunner {
  private readonly active = new Map<string, ActiveRun>()
  private readonly queue: Array<() => void> = []
  private running = 0

  constructor(private readonly options: AgentRunnerOptions) {}

  private async envFor(adapter: ProviderAdapter): Promise<Record<string, string>> {
    return agentEnv(await this.options.shellEnv(), this.options.appEnv ?? process.env, adapter.envPrefixes)
  }

  async detect(id: ProviderId): Promise<ProviderStatus> {
    const adapter = this.options.adapters[id]
    const env = await this.envFor(adapter)
    const path = await resolveBinary(adapter.binary, env.PATH ?? "")
    if (!path) return { id, label: adapter.label, installed: false }
    return new Promise((resolve) => {
      execFile(path, adapter.versionArgs, { env, timeout: 15000 }, (error, stdout, stderr) => {
        const version = `${stdout}${stderr}`.trim().split("\n")[0]
        resolve({ id, label: adapter.label, installed: true, path, version: error ? undefined : version, error: error?.message })
      })
    })
  }

  run(req: AgentRunRequest, onEvent: (event: AgentEvent) => void = () => undefined): RunHandle {
    const runId = randomUUID()
    const done = this.acquire().then(() => this.execute(runId, req, onEvent)).finally(() => this.release())
    return { runId, done }
  }

  cancel(runId: string): boolean {
    const run = this.active.get(runId)
    if (!run) return false
    run.reason ??= "cancelled"
    killGroup(run.child)
    return true
  }

  /** Stop every run and wait until the processes have actually exited. */
  async disposeAll(): Promise<void> {
    const runs = [...this.active.values()]
    for (const run of runs) {
      run.reason ??= "cancelled"
      killGroup(run.child)
    }
    await Promise.all(runs.map((r) => r.closed))
  }

  private acquire(): Promise<void> {
    const max = this.options.maxConcurrent ?? 2
    if (this.running < max) {
      this.running++
      return Promise.resolve()
    }
    return new Promise((resolve) => this.queue.push(() => (this.running++, resolve())))
  }

  private release(): void {
    this.running--
    this.queue.shift()?.()
  }

  private async execute(runId: string, req: AgentRunRequest, onEvent: (e: AgentEvent) => void): Promise<AgentResult> {
    const adapter = this.options.adapters[req.provider]
    const env = await this.envFor(adapter)
    const binary = await resolveBinary(adapter.binary, env.PATH ?? "")
    if (!binary) return { status: "failed", text: "", error: `${adapter.label} is not installed (looked for "${adapter.binary}" on PATH)` }

    const child = spawn(binary, adapter.buildArgs(req), {
      cwd: req.cwd,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    })
    const parser = adapter.createParser()
    let stderr = ""
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-STDERR_LIMIT)
    })
    const lines = createInterface({ input: child.stdout! })
    lines.on("line", (line) => {
      for (const event of parser.push(line)) onEvent(event)
    })

    let resolveClosed!: () => void
    const run: ActiveRun = { child, closed: new Promise((r) => (resolveClosed = r)) }
    this.active.set(runId, run)

    const timer = setTimeout(() => {
      run.reason ??= "timed_out"
      killGroup(child)
    }, req.timeoutSec * 1000 + HARD_TIMEOUT_SLACK_MS)

    const exitCode = await new Promise<number | null>((resolve) => {
      child.once("error", (err) => {
        stderr += `\n${err.message}`
        resolve(null)
      })
      child.once("close", (code) => resolve(code))
    })
    clearTimeout(timer)
    lines.close()
    this.active.delete(runId)
    resolveClosed()

    if (run.reason) return { status: run.reason, text: "", error: run.reason === "timed_out" ? `Timed out after ${req.timeoutSec}s` : undefined }
    const { ok, ...outcome } = parser.finish(exitCode)
    const error = ok ? undefined : [outcome.error, stderr.trim()].filter(Boolean).join("\n").slice(-4000)
    return { status: ok ? "succeeded" : "failed", ...outcome, error }
  }
}
