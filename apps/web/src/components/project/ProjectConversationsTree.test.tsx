// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { ProjectConversationsTree } from "./ProjectConversationsTree"

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
}))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}))

afterEach(() => {
  cleanup()
})

describe("ProjectConversationsTree single-chat flattening", () => {
  it("flattens a 1-conversation project to a direct conversation row and shows folder hierarchy for 2+ conversations", () => {
    const singleProj = { id: "p-single", title: "Single Folder" }
    const multiProj = { id: "p-multi", title: "Multi Folder" }
    const tree = {
      projects: [singleProj, multiProj],
      setProjects: vi.fn(),
      expandedIds: new Set(["p-multi"]),
      setExpandedIds: vi.fn(),
      conversationsByProject: {
        "p-single": [
          {
            id: "c-only",
            project_id: "p-single",
            title: "Only Chat",
            created_at: "2026-12-21T08:00:00Z",
            updated_at: "2026-12-21T08:00:00Z",
            message_count: 2,
            has_active_job: false,
            has_pending_question: false,
            session_state: "idle" as const,
            compacted: false,
            compacted_at: null,
          },
        ],
        "p-multi": [
          {
            id: "c-1",
            project_id: "p-multi",
            title: "First Chat",
            created_at: "2026-12-21T08:00:00Z",
            updated_at: "2026-12-21T08:05:00Z",
            message_count: 4,
            has_active_job: false,
            has_pending_question: false,
            session_state: "idle" as const,
            compacted: false,
            compacted_at: null,
          },
          {
            id: "c-2",
            project_id: "p-multi",
            title: "Second Chat",
            created_at: "2026-12-21T08:00:00Z",
            updated_at: "2026-12-21T08:01:00Z",
            message_count: 2,
            has_active_job: false,
            has_pending_question: false,
            session_state: "idle" as const,
            compacted: false,
            compacted_at: null,
          },
        ],
      },
      setConversationsByProject: vi.fn(),
      loadConversations: vi.fn(),
      loadingProjects: false,
    }

    const { container } = render(
      <ProjectConversationsTree tree={tree} projectId="p-single" activeConversationId="c-only" />,
    )

    // Single-conversation project renders ONLY its conversation row (no folder button).
    expect(screen.getByText("Only Chat")).toBeTruthy()
    expect(screen.queryByText("Single Folder")).toBeNull()
    expect(container.querySelector('[data-flat-project="p-single"]')).toBeTruthy()

    // Multi-conversation project automatically renders the folder row + child chats.
    expect(screen.getByText("Multi Folder")).toBeTruthy()
    expect(screen.getByText("First Chat")).toBeTruthy()
    expect(screen.getByText("Second Chat")).toBeTruthy()
    expect(container.querySelector('[data-flat-project="p-multi"]')).toBeNull()
  })

  it("renders sidebar skeleton rows while initial projects are loading", () => {
    const emptyLoadingTree = {
      projects: [],
      setProjects: vi.fn(),
      expandedIds: new Set<string>(),
      setExpandedIds: vi.fn(),
      conversationsByProject: {},
      setConversationsByProject: vi.fn(),
      loadConversations: vi.fn(),
      loadingProjects: true,
    }

    const { container } = render(<ProjectConversationsTree tree={emptyLoadingTree} />)
    expect(container.querySelector('[data-slot="sidebar-projects-skeleton"]')).toBeTruthy()
  })
})
