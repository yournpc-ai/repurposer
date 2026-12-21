import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

import type { AgentRunner } from "../agents/runner"
import { Ledger } from "../ledger/store"
import { TaskService, type AutomationRunEvent } from "./service"

function makeSseResponse(events: Array<{ event: string; data: unknown }>): Response {
  const text = events.map((e) => `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`).join("")
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(text))
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  })
}

test("TaskService runs leads task via Rookie API using Home Composer default model and saves structured leads", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rookie-tasksvc-"))
  const ledger = new Ledger(join(dir, "desktop.db"))
  const events: AutomationRunEvent[] = []
  const calls: Array<{ url: string; body: Record<string, unknown> }> = []

  const fakeRunner = {
    run: () => {
      throw new Error("CLI runner should not be called for Rookie cloud/BYOK models")
    },
    cancel: () => false,
    disposeAll: async () => {},
  } as unknown as AgentRunner

  const service = new TaskService(ledger, fakeRunner, dir, (ev) => events.push(ev), {
    apiOrigin: "http://127.0.0.1:8018",
    dataDir: dir,
    today: () => "2026-12-21",
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url)
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
      calls.push({ url: u, body })

      if (u.endsWith("/api/v1/automations/run")) {
        return makeSseResponse([
          { event: "start", data: { provider: "rookie-cloud", model: body.model } },
          { event: "tool", data: { name: "search_web", input: { query: "Show HN video" } } },
          { event: "text", data: { delta: "Found 1 launch." } },
          {
            event: "result",
            data: {
              text: "Found 1 launch.",
              structured: {
                leads: [
                  {
                    productName: "SparkCut",
                    platform: "Show HN",
                    postUrl: "https://news.ycombinator.com/item?id=99",
                    commentDraft: "Nice launch!",
                    composerPrompt: "Make a 20s video for SparkCut",
                  },
                ],
              },
              usage: { inputTokens: 800, outputTokens: 120, costUsd: 0.002 },
            },
          },
        ])
      }
      return new Response("not found", { status: 404 })
    }) as typeof fetch,
  })

  try {
    service.syncAuth("jwt-token-123")
    service.syncComposerDefaultModel("MiniMax-M4")

    const task = ledger.upsertAutomation({
      id: "leads-task-1",
      name: "每日推广线索",
      kind: "leads",
      prompt: "Find launches",
      model: null, // follows Home Composer default ("MiniMax-M4")
    })

    const finished = new Promise<AutomationRunEvent>((resolve) => {
      const check = setInterval(() => {
        const hit = events.find((e) => e.type === "finished")
        if (hit) {
          clearInterval(check)
          resolve(hit)
        }
      }, 10)
    })

    service.runNow(task.id, "manual")
    const doneEv = await finished
    assert.equal(doneEv.type, "finished")
    if (doneEv.type === "finished") {
      assert.equal(doneEv.run.status, "succeeded")
      assert.equal(doneEv.run.leadCount, 1)
    }

    const runCall = calls.find((c) => c.url.endsWith("/api/v1/automations/run"))!
    assert.equal(runCall.body.model, "MiniMax-M4")

    const leads = ledger.listLeads("2026-12-21")
    assert.equal(leads.length, 1)
    assert.equal(leads[0]?.productName, "SparkCut")
  } finally {
    await service.dispose()
    ledger.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
