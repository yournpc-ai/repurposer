// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} })
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
})

const { navigateMock, apiFetchMock } = vi.hoisted(() => ({
  navigateMock: vi.fn(),
  apiFetchMock: vi.fn(),
}))

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opts: unknown) => opts,
  useNavigate: () => navigateMock,
}))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}:${JSON.stringify(opts)}` : key,
    i18n: { language: "en" },
  }),
}))

vi.mock("@/lib/api", () => ({
  apiFetch: apiFetchMock,
}))

import { AssetsPage } from "./_app.assets"

const SAMPLE_LIBRARY = {
  projects: [
    {
      id: "proj-1",
      title: "OxValue Launch",
      upload_count: 1,
      export_count: 1,
      total_count: 2,
      latest_at: "2026-11-26T10:00:00Z",
    },
    {
      id: "proj-2",
      title: "Hiring Teaser",
      upload_count: 1,
      export_count: 0,
      total_count: 1,
      latest_at: "2026-11-25T10:00:00Z",
    },
  ],
  uploads: [
    {
      id: "asset-1",
      title: "hero-demo.mp4",
      type: "video",
      project_id: "proj-1",
      project_title: "OxValue Launch",
      stream_url: "https://cdn.example/hero-demo.mp4",
      duration_seconds: 22,
      size_bytes: 5_242_880,
      width: 1920,
      height: 1080,
      processing_status: "completed",
      created_at: "2026-11-26T09:00:00Z",
    },
    {
      id: "asset-2",
      title: "team-photo.png",
      type: "image",
      project_id: "proj-2",
      project_title: "Hiring Teaser",
      stream_url: "https://cdn.example/team-photo.png",
      duration_seconds: null,
      size_bytes: 420_000,
      width: 1600,
      height: 900,
      processing_status: "completed",
      created_at: "2026-11-25T09:00:00Z",
    },
  ],
  exports: [
    {
      id: "out-1",
      title: "OxValue Final Cut",
      project_id: "proj-1",
      project_title: "OxValue Launch",
      composition_id: "comp-1",
      composition_version_id: "ver-1",
      composition_version_number: 4,
      video_url: "https://cdn.example/exports/out-1.mp4",
      poster_url: "https://cdn.example/exports/out-1.jpg",
      duration_seconds: 30,
      width: 1920,
      height: 1080,
      created_at: "2026-11-26T10:00:00Z",
    },
  ],
  audio: [
    {
      id: "music-1",
      kind: "music",
      title: "Obsidian Pulse",
      subtitle: "Dark minimal electronic",
      stream_url: "/api/v1/music/music-1/stream",
      duration_seconds: 40,
      size_bytes: 800_000,
      tags: ["electronic"],
      use_count: 1,
      created_at: "2026-11-24T10:00:00Z",
    },
  ],
  skills: [
    {
      skill_id: "sk-1",
      skill_version_id: "sv-1",
      name: "OxValue Blueprint",
      description: "5-act launch promo",
      version_number: 1,
      act_count: 5,
      slot_count: 9,
      duration_s: 28,
      style_preset: "institutional_dark",
      created_at: "2026-11-23T10:00:00Z",
    },
  ],
}

afterEach(() => {
  cleanup()
  navigateMock.mockReset()
  apiFetchMock.mockReset()
})

function showLibrary(data = SAMPLE_LIBRARY) {
  apiFetchMock.mockImplementation(async () => Response.json(data))
  render(<AssetsPage />)
}

const button = (name: string) => screen.getByRole("button", { name })

describe("AssetsPage (/assets)", () => {
  it("keeps one toolbar, clean cards, search by project and the five categories", async () => {
    showLibrary()
    await screen.findByText("hero-demo.mp4")
    expect(screen.getAllByRole("article")).toHaveLength(5)
    expect(screen.getAllByRole("tab").map(tab => tab.textContent)).toEqual(
      ["all", "exports", "uploads", "audio", "skills"].map(tab => `assetsPage.tabs.${tab}`),
    )
    expect(screen.queryByText("assetsPage.projectFolders")).toBeNull()
    expect(screen.queryByRole("combobox")).toBeNull()
    expect(screen.queryByText(/v4/)).toBeNull()
    expect(screen.queryByText("assetsPage.download")).toBeNull()
    expect(screen.getByText("0:30")).toBeTruthy()
    expect(button("common.upload")).toBeTruthy()
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Hiring" } })
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(1))
    expect(screen.getByText("team-photo.png")).toBeTruthy()
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } })
    fireEvent.click(screen.getByRole("tab", { name: "assetsPage.tabs.exports" }))
    await screen.findByText("OxValue Final Cut")
    expect(screen.getAllByRole("article")).toHaveLength(1)
    fireEvent.click(button("assetsPage.useInNewChat"))
    expect(navigateMock).toHaveBeenCalledWith({ to: "/home", state: {
      prefillAttachments: [{
        sourceKind: "output", sourceId: "out-1", title: "OxValue Final Cut", mediaKind: "video",
        previewUrl: SAMPLE_LIBRARY.exports[0].video_url, posterUrl: SAMPLE_LIBRARY.exports[0].poster_url,
        durationSeconds: 30,
      }],
    } })
  })

  it("previews an uncropped image, downloads it, opens its project and sends a structured attachment", async () => {
    showLibrary()
    const anchor = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
    fireEvent.click(await screen.findByText("team-photo.png"))
    const dialog = within(screen.getByRole("dialog"))
    expect(dialog.getByRole("img").className).toContain("max-h-[70svh] w-full object-contain")
    apiFetchMock.mockResolvedValueOnce(Response.json({ url: "https://cdn.example/signed" }))
    fireEvent.click(dialog.getByText("assetsPage.download"))
    await waitFor(() => expect(anchor).toHaveBeenCalledOnce())
    anchor.mockRestore()
    expect(apiFetchMock).toHaveBeenCalledWith("/api/v1/assets/asset-2/download")
    fireEvent.click(dialog.getByText("assetsPage.openProject"))
    expect(navigateMock).toHaveBeenCalledWith({ to: "/projects/$id", params: { id: "proj-2" } })
    fireEvent.click(dialog.getByText("assetsPage.useInNewChat"))
    expect(navigateMock).toHaveBeenLastCalledWith({ to: "/home", state: {
      prefillAttachments: [{
        sourceKind: "asset", sourceId: "asset-2", title: "team-photo.png", mediaKind: "image",
        previewUrl: SAMPLE_LIBRARY.uploads[1].stream_url, posterUrl: null, durationSeconds: null,
      }],
    } })
  })

  it.each([
    ["proj-2", "/api/v1/projects/proj-2/assets/asset-2"],
    [null, "/api/v1/assets/library/materials/asset-2"],
  ])("confirms and refreshes deletion of an upload with project %s", async (projectId, path) => {
    const upload = { ...SAMPLE_LIBRARY.uploads[1], project_id: projectId, project_title: null }
    apiFetchMock.mockResolvedValueOnce(Response.json({ ...SAMPLE_LIBRARY, uploads: [upload] }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json({ ...SAMPLE_LIBRARY, uploads: [] }))
    render(<AssetsPage />)
    fireEvent.click(await screen.findByText("team-photo.png"))
    if (!projectId) expect(screen.queryByText("assetsPage.openProject")).toBeNull()
    fireEvent.click(button("common.delete"))
    const confirmation = screen.getByRole("alertdialog")
    expect(apiFetchMock).toHaveBeenCalledTimes(1)
    fireEvent.click(within(confirmation).getByText("common.delete"))
    await waitFor(() => expect(screen.queryByText("team-photo.png")).toBeNull())
    expect(apiFetchMock).toHaveBeenCalledWith(path, { method: "DELETE" })
    expect(apiFetchMock).toHaveBeenLastCalledWith(
      "/api/v1/assets/library?category=all&page=1&page_size=24",
      expect.anything(),
    )
  })

  it("renders affectUI Pagination when total exceeds page size and requests the next page", async () => {
    const page1Items = Array.from({ length: 24 }, (_, idx) => ({
      category: "uploads" as const,
      id: `up-${idx + 1}`,
      title: `Clip ${idx + 1}.mp4`,
      media_kind: "video",
      created_at: `2026-11-26T10:${String(59 - idx).padStart(2, "0")}:00Z`,
      preview_url: `https://cdn.example/clip-${idx + 1}.mp4`,
    }))
    const page2Items = [
      {
        category: "uploads" as const,
        id: "up-25",
        title: "Clip 25.mp4",
        media_kind: "video",
        created_at: "2026-11-26T09:00:00Z",
        preview_url: "https://cdn.example/clip-25.mp4",
      },
    ]

    apiFetchMock
      .mockResolvedValueOnce(Response.json({
        projects: [], uploads: [], exports: [], audio: [], skills: [],
        items: page1Items, total: 25, page: 1, page_size: 24, has_any: true,
      }))
      .mockResolvedValueOnce(Response.json({
        projects: [], uploads: [], exports: [], audio: [], skills: [],
        items: page2Items, total: 25, page: 2, page_size: 24, has_any: true,
      }))

    render(<AssetsPage />)
    await screen.findByText("Clip 1.mp4")
    expect(screen.getAllByRole("article")).toHaveLength(24)

    const pager = screen.getByRole("navigation", { name: "Pagination" })
    expect(pager.textContent).toContain("1–24")
    expect(pager.textContent).toContain("25")

    fireEvent.click(within(pager).getByRole("button", { name: "Page 2" }))
    await screen.findByText("Clip 25.mp4")
    expect(screen.getAllByRole("article")).toHaveLength(1)
    expect(apiFetchMock).toHaveBeenLastCalledWith(
      "/api/v1/assets/library?category=all&page=2&page_size=24",
      expect.anything(),
    )
  })

  it.each(["music", "voice"])("uses a human-readable %s prompt without a raw ID", async kind => {
    const item = { ...SAMPLE_LIBRARY.audio[0], kind, id: "99a89f78-f10b-4583-afb9-dd755f0379b6" }
    showLibrary({ ...SAMPLE_LIBRARY, audio: [item] })
    const card = (await screen.findByText(item.title)).closest("article")!
    fireEvent.click(within(card).getByText("assetsPage.useInNewChat"))
    const state = navigateMock.mock.calls[0][0].state
    expect(state.prefillPrompt).toContain(item.title)
    expect(state.prefillPrompt).not.toContain(item.id)
  })
})
