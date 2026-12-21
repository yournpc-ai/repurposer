import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"

import type { AgentRunner } from "../agents/runner"
import type { AgentEvent } from "../agents/types"
import type { AutomationRun, Ledger, RunTrigger } from "../ledger/store"
import { LEADS_SCHEMA, normalizeLeads } from "./leads"

export type AutomationRunEvent =
  | { type: "started"; run: AutomationRun }
  | { type: "progress"; runId: string; event: AgentEvent }
  | { type: "finished"; run: AutomationRun }

export class TaskBusyError extends Error {
  constructor() {
    super("This task is already running")
  }
}

/** Runs ledger tasks through the local agent runner. One run per task at a time. */
export class TaskService {
  private readonly handles = new Map<string, { agentRunId?: string; done: Promise<void> }>()

  constructor(
    private readonly ledger: Ledger,
    private readonly runner: AgentRunner,
    private readonly workRoot: string,
    private readonly emit: (event: AutomationRunEvent) => void,
    private readonly today: () => string = () => new Date().toDateString(),
  ) {}

  runNow(taskId: string, trigger: RunTrigger = "manual"): AutomationRun {
    const task = this.ledger.getAutomation(taskId)
    if (!task) throw new Error("Unknown task")
    const run = this.ledger.startRun(task.id, task.providerId, trigger)
    if (!run) throw new TaskBusyError()
    this.emit({ type: "started", run })

    const entry: { agentRunId?: string; done: Promise<void> } = { done: Promise.resolve() }
    entry.done = (async () => {
      const cwd = await mkdtemp(join(this.workRoot, "run-"))
      try {
        const handle = this.runner.run(
          {
            provider: task.providerId,
            cwd,
            access: "research",
            model: task.model ?? undefined,
            timeoutSec: task.timeoutSec,
            jsonSchema: LEADS_SCHEMA as unknown as Record<string, unknown>,
            prompt: `${task.prompt}\n\nToday is ${this.today()}. Return the final answer as JSON matching the provided schema.`,
          },
          (event) => this.emit({ type: "progress", runId: run.id, event }),
        )
        entry.agentRunId = handle.runId
        const result = await handle.done
        if (result.status === "succeeded") this.ledger.saveLeads(run.id, normalizeLeads(result.structured))
        this.ledger.finishRun(run.id, result)
      } catch (err) {
        this.ledger.finishRun(run.id, { status: "failed", error: err instanceof Error ? err.message : String(err) })
      } finally {
        await rm(cwd, { recursive: true, force: true })
        this.handles.delete(run.id)
        const settled = this.ledger.getRun(run.id)
        if (settled) this.emit({ type: "finished", run: settled })
      }
    })()
    this.handles.set(run.id, entry)
    return run
  }

  cancel(runId: string): boolean {
    const agentRunId = this.handles.get(runId)?.agentRunId
    return agentRunId ? this.runner.cancel(agentRunId) : false
  }

  /** Cancel everything and wait until each run is settled in the ledger. */
  async dispose(): Promise<void> {
    const pending = [...this.handles.values()].map((h) => h.done)
    await this.runner.disposeAll()
    await Promise.all(pending)
  }
}
