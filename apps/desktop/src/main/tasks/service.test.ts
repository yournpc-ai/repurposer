import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

import type { AgentRunner } from "../agents/runner"
import { Ledger } from "../ledger/store"
import type { DesktopAgentStreamEvent } from "../sessions/types"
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

test("TaskService scouts YouTube in background browser, creates a Sidebar project conversation, saves leads, and formats Markdown brief", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rookie-tasksvc-"))
  const ledger = new Ledger(join(dir, "desktop.db"))
  const events: AutomationRunEvent[] = []
  const agentEvents: DesktopAgentStreamEvent[] = []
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
    today: () => "2026-12-22",
    emitAgentEvent: (ev) => agentEvents.push(ev),
    browser: {
      scout: async (platform, query) => ({
        platform,
        query,
        needsLogin: false,
        items: [
          {
            platform: "youtube",
            title: "How I Cut Editing Time by 80% with AI",
            author: "CreatorLab",
            url: "https://www.youtube.com/watch?v=abc123",
            snippet: "Walkthrough of my editing pipeline",
          },
        ],
      }),
    },
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url)
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
      calls.push({ url: u, body })

      if (u.endsWith("/api/v1/projects")) {
        return new Response(JSON.stringify({ id: "proj-yt-1" }), { status: 201 })
      }
      if (u.endsWith("/api/v1/automations/run")) {
        return makeSseResponse([
          { event: "start", data: { provider: "rookie-cloud", model: body.model } },
          {
            event: "result",
            data: {
              text: "精选了 1 条高价值 YouTube 视频。",
              structured: {
                leads: [
                  {
                    productName: "CreatorLab · AI Editing",
                    platform: "YouTube",
                    postUrl: "https://www.youtube.com/watch?v=abc123",
                    visualAngle: "拍一条 20 秒对比剪辑前后的短片",
                    commentDraft: "The pacing breakdown at 2:10 is super clear!",
                    composerPrompt: "Make a 20s response video about AI editing speed.",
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
      id: "yt-task-1",
      name: "YouTube 热门视频巡检",
      kind: "leads",
      platform: "youtube",
      searchQuery: "AI video editor",
      prompt: "Find YouTube videos",
      model: null,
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

    const started = service.runNow(task.id, "manual")
    const doneEv = await finished
    assert.equal(doneEv.type, "finished")
    if (doneEv.type === "finished") {
      assert.equal(doneEv.run.status, "succeeded")
      assert.equal(doneEv.run.leadCount, 1)
      assert.equal(doneEv.run.projectId, "proj-yt-1")
      assert.ok(doneEv.run.sessionId?.startsWith("local:"))
    }

    // Verify browser_items passed to Rookie API
    const runCall = calls.find((c) => c.url.endsWith("/api/v1/automations/run"))!
    assert.equal(runCall.body.model, "MiniMax-M4")
    const ctx = runCall.body.local_context as { browser_items: Array<{ url: string }> }
    assert.equal(ctx.browser_items[0]?.url, "https://www.youtube.com/watch?v=abc123")

    // Verify Sidebar conversation & turn saved with Markdown brief and automation_meta
    const sessions = ledger.listLocalSessions("proj-yt-1")
    assert.equal(sessions.length, 1)
    const turns = ledger.listLocalTurns(sessions[0]!.id)
    assert.equal(turns.length, 1)
    const meta = turns[0]?.automation_meta as { run_id: string; platform: string }
    assert.equal(meta.run_id, started.id)
    assert.equal(meta.platform, "youtube")

    // Verify leads queryable by runId
    const byRun = ledger.listLeadsByRun(started.id)
    assert.equal(byRun.length, 1)
    assert.equal(byRun[0]?.productName, "CreatorLab · AI Editing")
    assert.ok(agentEvents.some((e) => e.type === "sessions_changed" && e.projectId === "proj-yt-1"))
  } finally {
    await service.dispose()
    ledger.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("TaskService gracefully pauses inside the conversation when X requires login", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rookie-tasksvc-x-"))
  const ledger = new Ledger(join(dir, "desktop.db"))
  const events: AutomationRunEvent[] = []

  const fakeRunner = {
    run: () => {
      throw new Error("Should not invoke CLI when X login is required")
    },
    cancel: () => false,
    disposeAll: async () => {},
  } as unknown as AgentRunner

  const service = new TaskService(ledger, fakeRunner, dir, (ev) => events.push(ev), {
    apiOrigin: "http://127.0.0.1:8018",
    dataDir: dir,
    today: () => "2026-12-22",
    browser: {
      scout: async (platform, query) => ({
        platform,
        query,
        needsLogin: true,
        items: [],
      }),
    },
    fetchImpl: (async (url: string | URL | Request) => {
      if (String(url).endsWith("/api/v1/projects")) {
        return new Response(JSON.stringify({ id: "proj-x-login" }), { status: 201 })
      }
      return new Response("unexpected", { status: 500 })
    }) as typeof fetch,
  })

  try {
    service.syncAuth("jwt-token-123")
    const task = ledger.upsertAutomation({
      id: "x-task-1",
      name: "X 社区动态巡检",
      kind: "leads",
      platform: "x",
      searchQuery: "AI video editor",
      prompt: "Find X posts",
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
      assert.equal(doneEv.needsLoginPlatform, "x")
      assert.equal(doneEv.run.projectId, "proj-x-login")
      const turns = ledger.listLocalTurns(doneEv.run.sessionId!)
      const meta = turns[0]?.automation_meta as { needs_login_platform?: string }
      assert.equal(meta.needs_login_platform, "x")
    }
  } finally {
    await service.dispose()
    ledger.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
