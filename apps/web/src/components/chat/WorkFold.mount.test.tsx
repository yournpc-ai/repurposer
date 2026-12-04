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


it("ticks during pure thinking, freezes on Stop and renders Worked without a disclosure", () => {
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
  dom.rerender(<WorkFold status="streaming_final" work={{ ...work, collapsed: true, elapsed_ms: 3250 }} />)
  expect(dom.getByText("Worked for 3s")).toBeTruthy()
  expect(dom.container.querySelector("button, [aria-expanded], svg, .ui-tclc__body")).toBeNull()
})
