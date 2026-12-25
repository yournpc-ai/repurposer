// @vitest-environment jsdom
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { handoffConversationBusy, notifyConversationsChanged, setConversationBusy, setConversationPendingQuestion, transferConversationBusy } from "@/lib/workbench"
import en from "@/lib/i18n/locales/en"
import { ThinkingState } from "./thinking-state-clean"
import { ProjectConversationsTree, useSidebarProjects } from "@/components/project/ProjectConversationsTree"

const { listConversationsMock, apiFetchMock, navigate } = vi.hoisted(() => ({
  listConversationsMock: vi.fn(),
  apiFetchMock: vi.fn(async () => ({ ok: true, json: async (): Promise<unknown[]> => [] })),
  navigate: vi.fn(),
}))

vi.mock("@/lib/api", () => ({ apiFetch: apiFetchMock }))

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
}))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, args?: { count?: number }) =>
      key === "conversations.showMore" ? en.conversations.showMore.replace("{{count}}", String(args?.count)) : key,
  }),
}))

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

vi.mock("@/lib/workbench", async () => {
  const actual = await vi.importActual<typeof import("@/lib/workbench")>("@/lib/workbench")
  return {
    ...actual,
    listProjectConversations: listConversationsMock,
  }
})

afterEach(() => {
  cleanup()
  listConversationsMock.mockReset()
  apiFetchMock.mockReset()
  navigate.mockReset()
})

