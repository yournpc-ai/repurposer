// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { WorkFold } from "./WorkFold"
import type { Turn } from "./store/threadReducer"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { elapsed: string }) =>
      key === "chat.activityFold.worked" ? "Worked for " + values?.elapsed : key === "chat.thinking" ? "Thinking" : key,
  }),
}))
afterEach(() => { cleanup(); vi.useRealTimers() })
it("keeps Steps above the active row and moves them to the top of the completed journal", () => {
  const work: NonNullable<Turn["work"]> = {
    items: [
      { kind: "note", id: "1", text: "Inspecting sound" },
      {
        kind: "action_run",
        id: "2",
        status: "thinking",
        summary: "Inspect audio",
        calls: [],
        started_at_ms: Date.now(),
        elapsed_ms: 0,
      },
    ],
    steps: [{ title: "Mix", status: "in_progress" }],
    elapsed_ms: 1000,
    collapsed: false,
  }
  const dom = render(<WorkFold status="working" work={work} />)
  const plan = dom.getByTestId("steps-plan-card")
  expect(plan.previousElementSibling?.textContent).toContain("Inspecting sound")
  expect(plan.nextElementSibling?.getAttribute("data-slot")).toBe("action-run")
  dom.rerender(<WorkFold status="completed" work={{ ...work, collapsed: true }} />)
  const button = dom.getByRole("button", { name: "Worked for 1s" })
  expect(button.getAttribute("aria-expanded")).toBe("false")
  fireEvent.click(button)
  expect(button.getAttribute("aria-expanded")).toBe("true")
  expect(plan.previousElementSibling).toBeNull()
})

it("keeps Steps anchored above a stopped or failed trailing action run", () => {
  const work: NonNullable<Turn["work"]> = {
    items: [
      { kind: "note", id: "1", text: "Checking timing" },
      {
        kind: "action_run",
        id: "2",
        status: "stopped",
        summary: "Edit text",
        calls: [],
        started_at_ms: Date.now(),
        elapsed_ms: 1500,
      },
    ],
    steps: [{ title: "Cut", status: "stopped" }],
    elapsed_ms: 1500,
    collapsed: false,
  }
  const dom = render(<WorkFold status="working" work={work} />)
  const plan = dom.getByTestId("steps-plan-card")
  expect(plan.previousElementSibling?.textContent).toContain("Checking timing")
  const run = plan.nextElementSibling!
  expect(run.getAttribute("data-slot")).toBe("action-run")
  expect(run.textContent).toContain("Edit text")
  expect(run.querySelector(".ui-thinkc__time")?.textContent).toBe("1s")
  expect(run.textContent).not.toContain("·")
})


it("ticks during pure thinking, freezes on Stop and omits empty Worked on pure text reply", () => {
  vi.useFakeTimers()
  vi.setSystemTime(10_250)
  const work = { items: [], collapsed: false, started_at_ms: 10_000, elapsed_ms: 0 }
  const dom = render(<WorkFold status="working" work={work} />)
  expect(dom.getByText("Thinking").className).toContain("shimmer")
  expect(dom.getByText("0s").className).not.toContain("shimmer")
  act(() => vi.advanceTimersByTime(3000))
  expect(dom.getByText("3s")).toBeTruthy()
  expect(dom.container.textContent).not.toContain("·")
  dom.rerender(<WorkFold status="stopped" work={{ ...work, elapsed_ms: 3250 }} />)
  act(() => vi.advanceTimersByTime(5000))
  expect(dom.getByText("3s")).toBeTruthy()
  dom.rerender(<WorkFold status="completed" work={{ ...work, collapsed: true, elapsed_ms: 3250 }} />)
  expect(dom.container.innerHTML).toBe("")
})

it("shows live Thinking below a trailing note while the turn is still working", () => {
  const work: NonNullable<Turn["work"]> = {
    items: [{ kind: "note", id: "n1", text: "重来一次，只抓整屏和滚动录像。" }],
    collapsed: false,
    started_at_ms: Date.now(),
    elapsed_ms: 1000,
  }
  const dom = render(<WorkFold status="working" work={work} />)
  expect(dom.getByText("重来一次，只抓整屏和滚动录像。")).toBeTruthy()
  expect(dom.getByText("Thinking").className).toContain("shimmer")
  dom.rerender(<WorkFold status="awaiting_user_reply" work={{ ...work, collapsed: true }} />)
  expect(dom.queryByText("Thinking")).toBeNull()
})

