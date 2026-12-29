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

  it("loads first-class CompositionTemplates on the Templates tab with use and edit-master actions", async () => {
    const sampleTemplate = {
      id: "tpl-uuid-1",
      slug: "tpl-s6-split-input-cta",
      name: "Before / After + Input Box CTA",
      name_zh: "双屏对比 · 极简输入框互动款",
      description: "Pure white 9:16 split",
      category: null,
      aspect: "9:16",
      duration_seconds: 4.23,
      duration_sync_slot: "final_video",
      include_public_sample_copy: true,
      poster_url: null,
      preview_video_url: null,
      visibility: "public",
      use_count: 2,
      slot_count: 6,
      unique_media_groups: 2,
      text_slot_count: 4,
      page_count: 1,
      video_slots: ["rough_video", "final_video"],
      owned: true,
      source_composition_id: "comp-host-1",
      source_composition_version_id: "ver-host-1",
      source_project_id: "proj-host-1",
      source_conversation_id: "conv-host-1",
      created_at: "2026-12-25T10:00:00Z",
      updated_at: "2026-12-25T10:00:00Z",
    }

    apiFetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/v1/templates")) {
        return Response.json([sampleTemplate])
      }
      return Response.json({ ...SAMPLE_LIBRARY, skills: [] })
    })

    render(<AssetsPage />)
    await screen.findByText("hero-demo.mp4")

    fireEvent.click(screen.getByRole("tab", { name: "assetsPage.tabs.skills" }))
    await screen.findByText("Before / After + Input Box CTA")
    expect(screen.getByText("tpl-s6-split-input-cta")).toBeTruthy()

    // 1. Edit master navigates to the linked host project & conversation
    fireEvent.click(button("assetsPage.templates.editMaster"))
    expect(navigateMock).toHaveBeenCalledWith({
      to: "/projects/$id",
      params: { id: "proj-host-1" },
      search: { c: "conv-host-1" },
    })

    // 2. Use template hands off a Demo with templateId to /home
    fireEvent.click(button("assetsPage.templates.useTemplate"))
    const navCall = navigateMock.mock.calls[1][0]
    expect(navCall.to).toBe("/home")
    expect(navCall.state.prefillTemplate.templateId).toBe("tpl-uuid-1")
    expect(navCall.state.prefillTemplate.aspect).toBe("9:16")
  })

  it("shows Local tab and local recordings on Rookie Desktop with Finder reveal, delete, and Use in chat", async () => {
    const revealRecording = vi.fn().mockResolvedValue(true)
    const deleteRecording = vi.fn().mockResolvedValue(true)
    const listRecordings = vi.fn().mockResolvedValue([
      {
        id: "Rookie-20261226-053500.mp4",
        filename: "Rookie-20261226-053500.mp4",
        title: "Rookie-20261226-053500",
        filePath: "/Users/test/Movies/Rookie Recordings/Rookie-20261226-053500.mp4",
        streamUrl: "http://127.0.0.1:41234/r/tok/Rookie-20261226-053500.mp4",
        posterUrl: "http://127.0.0.1:41234/r/tok/thumbs/Rookie-20261226-053500.jpg",
        sizeBytes: 102400,
        durationSeconds: 12,
        width: 1920,
        height: 1080,
        createdAt: "2026-12-26T05:35:00Z",
      },
    ])
    const prevDesktop = window.rookieDesktop
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(new Uint8Array([0, 0, 0, 24]), { headers: { "Content-Type": "video/mp4" } }),
    )
    window.rookieDesktop = {
      env: { isDesktop: true, appVersion: "0.0.1", platform: "darwin" },
      recorder: {
        getState: vi.fn(),
        openOverlay: vi.fn(),
        stop: vi.fn(),
        cancel: vi.fn(),
        openFolder: vi.fn(),
        revealLast: vi.fn(),
        listRecordings,
        deleteRecording,
        revealRecording,
        onChanged: () => () => {},
      },
    }
    try {
      showLibrary()
      await screen.findByText("Rookie-20261226-053500")
      expect(screen.getByRole("tab", { name: "assetsPage.tabs.local" })).toBeTruthy()

      fireEvent.click(screen.getByRole("tab", { name: "assetsPage.tabs.local" }))
      await screen.findByText("Rookie-20261226-053500")
      expect(screen.getAllByRole("article")).toHaveLength(1)

      // Open preview -> Reveal in Finder & Use in chat
      fireEvent.click(screen.getByText("Rookie-20261226-053500"))
      const dialog = within(screen.getByRole("dialog"))
      fireEvent.click(dialog.getByText("assetsPage.revealInFinder"))
      expect(revealRecording).toHaveBeenCalledWith("Rookie-20261226-053500.mp4")

      fireEvent.click(dialog.getByText("assetsPage.useInNewChat"))
      await waitFor(() => expect(navigateMock).toHaveBeenCalled())
      const navCall = navigateMock.mock.calls[0][0]
      expect(navCall.to).toBe("/home")
      expect(navCall.state.prefillFiles).toHaveLength(1)
      expect(navCall.state.prefillFiles[0].name).toBe("Rookie-20261226-053500.mp4")
    } finally {
      window.rookieDesktop = prevDesktop
      fetchSpy.mockRestore()
    }
  })

  it("manages Authorized Local Folders in Local tab and sends exported video to Creator Ops on Desktop", async () => {
    const listAuthorizedFolders = vi.fn().mockResolvedValue(["/Users/test/Videos/Raw"])
    const pickAuthorizedFolder = vi.fn().mockResolvedValue([
      "/Users/test/Videos/Raw",
      "/Users/test/Videos/B-Roll",
    ])
    const removeAuthorizedFolder = vi
      .fn()
      .mockResolvedValue(["/Users/test/Videos/B-Roll"])
    const prevDesktop = window.rookieDesktop
    ;(window as unknown as { rookieDesktop: unknown }).rookieDesktop = {
      env: { isDesktop: true, appVersion: "0.0.1", platform: "darwin" },
      files: {
        listAuthorizedFolders,
        pickAuthorizedFolder,
        removeAuthorizedFolder,
      },
      ops: {
        getOverview: vi.fn(),
      },
    }
    try {
      showLibrary()
      await screen.findByText("OxValue Final Cut")

      // 1. Exported video preview offers 1-click "Distribute / 发往社媒" handoff to /ops
      fireEvent.click(screen.getByText("OxValue Final Cut"))
      const exportDialog = within(screen.getByRole("dialog"))
      fireEvent.click(exportDialog.getByText("workbench.player.sendToOps"))
      expect(navigateMock).toHaveBeenCalledWith({
        to: "/ops",
        search: {
          tab: "publish",
          projectId: "proj-1",
          outputId: "out-1",
        },
      })

      // 2. Local tab renders Authorized Local Folders with add & remove
      fireEvent.click(screen.getByRole("tab", { name: "assetsPage.tabs.local" }))
      expect(await screen.findByText("/Users/test/Videos/Raw")).toBeTruthy()

      fireEvent.click(button("automations.actions.addFolder"))
      expect(await screen.findByText("/Users/test/Videos/B-Roll")).toBeTruthy()
      expect(pickAuthorizedFolder).toHaveBeenCalledOnce()

      const deleteBtns = screen.getAllByRole("button", { name: "common.delete" })
      fireEvent.click(deleteBtns[0]!)
      await waitFor(() =>
        expect(removeAuthorizedFolder).toHaveBeenCalledWith("/Users/test/Videos/Raw"),
      )
    } finally {
      window.rookieDesktop = prevDesktop
    }
  })
})