const FORBIDDEN_BLUE_GREEN_PATTERNS = [
  /#16a34a/i,
  /#4fb0fe/i,
  /#0190fe/i,
  /#0060e2/i,
  /#72a7ff/i,
  /#77d9a3/i,
  /#5fc88a/i,
  /#7dcf9f/i,
  /rgba\(\s*0,\s*96,\s*226/i,
  /rgba\(\s*79,\s*176,\s*254/i,
  /rgba\(\s*22,\s*163,\s*74/i,
  /\bbg-sky-\d+/,
  /\btext-emerald-\d+/,
]

function TestProjectTree({ activeConversationId, projectId = "proj-1", collapsed = false }: {
  activeConversationId?: string
  projectId?: string
  collapsed?: boolean
}) {
  const tree = useSidebarProjects(projectId, collapsed, true)
  return <ProjectConversationsTree tree={tree} projectId={projectId} activeConversationId={activeConversationId} collapsed={collapsed} />
}

describe("Studio monochrome UI contract", () => {
  it("keeps ThinkingState styles free of blue and green colors", () => {
    const { container } = render(
      <ThinkingState
        live={false}
        defaultOpen
        headerLabel="Worked for 15s"
        steps={[
          { id: "s1", kind: "step", label: "Audited timeline clips", status: "done" },
          { id: "s2", kind: "step", label: "Rendering preview", status: "running" },
        ]}
        stepsPlan={[
          { title: "Inspect raw footage", status: "done" },
          { title: "Build 5-act storyboard", status: "done" },
          { title: "Balance voice and SFX", status: "in_progress" },
          { title: "Export master cut", status: "pending" },
        ]}
        stepsProgressLabel="2/4 steps"
      />,
    )

    const styleEl = container.querySelector("style") ?? document.head.querySelector('style[data-href="ui-thinking-state-clean"]')
    const cssText = styleEl?.textContent ?? readFileSync(resolve(__dirname, "thinking-state-clean.tsx"), "utf8")
    for (const pattern of FORBIDDEN_BLUE_GREEN_PATTERNS) {
      expect(cssText).not.toMatch(pattern)
    }

    // Verify completed checkmark & active pulse elements render cleanly
    expect(container.querySelector(".ui-thinkc__plan-check")).toBeTruthy()
    expect(container.querySelector(".ui-thinkc__plan-pulse")).toBeTruthy()
    expect(container.querySelector(".ui-thinkc__steps-badge")).toBeTruthy()
  })

  it("renders ProjectConversationsTree active-job dot in monochrome without sky/blue utilities", async () => {
    listConversationsMock.mockResolvedValueOnce([
      {
        id: "conv-1",
        project_id: "proj-1",
        title: "Launch Cut",
        message_count: 8,
        has_active_job: true,
        compacted: false,
        compacted_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ])

    const { container } = render(
      <TestProjectTree activeConversationId="conv-1" />,
    )

    await waitFor(() => {
      expect(container.querySelector('[title="conversations.activeJob"]')).toBeTruthy()
    })

    const matrix = container.querySelector('[title="conversations.activeJob"]')
    const dots = matrix?.querySelectorAll("i") ?? []
    expect(dots).toHaveLength(4)
    for (const dot of dots) {
      expect(dot.className).toContain("bg-foreground/85")
      expect(dot.className).not.toMatch(/\bbg-(sky|blue|emerald|green|teal|cyan)-/)
    }
  })

  it("renders ProjectConversationsTree awaiting-input indicator when has_pending_question is true", async () => {
    listConversationsMock.mockResolvedValueOnce([
      {
        id: "conv-pending",
        project_id: "proj-1",
        title: "Promo Brief",
        message_count: 2,
        has_active_job: false,
        has_pending_question: true,
        compacted: false,
        compacted_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ])

    const { container } = render(
      <TestProjectTree activeConversationId="conv-other" />,
    )

    await waitFor(() => {
      expect(container.querySelector('[data-slot="awaiting-input-indicator"]')).toBeTruthy()
    })

    const indicator = container.querySelector('[data-slot="awaiting-input-indicator"]')
    expect(indicator?.getAttribute("aria-label")).toBe("conversations.awaitingInput")
    expect(indicator?.querySelector("svg")).toBeTruthy()

    const decisionCardSource = readFileSync(resolve(__dirname, "decision-card-clean.tsx"), "utf8")
    for (const pattern of FORBIDDEN_BLUE_GREEN_PATTERNS) {
      expect(decisionCardSource).not.toMatch(pattern)
    }
  })

  it("shows working chats once above idle folders, including unopened projects beyond the fold", async () => {
    const projects = Array.from({ length: 8 }, (_, i) => ({ id: `p${i+1}`, title: `Project ${i+1}` }))
    apiFetchMock.mockResolvedValue({ ok: true, json: async () => projects })
    listConversationsMock.mockImplementation(async (project_id: string) => {
      const chat = (title: string, session_state: string) => ({
        id: title, project_id, title, session_state, has_active_job: false,
        message_count: 1, created_at: new Date().toISOString(),
      })
      if (project_id === "p7") return [chat("Export", "working")]
      if (project_id === "p8") return [
        chat("Preview", "working"), chat("Waiting", "awaiting_input"),
        chat("Script", "awaiting_approval"), chat("Stopped", "failed"),
      ]
      if (project_id === "p6") return [chat("Draft p6", "idle"), chat("Alt p6", "idle")]
      return [chat("Draft " + project_id, "idle")]
    })
    const view = render(<TestProjectTree projectId="p8" activeConversationId="Script" />)
    const running = within(await view.findByRole("region", { name: "conversations.running" }))
    expect(await running.findByText("Export")).toBeTruthy()
    expect(running.getByText("Preview")).toBeTruthy()
    expect(running.getAllByTitle("conversations.activeJob")).toHaveLength(2)
    expect(view.getAllByText("Preview")).toHaveLength(1)
    expect(view.queryByText("Project 7")).toBeNull()
    expect(view.getByRole("heading", { name: "conversations.idle" })).toBeTruthy()
    expect(view.getByLabelText("conversations.awaitingInput")).toBeTruthy()
    expect(view.getByText("Script").closest("button")?.getAttribute("aria-current")).toBe("page")
    for (const title of ["Script", "Stopped"]) {
      const button = view.getByText(title).closest("button")!
      expect(button.textContent).toBe(title + "now")
      expect(button.querySelector("svg")).toBeNull()
    }

    fireEvent.click(running.getByText("Export"))
    expect(navigate).toHaveBeenCalledWith({ to: "/projects/$id", params: { id: "p7" }, search: { c: "Export" } })
    // Single-chat projects p1..p4 flatten directly; multi-chat project p8 keeps its folder row.
    const idleTitles = () =>
      view.getAllByText(/^(Draft p\d+|Project \d+)$/).map(node => node.textContent)
    expect(idleTitles()).toEqual(["Draft p1", "Draft p2", "Draft p3", "Draft p4", "Project 8"])
    const toggle = view.getByRole("button", { name: "Show 2 More" })
    expect(toggle.getAttribute("aria-expanded")).toBe("false")
    fireEvent.click(toggle)
    expect(idleTitles()).toEqual(["Draft p1", "Draft p2", "Draft p3", "Draft p4", "Draft p5", "Project 6", "Project 8"])
    fireEvent.click(view.getByText("Project 6"))
    expect(view.getByText("Draft p6")).toBeTruthy()
    fireEvent.click(view.getByRole("button", { name: "conversations.showLess" }))
    expect(view.queryByText("Draft p6")).toBeNull()
    expect(view.getByText("Script")).toBeTruthy()
    expect(view.queryByText("conversations.viewAllProjects")).toBeNull()
  })

  it("keeps the 48px rail capped at five folder shortcuts while keeping the active project visible", async () => {
    const projects = Array.from({ length: 7 }, (_, i) => ({ id: `p${i}`, title: `Folder ${i}` }))
    apiFetchMock.mockResolvedValue({ ok: true, json: async () => projects })
    const view = render(<TestProjectTree projectId="p6" activeConversationId="current" collapsed />)
    await waitFor(() => expect(view.getAllByRole("button", { name: /^Folder/ })).toHaveLength(5))
    expect(view.getAllByRole("button", { name: /^Folder/ }).map((b) => b.getAttribute("aria-label"))).toEqual([
      "Folder 0", "Folder 1", "Folder 2", "Folder 3", "Folder 6",
    ])
    expect(listConversationsMock).not.toHaveBeenCalled()
    expect(view.queryByRole("heading")).toBeNull()
    expect(view.queryByText(/Show .* More/)).toBeNull()
    fireEvent.click(view.getByLabelText("Folder 6"))
    expect(navigate).toHaveBeenCalledWith({ to: "/projects/$id", params: { id: "p6" } })
  })

  it("returns a background conversation to its folder when the server reports completion", async () => {
    const chat = { id: "background", project_id: "proj-1", title: "Final cut", message_count: 1,
      created_at: new Date().toISOString(), has_active_job: false }
    listConversationsMock.mockResolvedValueOnce([{ ...chat, session_state: "working" }])
      .mockResolvedValueOnce([{ ...chat, session_state: "idle" }])
    vi.useFakeTimers()
    try {
      const view = render(<TestProjectTree activeConversationId="other" />)
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(view.getByRole("heading", { name: "conversations.running" })).toBeTruthy()
      await act(() => vi.advanceTimersByTimeAsync(15_000))
      expect(view.queryByText("conversations.running")).toBeNull()
      expect(view.getByText("Final cut")).toBeTruthy()
      expect(view.queryByTitle("conversations.activeJob")).toBeNull()
      expect(view.queryByText(/Show .* More/)).toBeNull()
      await act(() => vi.advanceTimersByTimeAsync(60_000))
      expect(listConversationsMock).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps resting states calm with timestamps while honoring live input and busy indicators", async () => {
    const id = "conv-calm"
    listConversationsMock.mockResolvedValueOnce([{
      id, project_id: "proj-1", title: "Draft", message_count: 3, has_active_job: false,
      session_state: "awaiting_approval", created_at: new Date().toISOString(),
    }])
    const { container } = render(<TestProjectTree activeConversationId="other" />)
    await waitFor(() => expect(container.textContent).toContain("Draft"))
    expect(container.textContent).not.toContain("conversations.running")
    expect(container.querySelector('[data-slot="awaiting-approval-indicator"]')).toBeNull()
    expect(container.querySelector('[data-slot="failed-indicator"]')).toBeNull()

    act(() => setConversationPendingQuestion("proj-1", id, true))
    expect(container.querySelector('[data-slot="awaiting-input-indicator"]')).toBeTruthy()
    act(() => setConversationBusy("proj-1", id, true))
    expect(container.textContent).toContain("conversations.running")
    expect(container.querySelector('[title="conversations.activeJob"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="awaiting-input-indicator"]')).toBeNull()
    act(() => {
      setConversationBusy("proj-1", id, false, { markCompleted: false })
      setConversationPendingQuestion("proj-1", id, false)
    })
    expect(container.textContent).not.toContain("conversations.running")
    expect(container.textContent).toContain("Draft")
    expect(container.querySelector('[data-slot="awaiting-input-indicator"]')).toBeNull()
  })

  it("marks a later idle update unread only away from the conversation and clears it on click", async () => {
    const conv = {
      id: "seen", project_id: "proj-1", title: "Background cut", message_count: 2,
      has_active_job: false, session_state: "idle", created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:01:00Z",
    }
    listConversationsMock.mockResolvedValueOnce([conv])
      .mockResolvedValueOnce([{ ...conv, updated_at: "2026-01-01T00:02:00Z" }])
    const { container, rerender, findByText } = render(<TestProjectTree activeConversationId="seen" />)
    const title = await findByText(conv.title)
    const dot = () => container.querySelector('[data-slot="unread-indicator"]')
    expect(dot()).toBeNull()
    rerender(<TestProjectTree activeConversationId="other" />)
    expect(dot()).toBeNull()
    act(() => notifyConversationsChanged("proj-1"))
    await waitFor(() => expect(dot()).toBeTruthy())
    fireEvent.click(title)
    expect(dot()).toBeNull()
  })

  it("keeps a running chat under Running when handed off on navigation until server reports idle", async () => {
    const conv = {
      id: "conv-handoff", project_id: "proj-1", title: "Skillin build", message_count: 2,
      has_active_job: false, session_state: "idle", created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:01:00Z",
    }
    listConversationsMock
      .mockResolvedValueOnce([conv])
      .mockResolvedValueOnce([{ ...conv, session_state: "working", has_active_job: true }])
      .mockResolvedValueOnce([{ ...conv, session_state: "idle", has_active_job: false, updated_at: "2026-01-01T00:03:00Z" }])
    vi.useFakeTimers()
    try {
      const view = render(<TestProjectTree activeConversationId="conv-handoff" />)
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(view.queryByRole("heading", { name: "conversations.running" })).toBeNull()

      // Turn starts locally, then user switches to another chat while it is still running.
      act(() => setConversationBusy("proj-1", conv.id, true))
      view.rerender(<TestProjectTree activeConversationId="other" />)
      act(() => handoffConversationBusy("proj-1", conv.id))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(view.getByRole("heading", { name: "conversations.running" })).toBeTruthy()
      expect(view.getByText("Skillin build")).toBeTruthy()

      // Background 15s poll sees completion and moves it back to Idle with unread dot (no timestamp clash).
      await act(() => vi.advanceTimersByTimeAsync(15_000))
      expect(view.queryByRole("heading", { name: "conversations.running" })).toBeNull()
      expect(view.container.querySelector('[data-slot="unread-indicator"]')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps a handed-off chat in Running without a premature blue dot when the first GET beats POST in_flight commit", async () => {
    const conv = {
      id: "conv-handoff-race",
      project_id: "proj-1",
      title: "口播观点实证剪辑",
      message_count: 6,
      session_state: "awaiting_approval" as const,
      has_active_job: false,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:01:00Z",
    }
    listConversationsMock
      // Initial load before replying "可以"
      .mockResolvedValueOnce([conv])
      // First handoff GET beats POST DB commit and still returns stale awaiting_approval
      .mockResolvedValueOnce([conv])
      // 1.5s retry poll sees server-confirmed working state
      .mockResolvedValueOnce([{ ...conv, session_state: "working", has_active_job: true }])
      // Later 15s poll sees real completion
      .mockResolvedValueOnce([{ ...conv, session_state: "idle", has_active_job: false, updated_at: "2026-01-01T00:05:00Z" }])
    vi.useFakeTimers()
    try {
      const view = render(<TestProjectTree activeConversationId={conv.id} />)
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(view.queryByRole("heading", { name: "conversations.running" })).toBeNull()

      // User replies "可以" (0ms optimistic Running) and immediately switches to another chat.
      act(() => setConversationBusy("proj-1", conv.id, true))
      view.rerender(<TestProjectTree activeConversationId="other" />)
      act(() => handoffConversationBusy("proj-1", conv.id))
      await act(() => vi.advanceTimersByTimeAsync(0))

      // Stale first GET must NOT drop it into Idle or trigger a premature unread blue dot.
      expect(view.getByRole("heading", { name: "conversations.running" })).toBeTruthy()
      expect(view.container.querySelector('[data-slot="unread-indicator"]')).toBeNull()

      // 1.5s handoff-confirm poll picks up server `working` and stays cleanly in Running.
      await act(() => vi.advanceTimersByTimeAsync(1_500))
      expect(view.getByRole("heading", { name: "conversations.running" })).toBeTruthy()
      expect(view.container.querySelector('[data-slot="unread-indicator"]')).toBeNull()

      // 15s poll observes genuine completion -> Idle + blue unread dot.
      await act(() => vi.advanceTimersByTimeAsync(15_000))
      expect(view.queryByRole("heading", { name: "conversations.running" })).toBeNull()
      expect(view.container.querySelector('[data-slot="unread-indicator"]')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps a brand-new running conversation pinned under Running across temporary-to-assigned id transfer before server list lands", async () => {
    listConversationsMock.mockResolvedValueOnce([])
    const view = render(<TestProjectTree activeConversationId={undefined} />)
    await waitFor(() => expect(listConversationsMock).toHaveBeenCalledTimes(1))

    // 1. Opening POST starts under temporary `${projectId}:__active__` key -> Running, not Idle.
    act(() => setConversationBusy("proj-1", undefined, true))
    expect(view.getByRole("heading", { name: "conversations.running" })).toBeTruthy()
    expect(view.queryByRole("heading", { name: "conversations.idle" })).toBeNull()

    // 2. Server assigns real conversation ID while `/conversations` refresh is still in flight -> stays Running!
    act(() => transferConversationBusy("proj-1", undefined, "conv-new-1"))
    expect(view.getByRole("heading", { name: "conversations.running" })).toBeTruthy()
    expect(view.queryByRole("heading", { name: "conversations.idle" })).toBeNull()

    // Cleanup local state so subsequent tests stay isolated.
    act(() => setConversationBusy("proj-1", "conv-new-1", false, { markCompleted: false }))
  })

  it("defines strictly monochrome global AffectUI tokens in styles.css", () => {
    const stylesSource = readFileSync(resolve(__dirname, "../../styles.css"), "utf8")
    for (const token of [
      "--aui-focus: #202020;",
      "--aui-blue: #202020;",
      "--aui-info: #202020;",
      "--aui-green: #202020;",
      "--aui-success: #202020;",
      "--aui-focus: #ededed;",
      "--aui-blue: #ededed;",
      "--aui-info: #e4e4e7;",
      "--aui-green: #d4d4d8;",
      "--aui-success: #d4d4d8;",
    ]) {
      expect(stylesSource).toContain(token)
    }
    expect(stylesSource).not.toContain("#0060e2")
    expect(stylesSource).not.toContain("#72a7ff")
    expect(stylesSource).not.toContain("#16794d")
    expect(stylesSource).not.toContain("#77d9a3")

    const avatarSource = readFileSync(resolve(__dirname, "avatar-clean.tsx"), "utf8")
    expect(avatarSource).toContain("--ui-avtc-bg-s: 0%;")
    expect(avatarSource).toContain("--ui-avtc-fg-s: 0%;")

    const voiceOrbSource = readFileSync(resolve(__dirname, "voice-orb.tsx"), "utf8")
    for (const pattern of [...FORBIDDEN_BLUE_GREEN_PATTERNS, /#2f6bff/i, /#6f9bff/i]) {
      expect(voiceOrbSource).not.toMatch(pattern)
    }
  })
})