it("typewrites live interim notes when not hydrated and freezes on Stop", () => {
  vi.useFakeTimers()
  const full = "方向定了：机构白皮书式、30 秒、16:9、英文旁白。"
  const work: NonNullable<Turn["work"]> = {
    items: [{ kind: "note", id: "live-1", text: full }],
    collapsed: false,
    started_at_ms: Date.now(),
    elapsed_ms: 200,
  }
  const dom = render(<WorkFold status="working" work={work} hydrated={false} />)
  const noteEl = dom.container.querySelector('[data-stage-note="true"]')!
  expect(noteEl.textContent).toBe("")
  act(() => vi.advanceTimersByTime(48))
  const partial = noteEl.textContent || ""
  expect(partial.length).toBeGreaterThan(0)
  expect(partial.length).toBeLessThan(full.length)
  dom.rerender(<WorkFold status="stopped" work={work} hydrated={false} />)
  act(() => vi.advanceTimersByTime(1000))
  expect(noteEl.textContent).toBe(partial)
  dom.rerender(<WorkFold status="completed" work={{ ...work, collapsed: true }} hydrated={false} />)
  fireEvent.click(dom.getByRole("button", { name: "Worked for 1s" }))
  expect(dom.container.querySelector('[data-stage-note="true"]')?.textContent).toBe(full)
})

it("never renders two live shimmering rows even if a non-tail action_run carries stale running status", () => {
  const work: NonNullable<Turn["work"]> = {
    items: [
      {
        kind: "action_run",
        id: "run:stale",
        status: "running",
        active_label: "Reading the site",
        summary: "Browse website",
        calls: [],
        started_at_ms: Date.now() - 8000,
        elapsed_ms: 8000,
      },
      {
        kind: "action_run",
        id: "run:tail",
        status: "thinking",
        summary: "Find voices",
        calls: [],
        started_at_ms: Date.now() - 2000,
        elapsed_ms: 2000,
      },
    ],
    collapsed: false,
    started_at_ms: Date.now() - 8000,
    elapsed_ms: 8000,
  }
  const dom = render(<WorkFold status="working" work={work} />)
  expect(dom.container.querySelectorAll(".ui-thinkc__shimmer")).toHaveLength(1)
  expect(dom.getByText("Thinking").className).toContain("shimmer")
  expect(dom.getByText("Browse website").className).not.toContain("shimmer")
})

it("keeps the opening, directing decisions and questions live and preserves every note in Worked", () => {
  const work: NonNullable<Turn["work"]> = {
    elapsed_ms: 2000, collapsed: false,
    items: [
      { kind: "note", id: "n1", text: "我先录旁白。" },
      { kind: "note", id: "n2", text: "我接着把录好的旁白和动效对齐。" },
      { kind: "note", id: "n3", text: "旁白实测约 9 秒，最后一秒留给观众核对日程。" },
      { kind: "note", id: "n4", text: "I'll check the timing." },
      { kind: "note", id: "evidence", text: "我先核对后发现旁白报价有冲突。" },
      { kind: "note", id: "result", text: "I'll check the ending. The title is clipped." },
      { kind: "note", id: "n5", text: "我会改用静帧，因为观众还要读完这句话。" },
      { kind: "note", id: "direction", text: "我会让时间先亮起，再落到日历里。" },
      { kind: "note", id: "n6", text: "我先核对两种方向。" },
      { kind: "inline_ask", id: "q", question: "喜欢哪个方向？", status: "awaiting_user" },
    ],
  }
  const dom = render(<WorkFold status="working" work={work} />)
  expect(dom.container.textContent).toContain("我先录旁白")
  expect(dom.container.textContent).not.toContain("接着把录好的")
  expect(dom.container.textContent).not.toContain("check the timing")
  expect(dom.container.textContent).toContain("旁白报价有冲突")
  expect(dom.container.textContent).toContain("The title is clipped")
  expect(dom.container.textContent).toContain("最后一秒")
  expect(dom.container.textContent).toContain("我会改用静帧")
  expect(dom.container.textContent).toContain("我会让时间先亮起")
  expect(dom.container.textContent).toContain("我先核对两种方向")
  expect(dom.container.textContent).toContain("喜欢哪个方向")
  dom.rerender(<WorkFold status="completed" work={{ ...work, collapsed: true }} />)
  fireEvent.click(dom.getByText(/Worked for/))
  expect(dom.container.textContent).toContain("接着把录好的")
  expect(dom.container.textContent).toContain("check the timing")
})
