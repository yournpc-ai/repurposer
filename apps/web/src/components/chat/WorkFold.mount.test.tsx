// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { WorkFold } from "./WorkFold"
import type { Turn, WorkItem } from "./store/threadReducer"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { elapsed: string }) =>
      key === "chat.activityFold.worked" ? "Worked for " + values?.elapsed : key === "chat.thinking" ? "Thinking" : key,
  }),
}))
afterEach(() => { cleanup(); vi.useRealTimers() })
it("renders restored and newly arrived notes directly without typewriter stalls", () => {
  const restored: NonNullable<Turn["work"]> = {
    collapsed: false, elapsed_ms: 1000,
    items: [{ kind: "note", id: "saved", text: "The original opening lasts 12 seconds." }],
  }
  const dom = render(<WorkFold status="working" work={restored} hydrated={false} restored={restored} />)
  expect(dom.container.textContent).toContain("The original opening lasts 12 seconds.")
  const text = "The new opening lasts 8 seconds."
  dom.rerender(<WorkFold status="working" hydrated={false} restored={restored}
    work={{...restored, items: [...restored.items, {kind: "note", id: "new", text}]}} />)
  expect(dom.container.textContent).toContain(text)
})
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
  expect(run.querySelector(".ui-thinkc__time")?.textContent).toBe("2s")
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
  dom.rerender(<WorkFold status="stopped" work={{ ...work, collapsed: true, elapsed_ms: 3250 }} />)
  act(() => vi.advanceTimersByTime(5000))
  expect(dom.getByText("Worked for 3s")).toBeTruthy()
  expect(dom.queryByText("Thinking")).toBeNull()
  dom.rerender(<WorkFold status="failed" work={{ ...work, elapsed_ms: 3250 }} />)
  expect(dom.queryByText("Thinking")).toBeNull()
  expect(dom.getByText("Worked for 3s")).toBeTruthy()
  dom.rerender(<WorkFold status="completed" work={{ ...work, collapsed: true, elapsed_ms: 3250 }} />)
  expect(dom.container.innerHTML).toBe("")
})

it("shows live Thinking with an independent ticking timer below a trailing note while the turn is still working", () => {
  vi.useFakeTimers()
  vi.setSystemTime(20_000)
  const work: NonNullable<Turn["work"]> = {
    items: [{ kind: "note", id: "n1", text: "重来一次，只抓整屏和滚动录像。" }],
    collapsed: false,
    started_at_ms: 10_000,
    elapsed_ms: 1000,
  }
  const dom = render(<WorkFold status="working" work={work} />)
  expect(dom.getByText("重来一次，只抓整屏和滚动录像。")).toBeTruthy()
  expect(dom.getByText("Thinking").className).toContain("shimmer")
  expect(dom.getByText("0s")).toBeTruthy()
  act(() => vi.advanceTimersByTime(4000))
  expect(dom.getByText("4s")).toBeTruthy()
  dom.rerender(<WorkFold status="awaiting_user_reply" work={{ ...work, collapsed: true }} />)
  expect(dom.queryByText("Thinking")).toBeNull()
})

it("renders live interim notes cleanly and preserves them inside Worked after completion", () => {
  const full = "方向定了：机构白皮书式、30 秒、16:9、英文旁白。"
  const work: NonNullable<Turn["work"]> = {
    items: [{ kind: "note", id: "live-1", text: full }],
    collapsed: false,
    started_at_ms: Date.now(),
    elapsed_ms: 200,
  }
  const dom = render(<WorkFold status="working" work={work} hydrated={false} />)
  const noteEl = dom.container.querySelector('[data-stage-note="true"]')!
  expect(noteEl.textContent).toBe(full)
  dom.rerender(<WorkFold status="completed" work={{ ...work, collapsed: true }} hydrated={false} />)
  fireEvent.click(dom.getByRole("button", { name: "Worked for 0.2s" }))
  expect(dom.container.querySelector('[data-stage-note="true"]')?.textContent).toBe(full)
})

