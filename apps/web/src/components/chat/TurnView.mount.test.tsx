// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { Turn } from "./store/threadReducer"
import { TurnView } from "./TurnView"

vi.mock("./rows/MessageActionBar", () => ({ MessageActionBar: () => <div data-testid="actions" /> }))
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
it("mounts the actions after painting the last character of a completed final", () => {
  vi.useFakeTimers()
  const view = (t: Turn) => <TurnView turn={t} hydrated={false} onOpen={() => {}} onSelect={() => {}} />
  const dom = render(view(turn))
  expect(dom.queryByTestId("actions")).toBeNull()
  act(() => vi.advanceTimersByTime(2000))
  expect(dom.getByTestId("actions")).toBeTruthy()
  dom.rerender(view({ ...turn, final_reply: { role: "framing", text: "Choose a style." } }))
  act(() => vi.advanceTimersByTime(2000))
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

it("notifies onReplyDrained only after framing prose finishes typewriting", () => {
  vi.useFakeTimers()
  const onReplyDrained = vi.fn()
  render(
    <TurnView
      turn={{
        ...turn,
        status: "awaiting_user_reply",
        work: { collapsed: true, items: [], elapsed_ms: 4200 },
        final_reply: { role: "framing", text: "在开工前有三件事想先跟你对一下。" },
      }}
      hydrated={false}
      onOpen={() => {}}
      onSelect={() => {}}
      onReplyDrained={onReplyDrained}
    />,
  )
  expect(onReplyDrained).not.toHaveBeenCalled()
  act(() => vi.advanceTimersByTime(2000))
  expect(onReplyDrained).toHaveBeenCalledWith("t")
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

it("typewrites a buffered answer reply even when the turn has zero tool calls", () => {
  vi.useFakeTimers()
  const bulk =
    "45 秒宣传片的完整编导脚本与分镜方案已经写好，请直接点开审阅：稿子里已经包含六幕结构、视觉锚点、三组核心数字与配乐安排。"
  const dom = render(
    <TurnView
      turn={{
        ...turn,
        status: "streaming_final",
        work: { collapsed: true, items: [], elapsed_ms: 4200 },
        final_reply: { role: "final", text: bulk, streaming: true },
      }}
      hydrated={false}
      onOpen={() => {}}
      onSelect={() => {}}
    />,
  )
  const replyEl = dom.container.querySelector("[data-visible-chars]")!
  expect(Number(replyEl.getAttribute("data-visible-chars"))).toBe(0)
  act(() => vi.advanceTimersByTime(48))
  const mid = Number(replyEl.getAttribute("data-visible-chars"))
  expect(mid).toBeGreaterThan(0)
  expect(mid).toBeLessThan(Array.from(bulk).length)
  act(() => vi.advanceTimersByTime(3000))
  expect(Number(replyEl.getAttribute("data-visible-chars"))).toBe(Array.from(bulk).length)
})
