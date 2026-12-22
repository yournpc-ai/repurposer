import assert from "node:assert/strict"
import test from "node:test"

import { LocalModelRelay, type CliTurnStartMessage } from "./relay"
import type { LocalProviderStore } from "./store"

class FakeWebSocket extends EventTarget {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  static instances: FakeWebSocket[] = []

  readyState = FakeWebSocket.CONNECTING
  url: string
  sent: Array<Record<string, unknown>> = []
  closedWith?: { code?: number; reason?: string }

  constructor(url: string) {
    super()
    this.url = url
    FakeWebSocket.instances.push(this)
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>)
  }

  close(code?: number, reason?: string): void {
    this.closedWith = { code, reason }
    this.readyState = FakeWebSocket.CLOSED
    const ev = new Event("close") as Event & { code: number }
    ev.code = code ?? 1000
    this.dispatchEvent(ev)
  }

  simulateOpen(): void {
    this.readyState = FakeWebSocket.OPEN
    this.dispatchEvent(new Event("open"))
  }

  simulateMessage(payload: Record<string, unknown>): void {
    const ev = new Event("message") as Event & { data: string }
    ev.data = JSON.stringify(payload)
    this.dispatchEvent(ev)
  }

  simulateClose(code = 1006): void {
    this.readyState = FakeWebSocket.CLOSED
    const ev = new Event("close") as Event & { code: number }
    ev.code = code
    this.dispatchEvent(ev)
  }
}

const emptyStore = {
  hasAnyConfiguredKey: () => false,
  getSecretKey: () => null,
} as unknown as LocalProviderStore

async function withFakeWebSocket(fn: () => Promise<void>): Promise<void> {
  const original = globalThis.WebSocket
  FakeWebSocket.instances = []
  globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket
  try {
    await fn()
  } finally {
    globalThis.WebSocket = original
  }
}

test("LocalModelRelay connects when hasLocalCliEnabled() is true with 0 BYOK keys and dispatches CLI messages", async () => {
  await withFakeWebSocket(async () => {
    const started: CliTurnStartMessage[] = []
    const cancelled: string[] = []
    let disconnects = 0

    let resolveReq2!: () => void
    const relay = new LocalModelRelay({
      apiOrigin: "http://127.0.0.1:8018",
      store: emptyStore,
      hasLocalCliEnabled: async () => true,
      onCliTurnStart: async (req, send) => {
        started.push(req)
        send({ type: "cli_text_delta", requestId: req.requestId, text: "hello" })
        if (req.requestId === "req-2") {
          await new Promise<void>((resolve) => {
            resolveReq2 = resolve
          })
        }
      },
      onCliTurnCancel: (requestId) => {
        cancelled.push(requestId)
        if (requestId === "req-2") resolveReq2?.()
      },
      onDisconnect: () => {
        disconnects += 1
      },
    })

    try {
      relay.syncAuth("user-jwt")
      await new Promise((r) => setImmediate(r))
      assert.equal(FakeWebSocket.instances.length, 1)
      const ws = FakeWebSocket.instances[0]!
      assert.equal(ws.url, "ws://127.0.0.1:8018/api/v1/desktop/llm-relay")

      ws.simulateOpen()
      assert.deepEqual(ws.sent[0], { type: "auth", token: "user-jwt" })
      ws.simulateMessage({ type: "auth_ok", sessionId: "s1" })
      assert.equal(relay.getStatus().state, "connected")

      ws.simulateMessage({
        type: "cli_turn_start",
        requestId: "req-1",
        provider: "agy",
        model: "gemini-4-neon-high",
        conversationId: "conv-1",
        projectId: "proj-1",
        systemPrompt: "SYS",
        userPrompt: "Cut a trailer",
        mcpPath: "/api/v1/mcp/turn/abc",
        mcpToken: "turn-tok-1",
      })
      await new Promise((r) => setImmediate(r))
      assert.equal(started.length, 1)
      assert.equal(started[0]?.requestId, "req-1")
      assert.deepEqual(ws.sent[1], { type: "cli_text_delta", requestId: "req-1", text: "hello" })

      ws.simulateMessage({ type: "cli_turn_cancel", requestId: "req-1" })
      assert.deepEqual(cancelled, ["req-1"])

      // Start another turn and simulate WS disconnect -> should auto-cancel active turn
      ws.simulateMessage({
        type: "cli_turn_start",
        requestId: "req-2",
        provider: "claude-code",
        model: "sonnet",
        conversationId: "conv-2",
        projectId: "proj-1",
        systemPrompt: "SYS",
        userPrompt: "Second turn",
        mcpPath: "/api/v1/mcp/turn/def",
        mcpToken: "turn-tok-2",
      })
      await new Promise((r) => setImmediate(r))
      ws.simulateClose(4401)
      assert.equal(cancelled.includes("req-2"), true)
      assert.ok(disconnects >= 1)
    } finally {
      relay.dispose()
    }
  })
})

test("LocalModelRelay ignores stale async hasLocalCliEnabled() resolution after syncAuth(null)", async () => {
  await withFakeWebSocket(async () => {
    let resolveEnabled!: (v: boolean) => void
    const relay = new LocalModelRelay({
      apiOrigin: "http://127.0.0.1:8018",
      store: emptyStore,
      hasLocalCliEnabled: () =>
        new Promise<boolean>((resolve) => {
          resolveEnabled = resolve
        }),
    })

    try {
      relay.syncAuth("user-jwt")
      relay.syncAuth(null)
      resolveEnabled(true)
      await new Promise((r) => setImmediate(r))
      assert.equal(FakeWebSocket.instances.length, 0)
      assert.equal(relay.getStatus().state, "disconnected")
    } finally {
      relay.dispose()
    }
  })
})
