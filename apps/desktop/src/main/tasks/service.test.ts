import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

import type { AgentRunner } from "../agents/runner"
import type { GmailSendInput, GmailService } from "../integrations/gmail"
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

test("TaskService runs daily_report via Rookie API using Home Composer default model, saves report, and delivers via native Gmail OAuth + Webhook", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rookie-tasksvc-"))
  const ledger = new Ledger(join(dir, "desktop.db"))
  const events: AutomationRunEvent[] = []
  const calls: Array<{ url: string; body: Record<string, unknown> }> = []
  const gmailSent: GmailSendInput[] = []

  const fakeRunner = {
    run: () => {
      throw new Error("CLI runner should not be called for Rookie cloud/BYOK models")
    },
    cancel: () => false,
    disposeAll: async () => {},
  } as unknown as AgentRunner

  const fakeGmail = {
    getStatus: () => ({
      connected: true,
      email: "founder@gmail.com",
      name: "Founder",
      mode: "broker" as const,
      connectedAt: "2026-12-21T00:00:00Z",
      hasCustomClient: false,
      customClientId: null,
      lastError: null,
    }),
    sendEmail: async (input: GmailSendInput) => {
      gmailSent.push(input)
      return { id: "gmail_msg_1", to: input.to || "founder@gmail.com", mode: "send" as const }
    },
    createDraft: async (input: GmailSendInput) => {
      gmailSent.push(input)
      return { id: "gmail_draft_1", to: input.to || "founder@gmail.com", mode: "draft" as const }
    },
  } as unknown as GmailService

  const service = new TaskService(ledger, fakeRunner, dir, (ev) => events.push(ev), {
    apiOrigin: "http://127.0.0.1:8018",
    dataDir: dir,
    gmail: fakeGmail,
    today: () => "2026-12-21",
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url)
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
      calls.push({ url: u, body })

      if (u.endsWith("/api/v1/automations/run")) {
        return makeSseResponse([
          { event: "start", data: { provider: "rookie-cloud", model: body.model } },
          { event: "tool", data: { name: "list_user_projects", input: {} } },
          { event: "text", data: { delta: "# 每日复盘日报\n\n- 今日线索 1 条\n" } },
          {
            event: "result",
            data: {
              text: "# 每日复盘日报\n\n- 今日线索 1 条\n",
              usage: { inputTokens: 800, outputTokens: 120, costUsd: 0.002 },
            },
          },
        ])
      }
      if (u === "https://hooks.example.com/rookie") {
        return new Response("ok", { status: 200 })
      }
      return new Response("not found", { status: 404 })
    }) as typeof fetch,
  })

  try {
    service.syncAuth("jwt-token-123")
    service.syncComposerDefaultModel("MiniMax-M4")

    ledger.saveLeads(
      null,
      [
        {
          productName: "SparkCut",
          postUrl: "https://news.ycombinator.com/item?id=99",
          commentDraft: "Nice launch!",
          composerPrompt: "Make a 20s video",
        },
      ],
      "2026-12-21",
    )

    const task = ledger.upsertAutomation({
      id: "daily-rep-1",
      name: "每日复盘日报",
      kind: "daily_report",
      prompt: "Generate daily review",
      model: null, // follows Home Composer default ("MiniMax-M4")
      delivery: {
        emailEnabled: true,
        emailTo: "boss@rookie.ai",
        emailMode: "send",
        webhookUrl: "https://hooks.example.com/rookie",
      },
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
      assert.ok(doneEv.report)
      assert.equal(doneEv.report.deliveredEmail, true)
      assert.equal(doneEv.report.deliveredWebhook, true)
      assert.equal(doneEv.report.deliveryError, null)
    }

    // Verify native Gmail service sent the email directly (no Resend API call)
    assert.equal(gmailSent.length, 1)
    assert.equal(gmailSent[0]?.to, "boss@rookie.ai")
    assert.ok(gmailSent[0]?.subject.includes("每日复盘日报"))
    assert.ok(!calls.some((c) => c.url.includes("deliver-email")))

    // Verify Rookie API received Home Composer's selected model & local leads context
    const runCall = calls.find((c) => c.url.endsWith("/api/v1/automations/run"))!
    assert.equal(runCall.body.model, "MiniMax-M4")
    const localCtx = runCall.body.local_context as { summary: { leads: number } }
    assert.equal(localCtx.summary.leads, 1)

    // Verify persisted in daily_reports
    const reports = ledger.listReports()
    assert.equal(reports.length, 1)
    assert.equal(reports[0]?.deliveredEmail, true)
    assert.equal(reports[0]?.deliveredWebhook, true)
  } finally {
    await service.dispose()
    ledger.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
