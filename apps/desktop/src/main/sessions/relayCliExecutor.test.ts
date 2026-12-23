import assert from "node:assert/strict"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

import type { AcpPromptContentBlock } from "./acpClient"
import { RelayCliExecutor } from "./relayCliExecutor"

test("RelayCliExecutor reuses one persistent agy ACP session per conversationId, appends addendum, streams events, and handles cancel", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rookie-relay-cli-"))
  try {
    const sent: Array<Record<string, unknown>> = []
    const upstreamCalls: Array<{ token: string; url: string | null; upstreamToken: string | null }> = []
    const createdSessions: Array<{ cwd: string; mcpUrl: string; mcpToken: string; systemPromptAppend: string }> = []
    const setModelCalls: Array<{ sessionId: string; modelId: string }> = []
    const cancelledSessions: string[] = []
    const invalidatedProviders: string[] = []
    const unregisteredTokens: string[] = []
    let registeredCount = 0

    let pendingPromptResolve: ((v: { stopReason: string }) => void) | null = null
    let promptCount = 0

    const executor = new RelayCliExecutor({
      apiOrigin: "http://127.0.0.1:8018/",
      sessionsRoot: dir,
      cliStore: {
        resolveModelForEffort: (_provider, model, effort) => ({
          model: effort === "xhigh" ? "gemini-4-neon-xhigh" : model,
          effort,
        }),
        invalidateQuotas: (provider) => {
          invalidatedProviders.push(provider ?? "agy")
        },
      },
      mcpBridge: {
        registerSession: async () => {
          registeredCount += 1
          return {
            url: "http://127.0.0.1:9999/mcp",
            token: `bridge-tok-${registeredCount}`,
            setUpstream: () => undefined,
          }
        },
        unregisterSession: (token) => {
          unregisteredTokens.push(token)
        },
        setSessionUpstream: (token, url, upstreamToken) => {
          upstreamCalls.push({ token, url, upstreamToken })
        },
      },
      acpClient: {
        createSession: async (input) => {
          createdSessions.push(input)
          return `acp-sess-${createdSessions.length}`
        },
        setModel: async (sessionId, modelId) => {
          setModelCalls.push({ sessionId, modelId })
        },
        prompt: async (_sessionId, blocks: AcpPromptContentBlock[], onUpdate) => {
          promptCount += 1
          assert.equal(blocks[0]?.type, "text")
          if (promptCount === 1) {
            onUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `turn-${promptCount}-ok` } })
            onUpdate({ sessionUpdate: "usage_update", used: 1200 * promptCount, size: 1_000_000 })
            return { stopReason: "end_turn" }
          }
          if (promptCount === 2) {
            onUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `turn-${promptCount}-ok` } })
            onUpdate({ sessionUpdate: "usage_update", used: 2400, size: 1_000_000 })
            return {
              stopReason: "end_turn",
              usage: { inputTokens: 67_256, cachedReadTokens: 884_346, outputTokens: 77_136 },
            }
          }
          return await new Promise<{ stopReason: string }>((resolve) => {
            pendingPromptResolve = resolve
          })
        },
        cancel: (sessionId) => {
          cancelledSessions.push(sessionId)
          pendingPromptResolve?.({ stopReason: "cancelled" })
          pendingPromptResolve = null
        },
        closeSession: () => undefined,
      },
      claudeRunner: {
        runTurn: async () => {
          throw new Error("unexpected claude call")
        },
      },
      capabilities: {
        getCached: () => ({ provider: "agy", tools: ["generate_image", "search_web"], discoveredAt: Date.now() }),
      },
      folders: {
        list: () => ["/Users/demo/Clips"],
      },
    })

    const send = (payload: Record<string, unknown>) => sent.push(payload)

    // Turn 1
    await executor.handleStart(
      {
        type: "cli_turn_start",
        requestId: "r1",
        provider: "agy",
        model: "gemini-4-neon-high",
        effort: "xhigh",
        conversationId: "conv-alpha",
        projectId: "proj-1",
        systemPrompt: "CANONICAL_PROMPT",
        userPrompt: "First message",
        mcpPath: "/api/v1/mcp/turn/t1",
        mcpToken: "utok-1",
      },
      send,
    )

    // Turn 2 (same conversationId -> reuses ACP session & bridge route)
    await executor.handleStart(
      {
        type: "cli_turn_start",
        requestId: "r2",
        provider: "agy",
        model: "gemini-4-neon-high",
        effort: "xhigh",
        conversationId: "conv-alpha",
        projectId: "proj-1",
        systemPrompt: "CANONICAL_PROMPT",
        userPrompt: "Second message",
        mcpPath: "/api/v1/mcp/turn/t2",
        mcpToken: "utok-2",
      },
      send,
    )

    assert.equal(registeredCount, 1)
    assert.equal(createdSessions.length, 1)
    assert.equal(createdSessions[0]?.cwd, join(dir, "conv_conv-alpha"))
    assert.equal(existsSync(join(dir, "conv_conv-alpha", "frames")), true)
    // System prompt starts with canonical prompt and appends concise Desktop addendum
    assert.equal(createdSessions[0]?.systemPromptAppend.startsWith("CANONICAL_PROMPT\n\n## Rookie Desktop Connection"), true)
    assert.equal(createdSessions[0]?.systemPromptAppend.includes("/Users/demo/Clips"), true)
    assert.equal(createdSessions[0]?.systemPromptAppend.includes("generate_image"), true)
    // setModel called only once when resolved model stayed gemini-4-neon-xhigh
    assert.deepEqual(setModelCalls, [{ sessionId: "acp-sess-1", modelId: "gemini-4-neon-xhigh" }])
    // Upstream swapped & cleared in finally for both turns
    assert.deepEqual(upstreamCalls, [
      { token: "bridge-tok-1", url: "http://127.0.0.1:8018/api/v1/mcp/turn/t1", upstreamToken: "utok-1" },
      { token: "bridge-tok-1", url: null, upstreamToken: null },
      { token: "bridge-tok-1", url: "http://127.0.0.1:8018/api/v1/mcp/turn/t2", upstreamToken: "utok-2" },
      { token: "bridge-tok-1", url: null, upstreamToken: null },
    ])
    assert.deepEqual(invalidatedProviders, ["agy", "agy"])
    assert.deepEqual(sent, [
      { type: "cli_text_delta", requestId: "r1", text: "turn-1-ok" },
      { type: "cli_usage", requestId: "r1", contextTokens: 1200, inputTokens: 1200, capacity: 1_000_000 },
      { type: "cli_turn_end", requestId: "r1", stopReason: "end_turn" },
      { type: "cli_text_delta", requestId: "r2", text: "turn-2-ok" },
      { type: "cli_usage", requestId: "r2", contextTokens: 2400, inputTokens: 2400, capacity: 1_000_000 },
      {
        type: "cli_usage",
        requestId: "r2",
        inputTokens: 951_602,
        outputTokens: 77_136,
        cachedTokens: 884_346,
        capacity: 1_000_000,
        final: true,
      },
      { type: "cli_turn_end", requestId: "r2", stopReason: "end_turn" },
    ])

    // Turn 3 -> cancel while in flight
    const turn3 = executor.handleStart(
      {
        type: "cli_turn_start",
        requestId: "r3",
        provider: "agy",
        model: "gemini-4-neon-high",
        conversationId: "conv-alpha",
        projectId: "proj-1",
        systemPrompt: "CANONICAL_PROMPT",
        userPrompt: "Wait forever",
        mcpPath: "/api/v1/mcp/turn/t3",
        mcpToken: "utok-3",
      },
      send,
    )
    await new Promise((r) => setImmediate(r))
    executor.handleCancel("r3")
    await turn3

    assert.deepEqual(cancelledSessions, ["acp-sess-1"])
    assert.deepEqual(sent[sent.length - 1], { type: "cli_turn_end", requestId: "r3", stopReason: "cancelled" })

    executor.dispose()
    assert.deepEqual(unregisteredTokens, ["bridge-tok-1"])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
