import assert from "node:assert/strict"
import { test } from "node:test"

import { agyAdapter, claudeAdapter, createAgyParser, createClaudeParser, safePrompt } from "./providers"
import type { AgentEvent } from "./types"

// Recorded from `agy -p … --output-format stream-json --json-schema …` (agy 1.5.31), tools list trimmed.
const AGY_STREAM = [
  `{"event":"init","conversation_id":"c-1","init":{"cwd":"/tmp/x","tools":["search_web","read_url_content"],"permission_mode":"request-review"}}`,
  `{"event":"step_update","step_update":{"conversation_id":"c-1","step_index":0,"state":"DONE","step_type":"user_input"}}`,
  `{"event":"step_update","step_update":{"conversation_id":"c-1","step_index":1,"state":"DONE","step_type":"agent_response","text_delta":"{\\"model\\":\\"Gemini Neon\\",\\"ok\\":true}\\n","usage":{"input_tokens":10933,"output_tokens":2107,"total_tokens":13040}}}`,
  `{"event":"step_update","step_update":{"conversation_id":"c-1","step_index":2,"state":"DONE","step_type":"finish"}}`,
  `{"event":"result","result":{"conversation_id":"c-1","status":"SUCCESS","response":"{\\"model\\":\\"Gemini Neon\\",\\"ok\\":true}\\n","structured_output":{"model":"Gemini Neon","ok":true},"usage":{"input_tokens":10933,"output_tokens":2107,"total_tokens":13040}}}`,
]

test("agy stream yields start, text, and the validated structured result", () => {
  const parser = createAgyParser()
  const events: AgentEvent[] = AGY_STREAM.flatMap((l) => parser.push(l))
  assert.deepEqual(events[0], { kind: "started", conversationId: "c-1" })
  assert.ok(events.some((e) => e.kind === "text"))
  assert.ok(!events.some((e) => e.kind === "tool"), "user_input/finish/agent_response are not tools")
  const out = parser.finish(0)
  assert.equal(out.ok, true)
  assert.deepEqual(out.structured, { model: "Gemini Neon", ok: true })
  assert.equal(out.usage?.totalTokens, 13040)
  assert.equal(out.conversationId, "c-1")
})

test("agy tool steps become named tool events", () => {
  // Recorded from agy 1.5.31: tool steps carry step_type "tool" plus tool_name.
  const parser = createAgyParser()
  const [active] = parser.push(`{"event":"step_update","step_update":{"step_index":2,"state":"ACTIVE","step_type":"tool","tool_name":"search_web","tool_info":{"name":"search_web","parameters":{"query":"Show HN"}}}}`)
  const [done] = parser.push(`{"event":"step_update","step_update":{"step_index":2,"state":"DONE","step_type":"tool","tool_name":"search_web"}}`)
  assert.deepEqual(active, { kind: "tool", name: "search_web", state: "running" })
  assert.deepEqual(done, { kind: "tool", name: "search_web", state: "done" })
})

test("agy without a result reports noise and exit code", () => {
  const parser = createAgyParser()
  parser.push("Error: not signed in")
  const out = parser.finish(1)
  assert.equal(out.ok, false)
  assert.match(out.error ?? "", /not signed in/)
})

test("agy non-success result is a failure", () => {
  const parser = createAgyParser()
  parser.push(`{"event":"result","result":{"status":"TIMEOUT"}}`)
  const out = parser.finish(0)
  assert.equal(out.ok, false)
  assert.equal(out.error, "TIMEOUT")
})

test("claude stream with structured output succeeds", () => {
  const parser = createClaudeParser()
  const events = [
    `{"type":"system","subtype":"init","session_id":"s-1"}`,
    `{"type":"assistant","message":{"content":[{"type":"tool_use","name":"WebSearch"}]}}`,
    `{"type":"user","message":{"content":[{"type":"tool_result","is_error":false}]}}`,
    `{"type":"assistant","message":{"content":[{"type":"text","text":"done"}]}}`,
    `{"type":"result","subtype":"success","is_error":false,"result":"done","structured_output":{"ok":true},"session_id":"s-1","usage":{"input_tokens":10,"output_tokens":5}}`,
  ].flatMap((l) => parser.push(l))
  assert.deepEqual(events.map((e) => e.kind), ["started", "tool", "tool", "text"])
  const out = parser.finish(0)
  assert.equal(out.ok, true)
  assert.deepEqual(out.structured, { ok: true })
  assert.equal(out.usage?.totalTokens, 15)
})

test("claude unrecognized model surfaces the CLI's own message", () => {
  // Recorded on this machine: Claude Code configured with a model it does not recognize.
  const parser = createClaudeParser()
  parser.push(`[claude-code:unrecognized_model] {"model":"k3.1-pro","query_source":"sdk"}`)
  parser.push(`{"type":"result","subtype":"error_during_execution","is_error":true,"session_id":"s-2"}`)
  const out = parser.finish(1)
  assert.equal(out.ok, false)
  assert.match(out.error ?? "", /unrecognized_model/)
})

test("research access never grants shell or file writes", () => {
  const req = { provider: "agy" as const, prompt: "find leads", cwd: "/tmp", access: "research" as const, timeoutSec: 60 }
  const agy = agyAdapter.buildArgs(req)
  const settings = JSON.parse(agy[agy.indexOf("--settings") + 1]!)
  assert.ok(settings.permissions.deny.includes("command(*)"))
  assert.ok(settings.permissions.deny.includes("write_file(*)"))
  assert.notEqual(settings.toolPermission, "always-proceed")

  const claude = claudeAdapter.buildArgs({ ...req, provider: "claude-code" })
  const disallowed = claude.slice(claude.indexOf("--disallowedTools") + 1)
  for (const tool of ["Bash", "Write", "Edit"]) assert.ok(disallowed.includes(tool), tool)
  assert.ok(claude.includes("--strict-mcp-config"))
})

test("prompts that look like flags are neutralized", () => {
  assert.equal(safePrompt("--help me"), "\n--help me")
  assert.equal(safePrompt("  find leads "), "find leads")
})
