// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { Turn } from "./store/threadReducer"
import { TurnView } from "./TurnView"

vi.mock("./rows/MessageActionBar", () => ({ MessageActionBar: () => <div data-testid="actions" /> }))
vi.mock("./AnchorCards", () => ({
  AnchorCards: ({ outputs }: { outputs: Array<{ id: string }> }) =>
    outputs.length > 0 ? <div data-testid="anchor-cards">{outputs.map((o) => o.id).join(",")}</div> : null,
}))
vi.mock("./rows/UserMessage", () => ({ UserBubble: () => <div /> }))
vi.mock("./rows/AssistantText", () => ({ AssistantText: ({ text }: { text: string }) => <p>{text}</p> }))
const turn: Turn = {
  turn_id: "t",
  run_id: "r",
  seq: 1,
  status: "completed",
  user: { at: 0 },
  final_reply: { role: "final", text: "The opening cut is ready." },
}
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})
it("mounts actions once a final reply settles and keeps them hidden while streaming", () => {
  const view = (t: Turn) => <TurnView turn={t} hydrated={false} onOpen={() => {}} onSelect={() => {}} />
  const dom = render(view({ ...turn, status: "streaming_final", final_reply: { role: "final", text: "The opening", streaming: true } }))
  expect(dom.queryByTestId("actions")).toBeNull()
  dom.rerender(view(turn))
  expect(dom.getByTestId("actions")).toBeTruthy()
  dom.rerender(view({ ...turn, final_reply: { role: "framing", text: "Choose a style." } }))
  expect(dom.queryByTestId("actions")).toBeNull()
  const framing = { role: "framing" as const, message_id: "q", text: "Choose a style." }
  dom.rerender(view({ ...turn, status: "awaiting_user_reply", final_reply: framing }))
  expect(dom.getByTestId("actions")).toBeTruthy()
  dom.rerender(view({ ...turn, final_reply: framing }))
  expect(dom.getByTestId("actions")).toBeTruthy()
})

it("paints a workbench label while its URL is still arriving", () => {
  const renderText = (text: string) =>
    <TurnView turn={{ ...turn, status: "streaming_final", work: { collapsed: true, items: [], elapsed_ms: 2100 },
      final_reply: { role: "final", text, streaming: true } }}
      hydrated={false} onOpen={() => {}} onSelect={() => {}} />
  const url = "#workbench:output/12"
  const dom = render(renderText(`[视频详情](${url}`))
  expect(dom.getByText("[视频详情]")).toBeTruthy()
  dom.rerender(renderText(`[视频详情](${url})`))
  expect(dom.getByText(`[视频详情](${url})`)).toBeTruthy()
})

it("never renders non-transcript stock candidates as NaN:NaN ranges", () => {
  const dom = render(
    <TurnView
      turn={{
        ...turn,
        delivery: {
          blocks: [],
          outputs: [],
          candidates: [
            {
              candidateSetId: "stock-1",
              kind: "stock_set" as NonNullable<Turn["delivery"]>["candidates"][number]["kind"],
              topic: "Oxford",
              members: [
                { title: "Photo 1" } as unknown as NonNullable<Turn["delivery"]>["candidates"][number]["members"][number],
              ],
              assetId: null,
              selected: [],
            },
          ],
        },
      }}
      hydrated
      onOpen={() => {}}
      onSelect={() => {}}
    />,
  )
  expect(dom.container.textContent).not.toContain("NaN")
})

it("tracks exact visible Unicode code points on streaming replies for Stop truncation", () => {
  const bulk =
    "45 秒宣传片的完整编导脚本与分镜方案已经写好，请直接点开审阅：稿子里已经包含六幕结构、视觉锚点、三组核心数字与配乐安排。"
  const dom = render(
    <TurnView
      turn={{
        ...turn,
        status: "streaming_final",
        work: { collapsed: true, items: [], elapsed_ms: 4200 },
        final_reply: { role: "final", message_id: "m1", text: bulk, streaming: true },
      }}
      hydrated={false}
      onOpen={() => {}}
      onSelect={() => {}}
    />,
  )
  const replyEl = dom.container.querySelector("[data-visible-chars]")!
  expect(Number(replyEl.getAttribute("data-visible-chars"))).toBe(Array.from(bulk).length)
})

it("does not flash fallback AnchorCards above final reply while export turn is working or streaming", () => {
  const out = { id: "out-1" } as unknown as NonNullable<Turn["delivery"]>["outputs"][number]
  const workingTurn: Turn = {
    ...turn,
    status: "working",
    final_reply: undefined,
    delivery: { blocks: [], outputs: [out], candidates: [] },
  }
  const dom = render(<TurnView turn={workingTurn} hydrated={false} onOpen={() => {}} onSelect={() => {}} />)
  expect(dom.queryByTestId("anchor-cards")).toBeNull()

  dom.rerender(
    <TurnView
      turn={{
        ...workingTurn,
        status: "streaming_final",
        final_reply: { role: "final", message_id: "m1", text: "成片做好了，", streaming: true },
      }}
      hydrated={false}
      onOpen={() => {}}
      onSelect={() => {}}
    />,
  )
  expect(dom.queryByTestId("anchor-cards")).toBeNull()

  // Once settled, inline-embedded output stays deduplicated; unembedded output falls back cleanly.
  dom.rerender(
    <TurnView
      turn={{
        ...workingTurn,
        status: "completed",
        final_reply: { role: "final", message_id: "m1", text: "成片做好了\n\n![成片](#workbench:output/out-1)" },
      }}
      hydrated={false}
      onOpen={() => {}}
      onSelect={() => {}}
    />,
  )
  expect(dom.queryByTestId("anchor-cards")).toBeNull()

  dom.rerender(
    <TurnView
      turn={{
        ...workingTurn,
        status: "completed",
        final_reply: { role: "final", message_id: "m1", text: "成片做好了（未内联嵌入）" },
      }}
      hydrated={false}
      onOpen={() => {}}
      onSelect={() => {}}
    />,
  )
  expect(dom.getByTestId("anchor-cards").textContent).toBe("out-1")
})
