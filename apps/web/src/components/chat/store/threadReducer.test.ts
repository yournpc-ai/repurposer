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
  const [stopped] = threadReducer(turns, { type: "stop", id: "t", text: "🎬", at: 1000 })
  expect(stopped.work?.collapsed).toBe(true)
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

it("freezes empty work at Stop and preserves the first-token duration if already collapsed", () => {
  const work = { items: [], collapsed: false, started_at_ms: 1000, elapsed_ms: 0 }
  const stop = { type: "stop", id: "t", at: 3500, text: "" } as const
  const [stopped] = threadReducer([{ ...opening, work }], stop)
  expect(stopped).toMatchObject({ status: "stopped", work: { items: [], elapsed_ms: 2500 } })
  const [streaming] = threadReducer([{ ...opening, work }], {
    type: "frame", frame: { turn_id: "t", seq: 2, status: "streaming_final",
      work_meta: { collapsed: true, elapsed_ms: 1250, started_at_ms: 1000 } },
  })
  expect(threadReducer([streaming], stop)[0].work?.elapsed_ms).toBe(1250)
})

it("prunes folded ghost work items idempotently via work_item_ids without polluting work state", () => {
  const ghost = {
    kind: "action_run" as const,
    id: "run:ghost",
    calls: [],
    summary: "Find music",
    status: "running" as const,
    elapsed_ms: 0,
    started_at_ms: 1000,
  }
  const real = {
    kind: "action_run" as const,
    id: "run:real",
    calls: [],
    summary: "Find voices",
    status: "thinking" as const,
    elapsed_ms: 500,
    started_at_ms: 1500,
  }
  let turns = threadReducer([{ ...opening, work: { collapsed: false, elapsed_ms: 0, items: [ghost] } }], {
    type: "frame",
    frame: { turn_id: "t", seq: 2, item: real, work_meta: { elapsed_ms: 500 }, work_item_ids: ["run:real"] },
  })
  expect(turns[0].work?.items.map((i) => i.id)).toEqual(["run:real"])
  expect("work_item_ids" in (turns[0].work ?? {})).toBe(false)

  // Pruning all items down to [] empties work.items cleanly and idempotently.
  const emptyFrame: Frame = { turn_id: "t", seq: 3, work_meta: { elapsed_ms: 600 }, work_item_ids: [] }
  turns = threadReducer(turns, { type: "frame", frame: emptyFrame })
  turns = threadReducer(turns, { type: "frame", frame: emptyFrame })
  expect(turns[0].work?.items).toEqual([])
})

it("keeps the committed text through late same-revision packets and a missing prefix", () => {
  const meta = { message_id: "m", role: "final" as const, streaming: true }
  const active: Turn = { ...opening, status: "streaming_final", seq: 4, final_reply: { ...meta, text: "🎬开始" } }
  const turns = [active]
  const apply = (frame: Partial<Frame>) => threadReducer(turns, {
    type: "frame", frame: { seq: 4, turn_id: "t", ...frame },
  })
  expect(apply({ reply_delta: { meta, offset: 0, text: "🎬" } })).toBe(turns)
  expect(apply({ turn: { ...active, final_reply: { ...meta, text: "🎬开" } } })).toBe(turns)
  expect(apply({ reply_delta: { meta, offset: 4, text: "缺了一字" } })).toBe(turns)
  expect(apply({ reply_delta: { meta, offset: 3, text: "吧" } })[0].final_reply?.text).toBe("🎬开始吧")
  const done: Turn = { ...active, status: "completed" }
  expect(threadReducer([done], { type: "frame", frame: { turn: active, seq: 4, turn_id: "t" } })[0]).toBe(done)
})

it("appends an optimistic turn immediately, replaces it seamlessly on server turn.started, and drops it on pre-ack failure", () => {
  const optimistic: Turn = {
    turn_id: "optimistic:req-1",
    run_id: "optimistic:req-1",
    seq: -1,
    status: "working",
    user: { text: "可以", at: 2000 },
    work: { collapsed: false, started_at_ms: 2000, elapsed_ms: 0, items: [] },
  }
  const withOpt = threadReducer([opening], { type: "optimistic", turn: optimistic })
  expect(withOpt.map((t) => t.turn_id)).toEqual(["t", "optimistic:req-1"])
  expect(withOpt[1].user.text).toBe("可以")

  // Real server frame replaces the optimistic placeholder in-place without duplicating the bubble.
  const serverTurn: Turn = {
    turn_id: "server-turn-2",
    run_id: "server-turn-2",
    seq: 10,
    status: "working",
    user: { text: "可以", at: 2050 },
    work: { collapsed: false, started_at_ms: 2050, elapsed_ms: 0, items: [] },
  }
  const replaced = threadReducer(withOpt, {
    type: "frame",
    frame: { turn_id: "server-turn-2", seq: 10, turn: serverTurn },
  })
  expect(replaced.map((t) => t.turn_id)).toEqual(["t", "server-turn-2"])

  // Pre-ack failure removes the optimistic turn cleanly.
  const dropped = threadReducer(withOpt, { type: "drop_optimistic", id: "optimistic:req-1" })
  expect(dropped.map((t) => t.turn_id)).toEqual(["t"])
})
