// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { WorkFold } from "./WorkFold"
import type { Turn } from "./store/threadReducer"

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
afterEach(cleanup)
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
  const dom = render(<WorkFold work={work} />)
  const plan = dom.getByTestId("steps-plan-card")
  expect(plan.previousElementSibling?.textContent).toContain("Inspecting sound")
  expect(plan.nextElementSibling?.getAttribute("data-slot")).toBe("action-run")
  dom.rerender(<WorkFold work={{ ...work, collapsed: true }} />)
  const button = dom.getByRole("button", { name: "chat.activityFold.worked" })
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
  const dom = render(<WorkFold work={work} />)
  const plan = dom.getByTestId("steps-plan-card")
  expect(plan.previousElementSibling?.textContent).toContain("Checking timing")
  expect(plan.nextElementSibling?.getAttribute("data-slot")).toBe("action-run")
})
