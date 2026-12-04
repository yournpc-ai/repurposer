import { expect, it } from "vitest"
import { threadReducer, type Turn, type Frame } from "./threadReducer"

const opening: Turn = { turn_id: "t", run_id: "r", seq: 1, status: "working", user: { at: 0 } }
it("replays item revisions and Unicode deltas idempotently, then freezes on Stop", () => {
  let turns = threadReducer([], { type: "history", turns: [opening] })
  const apply = (data: Partial<Frame>) => {
    turns = threadReducer(turns, { type: "frame", frame: { turn_id: "t", seq: 2, ...data } })
  }
  const run = {
    kind: "action_run",
    id: "tools",
    calls: [],
    summary: "Read assets",
    status: "running",
    elapsed_ms: 0,
    started_at_ms: 0,
  } as const
  apply({ item: { ...run, calls: [] }, work_meta: { steps: [{ title: "Edit", status: "in_progress" }] } })
  apply({ item: { ...run, calls: [], status: "thinking" }, work_meta: {} })
  expect(turns[0].work?.items).toHaveLength(1)
  apply({ reply_delta: { offset: 0, text: "🎬", meta: { role: "final", streaming: true } } })
  const patch = { offset: 1, text: "ready", meta: { role: "final" as const } }
  apply({ reply_delta: patch })
  apply({ reply_delta: patch })
  apply({ seq: 1, status: "failed" })
  expect(turns[0].final_reply?.text).toBe("🎬ready")
  const [stopped] = threadReducer(turns, { type: "stop", id: "t", text: "🎬" })
  expect(stopped.work?.steps?.[0].status).toBe("stopped")
  expect(stopped.final_reply).toMatchObject({ role: "stopped", text: "🎬" })
})

it("promotes the provisional reply to a note in the same paint", () => {
  const final_reply = { role: "final" as const, streaming: true, message_id: "speech", text: "Checking." }
  const [turn] = threadReducer([{ ...opening, final_reply }], {
    type: "frame",
    frame: { turn_id: "t", seq: 2, item: { id: "speech", kind: "note", text: "Checking." }, work_meta: {} },
  })
  expect(turn.final_reply).toBeUndefined()
  expect(turn.work?.items).toEqual([{ id: "speech", kind: "note", text: "Checking." }])
})

it("updates final_reply feedback in place without losing rating on re-render", () => {
  const settled: Turn = {
    ...opening,
    status: "completed",
    final_reply: { role: "final", message_id: "m1", text: "Done." },
  }
  const rating = { rating: "good" as const, tags: [], reason: null, updated_at: "2026-12-04T00:00:00Z" }
  const [updated] = threadReducer([settled], { type: "feedback", messageId: "m1", feedback: rating })
  expect(updated.final_reply?.feedback).toEqual(rating)
  const [cleared] = threadReducer([updated], { type: "feedback", messageId: "m1", feedback: null })
  expect(cleared.final_reply?.feedback).toBeUndefined()
})
