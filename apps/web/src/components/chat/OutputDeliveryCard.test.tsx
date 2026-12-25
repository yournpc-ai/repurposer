// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { WorkbenchProvider, useWorkbench } from "@/components/workbench/WorkbenchContext"
import type { Output } from "@/lib/types"
import type { WorkbenchData } from "@/lib/workbench"
import { OutputDeliveryCard } from "./OutputDeliveryCard"

let mockMobile = false
const mockDownloadFile = vi.fn<(...args: unknown[]) => Promise<void>>(() => Promise.resolve())

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params?.name ? `${key}:${String(params.name)}` : key,
  }),
}))

vi.mock("@/hooks/use-mobile", () => ({
  useIsMobile: () => mockMobile,
}))

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api")
  return {
    ...actual,
    downloadFile: (...args: unknown[]) => mockDownloadFile(...args),
  }
})

const sampleOutput: Output = {
  id: "out-portrait-1",
  project_id: "proj-1",
  type: "video",
  render_status: "completed",
  aspect: "9:16",
  files: { video: "https://cdn.example/video.mp4", image: "https://cdn.example/cover.jpg" },
  publishing: { title: "三秒看懂高级感的秘密", cover_image_url: "https://cdn.example/cover.jpg" },
  payload: { duration_seconds: 64 },
  created_at: "2026-12-25T00:00:00Z",
} as unknown as Output

const sampleWorkbench: WorkbenchData = {
  project: { id: "proj-1", title: "Demo", status: "active", language: "zh", updated_at: null },
  compositions: [],
  outputs: [
    {
      id: "out-portrait-1",
      type: "video",
      status: "completed",
      files: { video: "https://cdn.example/video.mp4", cover: "https://cdn.example/cover.jpg" },
      composition_id: null,
      composition_version_id: null,
      created_at: "2026-12-25T00:00:00Z",
    },
  ],
  assets: [],
  active_jobs: [],
  skills: [],
}

function WorkbenchProbe() {
  const { isOpen, activeArtifact } = useWorkbench()
  const movie = activeArtifact?.kind === "movie" ? activeArtifact : null
  return (
    <div
      data-testid="card-wb-probe"
      data-open={String(isOpen)}
      data-output={movie?.outputId ?? ""}
      data-select-region={String(Boolean(movie?.selectRegion))}
    />
  )
}

beforeEach(() => {
  mockMobile = false
  mockDownloadFile.mockClear()
})

afterEach(cleanup)

describe("OutputDeliveryCard desktop & mobile", () => {
  it("opens Workbench directly on desktop cover click, omits Annotate outside Workbench, and wires Cite / Download", () => {
    const onOpen = vi.fn()
    const onCite = vi.fn()
    const { container } = render(
      <WorkbenchProvider projectId="proj-1" initialData={sampleWorkbench} onCiteMention={onCite}>
        <WorkbenchProbe />
        <OutputDeliveryCard output={sampleOutput} onOpen={onOpen} />
      </WorkbenchProvider>,
    )

    // No floating cover-download or redundant Annotate button on the chat card.
    expect(screen.queryByRole("button", { name: "chat.outputViewer.downloadCover" })).toBeNull()
    expect(screen.queryByRole("button", { name: "workbench.player.live.annotate" })).toBeNull()

    // Portrait card uses balanced full-mobile / 300px-desktop width instead of narrow h-80 strip.
    const card = container.querySelector('[data-slot="output-delivery-card"]')
    expect(card?.className).toContain("sm:w-[300px]")

    // Clicking cover on desktop opens right-hand Workbench instead of spawning a tiny inline player.
    fireEvent.click(screen.getByRole("button", { name: "chat.anchorCards.view:三秒看懂高级感的秘密" }))
    expect(onOpen).toHaveBeenCalledWith("out-portrait-1")
    expect(container.querySelector("video")).toBeNull()

    // Footer Cite button injects output mention into Composer.
    fireEvent.click(screen.getByRole("button", { name: "workbench.inspector.citeInChat" }))
    expect(onCite).toHaveBeenCalledWith({
      type: "output",
      id: "out-portrait-1",
      label: "三秒看懂高级感的秘密",
    })

    // Footer Download button downloads the MP4 directly.
    fireEvent.click(screen.getByRole("button", { name: "workbench.player.download" }))
    expect(mockDownloadFile).toHaveBeenCalledWith("https://cdn.example/video.mp4", "三秒看懂高级感的秘密.mp4")
  })

  it("plays inline on mobile cover tap and stops inline playback when opening fullscreen Workbench", () => {
    mockMobile = true
    const onOpen = vi.fn()
    const { container } = render(
      <WorkbenchProvider projectId="proj-1" initialData={sampleWorkbench}>
        <WorkbenchProbe />
        <OutputDeliveryCard output={sampleOutput} onOpen={onOpen} />
      </WorkbenchProvider>,
    )

    expect(screen.queryByRole("button", { name: "workbench.player.live.annotate" })).toBeNull()

    fireEvent.click(screen.getByRole("button", { name: "chat.anchorCards.play:三秒看懂高级感的秘密" }))
    const video = container.querySelector("video")
    expect(video).toBeTruthy()
    expect(video?.getAttribute("src")).toBe("https://cdn.example/video.mp4")
    expect(onOpen).not.toHaveBeenCalled()

    // Tapping Open-in-Workbench stops inline playback and opens fullscreen Workbench.
    fireEvent.click(screen.getByRole("button", { name: "workbench.openInWorkbench" }))
    expect(container.querySelector("video")).toBeNull()
    expect(onOpen).toHaveBeenCalledWith("out-portrait-1")
  })
})