it("closes Worked on Stop even if expanded during the final reply, then lets the user reopen it", () => {
  const work: NonNullable<Turn["work"]> = {
    collapsed: true, elapsed_ms: 3200, items: [{ kind: "note", id: "1", text: "Opening assembled" }],
  }
  const dom = render(<WorkFold status="streaming_final" work={work} />)
  const worked = () => dom.getByRole("button", { name: "Worked for 3s" })
  fireEvent.click(worked())
  expect(worked().getAttribute("aria-expanded")).toBe("true")
  dom.rerender(<WorkFold status="stopped" work={work} />)
  expect(worked().getAttribute("aria-expanded")).toBe("false")
  fireEvent.click(worked())
  expect(worked().getAttribute("aria-expanded")).toBe("true")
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
  const dom = render(<WorkFold status="awaiting_user_reply" work={work} />)
  expect(dom.container.textContent).toContain("我先录旁白")
  expect(dom.container.textContent).not.toContain("接着把录好的")
  expect(dom.container.textContent).not.toContain("check the timing")
  expect(dom.container.textContent).toContain("旁白报价有冲突")
  expect(dom.container.textContent).toContain("The title is clipped")
  expect(dom.container.textContent).toContain("最后一秒")
  expect(dom.container.textContent).toContain("我会改用静帧")
  expect(dom.container.textContent).toContain("我会让时间先亮起")
  expect(dom.container.textContent).toContain("我先核对两种方向")
  expect(dom.queryByText("喜欢哪个方向？")).toBeNull()
  expect(dom.getByText("chat.activity.askUser")).toBeTruthy()
  expect(dom.queryByText("Thinking")).toBeNull()
  work.items[work.items.length - 1] = {
    kind: "inline_ask", id: "q", question: "喜欢哪个方向？", status: "answered", answer_summary: "安静一点",
  }
  dom.rerender(<WorkFold status="working" work={work} />)
  expect(dom.queryByText("chat.activity.askUser")).toBeNull()
  expect(dom.getByRole("button", { name: "Thinking" }).getAttribute("aria-expanded")).toBe("false")
  expect(dom.getByText("安静一点").closest("[aria-hidden]")?.getAttribute("aria-hidden")).toBe("true")
  work.items.push({kind: "note", id: "n7", text: "我把开场留空两秒。"})
  dom.rerender(<WorkFold status="working" work={work} />)
  const answered = dom.getByRole("button", { name: "chat.activity.askUserDone" })
  expect(answered.getAttribute("aria-expanded")).toBe("false")
  fireEvent.click(answered)
  expect(dom.getByText("安静一点").closest("[aria-hidden]")?.getAttribute("aria-hidden")).toBe("false")
  dom.rerender(<WorkFold status="completed" work={{ ...work, collapsed: true }} />)
  fireEvent.click(dom.getByText(/Worked for/))
  expect(dom.container.textContent).toContain("接着把录好的")
  expect(dom.container.textContent).toContain("check the timing")
})

it("uses the action row clock when a tool opens and does not call a failed tool active", () => {
  vi.useFakeTimers()
  vi.setSystemTime(60_000)
  const work: NonNullable<Turn["work"]> = {
    started_at_ms: 12_000, elapsed_ms: 48_000, collapsed: false,
    items: [{
      kind: "action_run", id: "r", status: "thinking", summary: "Prepare",
      started_at_ms: 59_100, elapsed_ms: 900,
      calls: [
        { id: "bad", label: "Setup", key: "Configuring…", status: "failed" },
        { id: "preview", label: "Preview", status: "completed", receipt: { kind: "preview", version: 5, video: false, times: [3.5, 9] } },
        { id: "ok", label: "Checked", status: "completed", receipt: { kind: "source_frames", name: "Studio.mp4", times: [0, 2.5] } },
      ],
    }],
  }
  const dom = render(<WorkFold status="working" work={work} />)
  expect(dom.getByText("0s")).toBeTruthy()
  expect(dom.queryByText("48s")).toBeNull()
  expect(dom.queryByText("Configuring…")).toBeNull()
  expect(dom.getByText("Setup · chat.callState.failed")).toBeTruthy()
  expect(dom.getByText("Studio.mp4 · 0, 2.5 s")).toBeTruthy()
  expect(dom.getByText("v5 · Frames · Samples at 3.5, 9 s")).toBeTruthy()
})

it("times successive rows independently across updates and reload, keeping the total for Worked", () => {
  vi.useFakeTimers()
  vi.setSystemTime(480_000)
  const work: NonNullable<Turn["work"]> = {
    started_at_ms: 0, elapsed_ms: 480_000, collapsed: false,
    items: [
      { kind: "action_run", id: "site", status: "done", summary: "Browse website",
        calls: [], started_at_ms: 0, elapsed_ms: 435_000 },
      { kind: "note", id: "note", text: "The site is ready." },
    ],
  }
  const dom = render(<WorkFold status="working" work={work} />)
  expect(dom.getByText("7m 15s")).toBeTruthy()
  expect(dom.queryByText("8m 0s")).toBeNull()
  const run = {
    kind: "action_run" as const, id: "frames", status: "running" as const,
    summary: "Inspect frames", calls: [], started_at_ms: Date.now(), elapsed_ms: 0,
  }
  dom.rerender(<WorkFold status="working" work={{ ...work, items: [...work.items, run] }} />)
  expect(dom.getByText("0s")).toBeTruthy()
  act(() => vi.advanceTimersByTime(61_000))
  const updated = { ...work, elapsed_ms: 541_000, items: [...work.items, { ...run, active_label: "Inspect product" }] }
  dom.rerender(<WorkFold status="working" work={updated} />)
  expect(dom.getByText("1m 1s")).toBeTruthy()
  dom.unmount()
  const reload = render(<WorkFold status="working" work={updated} hydrated />)
  expect(reload.getByText("7m 15s")).toBeTruthy()
  expect(reload.getByText("1m 1s")).toBeTruthy()
  reload.rerender(<WorkFold status="completed" work={{ ...updated, collapsed: true,
    items: [...work.items, { ...run, status: "done", elapsed_ms: 61_000 }] }} />)
  expect(reload.getByText("Worked for 9m 1s")).toBeTruthy()
})

it("keeps Steps anchored above the trailing live action row alongside a StageNote", () => {
  const noteText = "The frame holds up — checking what voices are available before I lock the script."
  const work: NonNullable<Turn["work"]> = {
    started_at_ms: Date.now(),
    elapsed_ms: 500,
    collapsed: false,
    steps: [{ title: "Record voiceover", status: "in_progress" }],
    items: [
      { kind: "note", id: "live-note", text: noteText },
      {
        kind: "action_run",
        id: "next-run",
        status: "thinking",
        summary: "Find voices",
        calls: [],
        started_at_ms: Date.now(),
        elapsed_ms: 0,
      },
    ],
  }
  const dom = render(<WorkFold status="working" work={work} hydrated={false} />)
  expect(dom.container.textContent).toContain(noteText)
  expect(dom.getByTestId("steps-plan-card")).toBeTruthy()
  expect(dom.container.querySelector('[data-slot="action-run"]')).toBeTruthy()
  expect(dom.getByText("Thinking")).toBeTruthy()
})

it("keeps Thinking pill pure without concatenating prior completed milestones", () => {
  const baseWork = (runOverrides: Partial<Extract<WorkItem, { kind: "action_run" }>>): NonNullable<Turn["work"]> => ({
    started_at_ms: Date.now() - 5000,
    elapsed_ms: 5000,
    collapsed: false,
    items: [
      {
        kind: "action_run",
        id: "run-thinking",
        status: "thinking",
        summary: "Style frames",
        calls: [],
        started_at_ms: Date.now() - 5000,
        elapsed_ms: 5000,
        ...runOverrides,
      },
    ],
  })

  const dom = render(<WorkFold status="working" work={baseWork({ active_label: "Refining 5 style frames" })} />)
  expect(dom.getByText("Refining 5 style frames")).toBeTruthy()

  dom.rerender(
    <WorkFold
      status="working"
      work={baseWork({
        calls: [
          { id: "c1", label: "Saved transparent cutout", status: "completed" },
          { id: "c2", label: "Style frame ready", status: "completed" },
        ],
      })}
    />,
  )
  expect(dom.getByText("Thinking")).toBeTruthy()
  expect(dom.queryByText(/Thinking ·/)).toBeNull()
})
