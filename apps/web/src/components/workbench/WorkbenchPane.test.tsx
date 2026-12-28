// @vitest-environment jsdom
import { useEffect } from "react"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => {}
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
  }
})

import { AssistantText } from "@/components/chat/rows/AssistantText"
import {
  parseWorkbenchHref,
  WorkbenchProvider,
  useWorkbench,
} from "@/components/workbench/WorkbenchContext"
import { WorkbenchPane } from "@/components/workbench/WorkbenchPane"
import { AuthContext } from "@/lib/auth-context"
import { apiFetch } from "@/lib/api"
import type { ChatMention } from "@/lib/mentions"
import type { WorkbenchData, WorkbenchOutput } from "@/lib/workbench"

vi.mock("./SoundLabPanel", () => ({ default: () => <div>Sound Lab</div> }))

vi.mock("@/hooks/use-mobile", () => ({
  useIsMobile: () => false,
}))

vi.mock("@/lib/api", () => ({
  API_URL: "http://localhost:8000",
  toAbsoluteUrl: (url: string) => url,
  apiFetch: vi.fn(async (url: string) => {
    if (url.includes("/storyboard")) {
      return {
        ok: true,
        json: async () => ({
          composition_id: "comp-1",
          composition_version_id: "ver-2",
          version: 2,
          content_digest: "d".repeat(64),
          dialogue: { "scn-2": "Here are the numbers." },
          script_pictures: { "scn-2": "三组关键指标跃升呈现" },
          words: url.includes("output_id=newer") ? [
            { text: "Billions", start: 0.325, end: 0.657, clip_id: "vo1" },
          ] : [],
          scenes: [
            {
              scene_id: "scn-1",
              number: 1,
              range_seconds: { start: 0, end: 5.25 },
              intent: "开场主张",
              visual_description: "产品核心定位与品牌视觉推近",
              narration: "专利和无形资产的价值，缺的是站得住的证据。",
            },
            {
              scene_id: "scn-2",
              number: 2,
              range_seconds: { start: 5.25, end: 15 },
              intent: "数据对比",
              visual_description: null,
              sfx_count: 5,
              narration: null,
            },
          ],
        }),
      }
    }
    if (url.includes("/workbench")) {
      return {
        ok: true,
        json: async () => sampleWorkbench,
      }
    }
    return { ok: true, json: async () => ({}) }
  }),
}))

vi.mock("react-i18next", () => {
  const translation = {
    t: (key: string, opts?: Record<string, unknown>) =>
      opts?.version != null
        ? `${key}:v${opts.version}`
        : opts?.title != null && opts?.number != null
          ? `${key}:${opts.number}:${opts.title}`
          : opts?.name != null
            ? `${key}:${opts.name}`
            : opts?.count != null
              ? `${key}:${opts.count}`
              : opts?.description ?? key,
    i18n: { language: "zh" },
  }
  return { useTranslation: () => translation }
})

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

afterEach(() => {
  cleanup()
  sessionStorage.clear()
  vi.restoreAllMocks()
})

const sampleWorkbench: WorkbenchData = {
  project: {
    id: "proj-1",
    title: "Rookie Cut Demo",
    language: "zh",
    status: "active",
    updated_at: "2026-11-24T12:00:00Z",
  },
  compositions: [
    {
      composition_id: "comp-1",
      name: "旗舰宣传片",
      current_version_id: "ver-2",
      versions: [
        {
          version_id: "ver-2",

          content_digest: "d".repeat(64),
          version: 2,
          duration_seconds: 15,
          is_head: true,
          created_at: "2026-11-24T12:00:00Z",
        },
        {
          version_id: "ver-1",

          content_digest: "a".repeat(64),
          version: 1,
          duration_seconds: 12,
          is_head: false,
          created_at: "2026-11-24T11:50:00Z",
        },
      ],
    },
  ],
  outputs: [],
  assets: [
    {
      id: "asset-img-1",
      type: "image",
      title: "首页截图.png",
      file_url: "https://example.com/hero.png",
      processing_status: "completed",
      meta: {},
      created_at: "2026-11-24T11:40:00Z",
    },
  ],
  active_jobs: [],
  skills: [],
}

function exportFor(id: string, versionId: string | null, compositionId: string | null = "comp-1"): WorkbenchOutput {
  return {
    id, type: "video", status: "completed", files: { video: `/${id}.mp4` },
    composition_id: compositionId, composition_version_id: versionId, created_at: null,
  }
}

function WorkbenchStateProbe() {
  const {
    isOpen,
    activeTab,
    activeArtifact,
    activeArtifactKey,
    openArtifacts,
    selectedAssetId,
    selectedOutputId,
  } = useWorkbench()
  const movie = activeArtifact?.kind === "movie" ? activeArtifact : null
  return (
    <div
      data-testid="wb-probe"
      data-open={String(isOpen)}
      data-section={activeArtifact?.kind === "sounds" ? activeArtifact.section : undefined}
      data-tab={activeTab}
      data-artifact={activeArtifactKey ?? ""}
      data-kind={activeArtifact?.kind}
      data-version={movie?.versionId}
      data-output={selectedOutputId ?? ""}
      data-nonce={movie?.seekNonce}
      data-pinned={String(movie?.pinned ?? false)}
      data-prefer-draft={String(movie?.preferDraft ?? false)}
      data-artifact-count={String(openArtifacts.length)}
      data-asset={selectedAssetId ?? ""}
    />
  )
}

describe("Studio WorkbenchPane focused artifact viewer & Markdown links", () => {
  it("follows edits in the default player and remembers intentional history across reloads", async () => {
    const base = sampleWorkbench.compositions[0]
    const viewer = (version: number) => {
      const current = `ver-${version}`
      const data: WorkbenchData = {
        ...sampleWorkbench, active_jobs: [],
        outputs: [{ id: "published", type: "video", status: "completed", composition_id: base.composition_id,
          composition_version_id: "ver-1", files: { video: "old.mp4" }, created_at: "2026-11-27T12:00:00Z" }],
        compositions: [{ ...base, current_version_id: current, versions: [
          ...Array.from({ length: version - 1 }, (_, n) => ({
            ...base.versions[0], version_id: `ver-${version-n}`, version: version-n, is_head: n === 0,
          })), base.versions[1],
        ] }],
      }
      return <WorkbenchProvider projectId="proj-1" initialData={data} defaultOpen>
        <WorkbenchStateProbe />
        <AssistantText text={`[History](#workbench:version/ver-1) [Current](#workbench:version/${current}) [Old](#workbench:version/ver-2)`} hydrated />
      </WorkbenchProvider>
    }
    const check = (n: number) => waitFor(() => {
      expect(screen.getByTestId("wb-probe").dataset.artifact).toBe("movie:comp-1")
      expect(screen.getByTestId("wb-probe").dataset.version).toBe(`ver-${n}`)
      expect(screen.getByTestId("wb-probe").getAttribute("data-artifact-count")).toBe("1")
    })
    const start = render(viewer(2))
    await check(2)
    start.rerender(viewer(3))
    await check(3)
    fireEvent.click(screen.getByText("History"))
    start.unmount()
    const again = render(viewer(4))
    await check(1)
    fireEvent.click(screen.getByText("Current"))
    again.rerender(viewer(5))
    await check(5)
    fireEvent.click(screen.getByText("Old"))
    again.rerender(viewer(6))
    await check(2)
  })

  it("never displays a previous draft for an unknown target", () => {
    function DraftLinks() {
      const { registerDocument, openWorkbench } = useWorkbench()
      return (
        <>
          <button onClick={() => {
            registerDocument?.({ id: "doc-old", title: "Original", content: "First version" })
            openWorkbench({ tab: "document", documentId: "doc-old" })
          }}>Original</button>
          <button onClick={() => openWorkbench({ tab: "document", documentId: "current" })}>Missing</button>
        </>
      )
    }
    render(
      <WorkbenchProvider projectId="proj-1" initialData={sampleWorkbench}>
        <WorkbenchStateProbe />
        <DraftLinks />
      </WorkbenchProvider>,
    )
    const probe = screen.getByTestId("wb-probe")
    fireEvent.click(screen.getByText("Original"))
    expect(probe.dataset.artifact).toBe("document:doc-old")
    expect(probe.dataset.open).toBe("true")
    fireEvent.click(screen.getByText("Missing"))
    expect(probe.dataset.open).toBe("false")
  })

  it("parses #workbench:* internal links and ignores external URLs", () => {
    expect(parseWorkbenchHref("#workbench:version/ver-2")).toEqual({
      tab: "player",
      versionId: "ver-2",
    })
    expect(parseWorkbenchHref("#workbench:version/ver-2?t=6.25")).toEqual({
      tab: "player", versionId: "ver-2", startSeconds: 6.25,
    })
    expect(parseWorkbenchHref("#workbench:version/ver-2?t=-1")).toBeNull()
    expect(parseWorkbenchHref("#workbench:asset/asset-1?t=1")).toBeNull()
    expect(parseWorkbenchHref("#workbench:version/%")).toBeNull()
    expect(parseWorkbenchHref("#workbench:output/out-9")).toEqual({
      tab: "player",
      outputId: "out-9",
    })
    expect(parseWorkbenchHref("#workbench:output/out-9?t=14")).toEqual({
      tab: "player", outputId: "out-9", startSeconds: 14,
    })
    expect(parseWorkbenchHref("#workbench:output/out-9?t=0")).toEqual({
      tab: "player", outputId: "out-9", startSeconds: 0,
    })
    expect(parseWorkbenchHref("#workbench:output/out-9?t=-14")).toBeNull()
    expect(parseWorkbenchHref("#workbench:storyboard/ver-2")).toEqual({
      tab: "player",
      versionId: "ver-2",
      preferOutput: true,
    })
    expect(parseWorkbenchHref("#workbench:asset/asset-1")).toEqual({
      tab: "inspector",
      assetId: "asset-1",
    })
    expect(parseWorkbenchHref("#workbench:skill/skv-1")).toEqual({
      tab: "slots",
      skillVersionId: "skv-1",
    })
    expect(parseWorkbenchHref("#workbench:sounds")).toEqual({
      tab: "sounds",
    })
    expect(parseWorkbenchHref("https://example.com")).toBeNull()
  })

  it("opens focused artifact tabs from Markdown chips without permanent multi-tab clutter", async () => {
    render(
      <WorkbenchProvider projectId="proj-1" initialData={sampleWorkbench}>
        <WorkbenchStateProbe />
        <AssistantText
          text="已更新 [旗舰宣传片 v2](#workbench:version/ver-2)，可对比 [首页截图](#workbench:asset/asset-img-1)、阅读 [分镜脚本.md](#workbench:storyboard/ver-2) 或访问 [官网](https://example.com)。"
          hydrated
        />
        <WorkbenchPane />
      </WorkbenchProvider>,
    )

    expect(screen.getByTestId("wb-probe").getAttribute("data-open")).toBe("false")

    // External link keeps target=_blank + rel=noopener noreferrer
    const extLink = screen.getByRole("link", { name: "官网" })
    expect(extLink.getAttribute("target")).toBe("_blank")
    expect(extLink.getAttribute("rel")).toContain("noopener")

    // Clicking Markdown #workbench:version/ver-2 opens ONLY that 1 focused tab
    fireEvent.click(screen.getByRole("button", { name: "旗舰宣传片 v2" }))
    expect(screen.getByTestId("wb-probe").getAttribute("data-open")).toBe("true")
    expect(screen.getByTestId("wb-probe").dataset.artifact).toBe("movie:comp-1")
    expect(screen.getByTestId("wb-probe").dataset.version).toBe("ver-2")
    expect(screen.getByRole("tab", { name: "旗舰宣传片" })).toBeTruthy()
    expect(screen.getAllByRole("tab")).toHaveLength(1)

    // Clicking Markdown #workbench:asset/asset-img-1 adds a second focused tab
    fireEvent.click(screen.getByRole("button", { name: "首页截图" }))
    expect(screen.getByTestId("wb-probe").getAttribute("data-artifact")).toBe("asset:asset-img-1")
    expect(screen.getAllByRole("tab")).toHaveLength(2)

    // Legacy #workbench:storyboard/ver-2 routes straight into the unified video review view (no separate Storyboard tab)
    fireEvent.click(screen.getByRole("button", { name: "分镜脚本.md" }))
    expect(screen.getByTestId("wb-probe").dataset.artifact).toBe("movie:comp-1")
    expect(screen.getByTestId("wb-probe").dataset.version).toBe("ver-2")
    expect(screen.getAllByRole("tab")).toHaveLength(2)
  })

  it("defaults to full rendered MP4 when available and switches outputs via chat link", async () => {
    const onCite = vi.fn<(mention: ChatMention) => void>()
    const outputs = ["newer", "older"].map((id) => ({
      id,
      type: "video",
      status: "completed",
      files: { video: `/${id}.mp4` },
      composition_id: "comp-1",
      composition_version_id: id === "newer" ? "ver-2" : "ver-1",
      created_at: null,
    }))
    render(
      <WorkbenchProvider
        projectId="proj-1"
        onCiteMention={onCite}
        initialData={{ ...sampleWorkbench, outputs }}
        defaultOpen
      >
        <AssistantText text="对比旧版 [v1 成片](#workbench:output/older)。" hydrated />
        <WorkbenchPane />
      </WorkbenchProvider>,
    )

    // Defaults directly to the full rendered MP4 rather than a truncated 12s draft scrub
    expect(
      screen.getByRole("link", { name: "workbench.player.download" }).getAttribute("href"),
    ).toBe("/newer.mp4")

    // Clicking the current timecode cites the exact timestamp into chat.
    const video = document.querySelector("video")!
    Object.defineProperty(video, "duration", { value: 15, configurable: true })
    fireEvent.loadedMetadata(video)
    video.currentTime = 3.5
    fireEvent.timeUpdate(video)
    fireEvent.click(screen.getByRole("button", { name: "workbench.player.citeTime" }))
    expect(onCite).toHaveBeenCalledWith({
      type: "output",
      id: "newer",
      label: "旗舰宣传片 · 0:03.5",
    })

    // Expanding the semantic timeline pushes the desktop pane wider, dispatches sidebar auto-collapse, hides the redundant 3px scrubber, and slides back on collapse.
    const expandEvents: boolean[] = []
    const onExpanded = (e: Event) => {
      expandEvents.push(Boolean((e as CustomEvent<{ expanded?: boolean }>).detail?.expanded))
    }
    window.addEventListener("repurposer:workbench-expanded", onExpanded)
    const paneBefore = document.querySelector<HTMLElement>('[data-slot="workbench-pane"]')
    const initialWidth = paneBefore?.style.width
    fireEvent.click(screen.getByRole("button", { name: "workbench.timeline.expand" }))
    expect(await screen.findByRole("region", { name: "workbench.timeline.stripLabel" })).toBeTruthy()
    expect(expandEvents).toEqual([true])
    await waitFor(() =>
      expect(screen.queryByRole("slider", { name: "workbench.player.seek" })).toBeNull(),
    )
    // Double-clicking a chapter on the ultra-slim Rhythm Strip immediately opens the unified Note Popover.
    fireEvent.doubleClick(await screen.findByTitle(/开场主张/))
    const noteInput = await screen.findByLabelText("workbench.timeline.notePlaceholder")
    fireEvent.change(noteInput, { target: { value: "换这段节奏" } })
    fireEvent.keyDown(noteInput, { key: "Enter" })
    expect(onCite).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: "output",
        id: "newer",
        quote: expect.stringMatching(/^\[time=/),
      }),
      "换这段节奏",
    )
    fireEvent.click(screen.getAllByRole("button", { name: "workbench.timeline.collapse" })[0])
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "workbench.timeline.stripLabel" })).toBeNull(),
    )
    expect(expandEvents).toEqual([true, false])
    await waitFor(() =>
      expect(document.querySelector<HTMLElement>('[data-slot="workbench-pane"]')?.style.width).toBe(initialWidth),
    )
    window.removeEventListener("repurposer:workbench-expanded", onExpanded)

    // The exact older export replaces the newer one in the same tab.
    fireEvent.click(screen.getByRole("button", { name: "v1 成片" }))
    expect(
      screen.getByRole("link", { name: "workbench.player.download" }).getAttribute("href"),
    ).toBe("/older.mp4")
    expect(screen.getAllByRole("tab")).toHaveLength(1)
    expect(screen.getByText("workbench.player.newerDraftAvailable")).toBeTruthy()
  })

  it("opens the embedded delivery and replays timed output and version links in one movie tab", async () => {
    const data = { ...sampleWorkbench, outputs: [exportFor("newer", "ver-2"), exportFor("older", "ver-1")] }
    const { container } = render(
      <WorkbenchProvider projectId="proj-1" initialData={data}>
        <WorkbenchStateProbe />
        <AssistantText
          hydrated
          text={"[First cut](#workbench:version/ver-1)\n\n![Film](#workbench:output/newer)\n\n" +
            "[Beat](#workbench:output/newer?t=14) [Earlier](#workbench:version/ver-2?t=6.25) [Scenes](#workbench:storyboard/ver-2)"}
          inlineMedia={{ outputs: [{
            id: "newer", project_id: "proj-1", type: "video", render_status: "completed",
            files: { video: "/newer.mp4", image: "/poster.jpg" }, publishing: { title: "Film" }, payload: {},
            source_ref: null, render_spec: null, language: null, status: "completed", provenance: "test",
            quality: null, created_at: "2026-12-01T00:00:00Z", updated_at: null,
          }] }}
        />
        <WorkbenchPane />
      </WorkbenchProvider>,
    )
    const playSpy = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockResolvedValue(undefined)
    const probe = screen.getByTestId("wb-probe").dataset
    fireEvent.click(screen.getByText("First cut"))
    expect(probe.output).toBe("older")
    expect(playSpy).toHaveBeenCalled()
    playSpy.mockClear()
    const tab = screen.getByRole("tab", { name: "旗舰宣传片" })
    fireEvent.click(screen.getByRole("button", { name: /chat.anchorCards.view/ }))
    const video = container.querySelector("video")!
    expect(video.getAttribute("src")).toBe("/newer.mp4")
    expect(playSpy).toHaveBeenCalled()
    expect(container.querySelectorAll("video")).toHaveLength(1)
    expect(probe.kind).toBe("movie")
    expect(probe.artifact).toBe("movie:comp-1")
    expect(probe.pinned).toBe("false")
    playSpy.mockClear()
    fireEvent.click(screen.getByText("Beat"))
    expect(video.currentTime).toBe(14)
    expect(playSpy).toHaveBeenCalled()
    expect(probe.pinned).toBe("true")
    const nonce = Number(probe.nonce)
    video.currentTime = 1
    fireEvent.click(screen.getByText("Beat"))
    expect(video.currentTime).toBe(14)
    expect(Number(probe.nonce)).toBeGreaterThan(nonce)
    fireEvent.click(screen.getByText("Earlier"))
    expect(video.currentTime).toBe(6.25)
    expect(probe.output).toBe("newer")
    fireEvent.click(screen.getByText("Scenes"))
    expect(probe.pinned).toBe("false")
    expect(screen.getAllByRole("tab")).toEqual([tab])
    expect(container.querySelector("video")).toBe(video)
    fireEvent.error(video)
    expect(container.querySelector("video")?.hasAttribute("crossorigin")).toBe(false)
    expect(container.querySelector("video")?.currentTime).toBe(6.25)
    expect(within(screen.getByRole("tabpanel")).getByRole("button", { name: "workbench.player.live.annotate" })).toBeTruthy()
    expect(container.querySelector("[data-slot='output-beat-strip']")).toBeNull()
    expect(container.querySelector("[data-slot='output-audio-buses']")).toBeNull()
  })

  it("pins a specific older export of the same version and resumes the playhead on a new export", () => {
    function Links() {
      const { openArtifact, openWorkbench } = useWorkbench()
      return <>
        <button onClick={() => openArtifact({ kind: "movie", key: "movie:output:old", outputId: "old" })}>Old file</button>
        <button onClick={() => openWorkbench({ tab: "player", versionId: "ver-2" })}>Follow</button>
      </>
    }
    const view = (id: string) => (
      <WorkbenchProvider projectId="proj-1" defaultOpen initialData={{
        ...sampleWorkbench, outputs: [exportFor(id, "ver-2"), exportFor("old", "ver-2")],
      }}>
        <Links />
        <WorkbenchStateProbe />
        <WorkbenchPane />
      </WorkbenchProvider>
    )
    const { container, rerender } = render(view("newer"))
    const probe = screen.getByTestId("wb-probe").dataset
    fireEvent.click(screen.getByText("Old file"))
    rerender(view("replacement"))
    expect(probe.pinned).toBe("true")
    expect(probe.output).toBe("old")
    expect(screen.queryByText("workbench.player.newerDraftAvailable")).toBeNull()
    fireEvent.click(screen.getByText("Follow"))
    expect(probe.output).toBe("replacement")
    const video = container.querySelector("video")!
    video.currentTime = 8
    fireEvent.timeUpdate(video)
    rerender(view("latest"))
    expect(probe.pinned).toBe("false")
    expect(probe.output).toBe("latest")
    expect(container.querySelector("video")?.currentTime).toBe(8)
    expect(screen.getAllByRole("tab")).toHaveLength(1)
  })

  it.each([
    ["output:older", "ver-1", "older", 4.5],
    ["version:ver-2", "ver-2", "newer", 7],
  ] as const)("migrates legacy movie tabs and keeps the active request %s after async hydration", async (active, version, output, time) => {
    const key = "repurposer.workbench:proj-1"
    sessionStorage.setItem(key, JSON.stringify({
      open: true, active,
      artifacts: [
        { key: "output:older", kind: "output", outputId: "older", seekSeconds: 4.5 },
        { key: "asset:asset-img-1", kind: "asset", assetId: "asset-img-1" },
        { key: "version:ver-2", kind: "version", versionId: "ver-2", startSeconds: 7 },
        { key: "output:newer", kind: "output", outputId: "newer", followHead: true },
        { key: "storyboard:ver-1", kind: "storyboard" }, null,
      ],
    }))
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({
      ...sampleWorkbench, outputs: [exportFor("newer", "ver-2"), exportFor("older", "ver-1")],
    }))
    const { container } = render(
      <WorkbenchProvider projectId="proj-1">
        <WorkbenchStateProbe />
        <WorkbenchPane />
      </WorkbenchProvider>,
    )
    expect(await screen.findByRole("tab", { name: "旗舰宣传片" })).toBeTruthy()
    expect(screen.getAllByRole("tab")).toHaveLength(2)
    const probe = screen.getByTestId("wb-probe").dataset
    expect(probe.artifact).toBe("movie:comp-1")
    expect(probe.version).toBe(version)
    expect(probe.output).toBe(output)
    expect(probe.pinned).toBe("true")
    expect(container.querySelector("video")?.currentTime).toBe(time)
    const saved = JSON.parse(sessionStorage.getItem(key)!)
    expect(saved.active).toBe("movie:comp-1")
    expect(saved.artifacts.map((a: { kind: string }) => a.kind)).toEqual(["movie", "asset"])
  })

  it("keeps one Home row per movie, independent historical outputs and distinct same-name works", () => {
    const comp = sampleWorkbench.compositions[0]
    const other = {
      ...comp, composition_id: "comp-2", current_version_id: "other",
      versions: [{ ...comp.versions[0], version_id: "other" }],
    }
    const data = {
      ...sampleWorkbench, compositions: [comp, other],
      outputs: [
        { ...exportFor("pending", "ver-2"), files: { video: null } },
        exportFor("old", "ver-1"), exportFor("older", "ver-1"),
        exportFor("film", "other", "comp-2"), exportFor("legacy", null, null),
      ],
    }
    const { container } = render(
      <WorkbenchProvider projectId="proj-1" initialData={data} defaultOpen>
        <WorkbenchStateProbe />
        <WorkbenchPane />
      </WorkbenchProvider>,
    )
    const probe = screen.getByTestId("wb-probe").dataset
    const home = () => {
      fireEvent.click(screen.getByRole("button", { name: "workbench.newTab" }))
      const movies = screen.getByRole("heading", { name: "workbench.home.movies 3" }).closest("section")!
      const rows = within(movies).getAllByRole("button")
      expect(rows).toHaveLength(3)
      return rows
    }
    const first = home()[0]
    expect(first.textContent).toContain("workbench.playPreview")
    fireEvent.click(first)
    expect(probe.artifact).toBe("movie:comp-1")
    expect(probe.output).toBe("")
    expect(container.querySelector("video")).toBeNull()
    expect(screen.queryByRole("link", { name: "workbench.player.download" })).toBeNull()
    fireEvent.click(home()[1])
    expect(probe.artifact).toBe("movie:comp-2")
    expect(container.querySelector("video")?.getAttribute("src")).toBe("/film.mp4")
    fireEvent.click(home()[2])
    expect(probe.artifact).toBe("movie:output:legacy")
    expect(container.querySelector("video")?.getAttribute("src")).toBe("/legacy.mp4")
    expect(screen.getAllByRole("tab")).toHaveLength(3)
  })

  it("cites an asset, opens presets/Sound Lab only on demand via chat link, and has no dead + or close buttons", async () => {
    const onCite = vi.fn<(mention: ChatMention) => void>()
    render(
      <WorkbenchProvider
        projectId="proj-1"
        initialData={sampleWorkbench}
        defaultOpen
        onCiteMention={onCite}
      >
        <WorkbenchStateProbe />
        <AssistantText
          text="查看 [首页截图](#workbench:asset/asset-img-1)，或在 [挑选音效](#workbench:sounds) 中预览。"
          hydrated
        />
        <WorkbenchPane />
      </WorkbenchProvider>,
    )

    // No dead + button or redundant close icon in the header
    expect(screen.queryByRole("button", { name: "workbench.openItemMenu" })).toBeNull()
    expect(screen.queryByRole("button", { name: "workbench.close" })).toBeNull()

    // Open asset via chat Markdown link
    fireEvent.click(screen.getByRole("button", { name: "首页截图" }))
    expect(screen.getByTestId("wb-probe").getAttribute("data-tab")).toBe("inspector")

    // Click Cite in chat
    fireEvent.click(screen.getByRole("button", { name: "workbench.inspector.citeInChat" }))
    expect(onCite).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "asset",
        id: "asset-img-1",
        label: "首页截图.png",
      }),
    )

    // Open Presets temporarily on demand via chat Markdown link
    fireEvent.click(screen.getByRole("button", { name: "挑选音效" }))
    expect(await screen.findByText("Sound Lab")).toBeTruthy()
    expect(screen.getByTestId("wb-probe").getAttribute("data-tab")).toBe("sounds")

    // Closing an open artifact tab removes it cleanly
    const tabCountBefore = screen.getAllByRole("tab").length
    fireEvent.click(screen.getAllByRole("button", { name: /workbench\.closeTab/ })[0])
    expect(screen.getAllByRole("tab")).toHaveLength(tabCountBefore - 1)
  })

  it("deduplicates same-composition version tabs and allows closing the last remaining tab", async () => {
    render(
      <WorkbenchProvider projectId="proj-1" initialData={sampleWorkbench}>
        <WorkbenchStateProbe />
        <AssistantText
          text="查看 [旗舰宣传片](#workbench:version/ver-2) 或回看 [旗舰宣传片](#workbench:version/ver-1)。"
          hydrated
        />
        <WorkbenchPane />
      </WorkbenchProvider>,
    )

    const buttons = screen.getAllByRole("button", { name: "旗舰宣传片" })
    fireEvent.click(buttons[0])
    expect(screen.getByTestId("wb-probe").getAttribute("data-open")).toBe("true")
    expect(screen.getByTestId("wb-probe").dataset.artifact).toBe("movie:comp-1")
    expect(screen.getByTestId("wb-probe").dataset.version).toBe("ver-2")
    expect(screen.getAllByRole("tab")).toHaveLength(1)

    // Opening another version of the SAME composition replaces the existing tab in place (no duplicate tab)
    fireEvent.click(buttons[1])
    expect(screen.getByTestId("wb-probe").dataset.artifact).toBe("movie:comp-1")
    expect(screen.getByTestId("wb-probe").dataset.version).toBe("ver-1")
    expect(screen.getAllByRole("tab")).toHaveLength(1)

    // The single remaining tab still has a close button, and clicking it returns the Workbench to its empty state (keeping sidebar open)
    const closeBtn = screen.getByRole("button", { name: /workbench\.closeTab/ })
    fireEvent.click(closeBtn)
    expect(screen.getByTestId("wb-probe").getAttribute("data-open")).toBe("true")
    expect(screen.getByTestId("wb-probe").getAttribute("data-artifact-count")).toBe("0")
    expect(screen.getByText("workbench.home.movies")).toBeTruthy()
  })

  it("keeps both libraries accessible on an empty Home", () => {
    render(
      <WorkbenchProvider projectId="empty" initialData={{ ...sampleWorkbench, compositions: [], assets: [] }} defaultOpen>
        <WorkbenchStateProbe />
        <WorkbenchPane />
      </WorkbenchProvider>,
    )
    expect(screen.getByText("workbench.home.empty")).toBeTruthy()
    expect(screen.getAllByRole("heading", { name: / 0$/ })).toHaveLength(3)
    for (const section of ["music", "voices"]) {
      fireEvent.click(screen.getByText("workbench.home." + section))
      expect(screen.getByTestId("wb-probe").dataset.section).toBe(section)
      fireEvent.click(screen.getByRole("button", { name: "workbench.newTab" }))
      expect(screen.getByTestId("wb-probe").dataset.artifact).toBe("")
      expect(screen.getAllByRole("tab")).toHaveLength(1)
    }
  })

  it("filters all Home groups before limiting assets and opens audio", () => {
    const data: WorkbenchData = {
      ...sampleWorkbench,
      assets: [
        ...Array.from({ length: 5 }, (_, i) => ({ ...sampleWorkbench.assets[0], id: String(i), title: "Frame " + i })),
        { ...sampleWorkbench.assets[0], id: "song", title: "Theme", type: "audio", file_url: "/theme.mp3" },
      ],
      documents: [{ kind: "director_script", id: "a", title: "Story", content: "Hello" }],
    }
    const { container } = render(
      <WorkbenchProvider projectId="home" initialData={data} defaultOpen>
        <WorkbenchPane />
      </WorkbenchProvider>,
    )
    fireEvent.click(screen.getByRole("button", { name: "workbench.newTab" }))
    expect(screen.getByRole("heading", { name: "workbench.home.assets 6" })).toBeTruthy()
    expect(screen.queryByText("Theme")).toBeNull()
    fireEvent.click(screen.getByText("workbench.home.expand"))
    expect(screen.getByText("Theme")).toBeTruthy()
    fireEvent.click(screen.getByText("workbench.home.collapse"))
    const input = screen.getByRole("searchbox")
    fireEvent.change(input, { target: { value: "missing" } })
    expect(screen.getByText("workbench.home.noResults")).toBeTruthy()
    fireEvent.change(input, { target: { value: " THEME " } })
    expect(screen.queryByText("Story")).toBeNull()
    expect(screen.getByRole("tabpanel").textContent).not.toContain("旗舰宣传片")
    fireEvent.click(screen.getByText("Theme"))
    expect(container.querySelector("audio")?.getAttribute("src")).toBe("/theme.mp3")
  })

  it("switches revisions in place from Home and chat and restores Home with tabs intact", () => {
    const data: WorkbenchData = {
      ...sampleWorkbench, compositions: [],
      documents: [
        { kind: "director_script", id: "new", title: "Script", content: "New copy" },
        { kind: "director_script", id: "old", title: "Script", content: "Old copy" },
      ],
    }
    const view = (
      <WorkbenchProvider projectId="docs" initialData={data} defaultOpen>
        <AssistantText text="[Earlier](#workbench:document/old) [Image](#workbench:asset/asset-img-1)" hydrated />
        <WorkbenchPane />
      </WorkbenchProvider>
    )
    const { unmount } = render(view)
    fireEvent.click(screen.getByRole("button", { name: /Script\s*workbench.home.latest/ }))
    expect(screen.getByText("New copy")).toBeTruthy()
    fireEvent.click(screen.getByText("Image"))
    fireEvent.click(screen.getByText("Earlier"))
    expect(screen.getByText("Old copy")).toBeTruthy()
    expect(screen.getAllByRole("tab").map(tab => tab.getAttribute("aria-selected"))).toEqual(["true", "false"])
    fireEvent.click(screen.getByRole("button", { name: "workbench.newTab" }))
    unmount()
    render(view)
    expect(screen.getAllByRole("tab")).toHaveLength(2)
    expect(screen.getAllByText("Script")).toHaveLength(3)
    fireEvent.click(screen.getByRole("button", { name: /Script\s*workbench.home.latest/ }))
    expect(screen.getByText("New copy")).toBeTruthy()
    expect(screen.getAllByRole("tab")).toHaveLength(2)
  })

  it("renders Mermaid flowcharts via Streamdown plugin alongside standard markdown", async () => {
    const singleLine = 'flowchart LR\n A["01 开场提问<br/>0:00–0:05"] --> B["02 证据展开<br/>0:05–0:20"]'
    const multiLine = 'flowchart LR\n A["01 主张<br/>0:00–0:05"] --> B["02 四根支柱<br/>0:05–0:09"]\n B --> C["03 落版<br/>0:09–0:15"]'
    const prose = "# Title\n\n## Section\n\n### Beat\n\n> Line one\n> Line two\n\n1. **Bold**\n   - *Em* `inline`\n\n---\n\n| A | B |\n|---|---|\n| 1 | 2 |"
    const content = [prose, ...[singleLine, multiLine].map(source => "```mermaid\n" + source + "\n```")].join("\n\n")
    const data: WorkbenchData = {
      ...sampleWorkbench, compositions: [], assets: [],
      documents: [{ kind: "director_script", id: "diagram", title: "Diagram", content }],
    }
    const prevIO = globalThis.IntersectionObserver
    globalThis.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof IntersectionObserver
    try {
      const { container } = render(
        <WorkbenchProvider projectId="diagram" initialData={data} defaultOpen>
          <AssistantText text={prose} hydrated />
          <WorkbenchPane />
        </WorkbenchProvider>,
      )
      fireEvent.click(screen.getByText("Diagram"))
      await waitFor(() => {
        expect(container.querySelectorAll('[data-streamdown="mermaid-block"]')).toHaveLength(2)
      })
      for (const selector of ["h1", "h2", "h3", "blockquote", "ol ul", "em", "[data-streamdown=strong]", "[data-streamdown=inline-code]", "hr", ".ui-th-table"]) {
        expect(container.querySelectorAll(".ui-markdown " + selector), selector).toHaveLength(2)
      }
    } finally {
      globalThis.IntersectionObserver = prevIO
    }
  })

  it("opens a saved project script before there is a playable cut, without its chat mounted", async () => {
    const comp = sampleWorkbench.compositions[0]
    const snapshot: WorkbenchData = {
      ...sampleWorkbench,
      compositions: [{ ...comp, versions: comp.versions.map(v => ({ ...v, duration_seconds: 0 })) }],
      documents: [{ kind: "director_script", id: "first", title: "开场方案", subtitle: "约 44 秒", content: "画面从海面开始。" }],
    }
    render(
      <WorkbenchProvider projectId="proj-1" initialData={snapshot} defaultOpen>
        <WorkbenchPane />
      </WorkbenchProvider>,
    )
    expect(screen.queryByText(/v\d+ · 0s/)).toBeNull()
    expect(screen.getByText("约 44 秒")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: /开场方案/ }))
    expect(await screen.findByText("画面从海面开始。")).toBeTruthy()
  })

  it("keeps the overview compact and opens the current film with its own language notes", () => {
    const comp = sampleWorkbench.compositions[0]
    const snapshot: WorkbenchData = {
      ...sampleWorkbench,
      compositions: [{ ...comp, versions: [{ ...comp.versions[0], width: 1920, height: 1080, script_id: "first" }] }],
      documents: [
        { kind: "director_script", id: "other", title: "另一个提案", subtitle: "中文旁白", content: "另一版" },
        { kind: "director_script", id: "first", title: "开场方案", subtitle: "约 14 秒 · 16:9 横屏 · 英文旁白", content: "原稿" },
      ],
      outputs: [{
        id: "film", type: "video", status: "completed", composition_id: "comp-1",
        composition_version_id: "ver-2", files: { video: "/film.mp4" }, created_at: null,
      }],
    }
    function Overview() {
      const { toggleWorkbench } = useWorkbench()
      return <button onClick={toggleWorkbench}>Open overview</button>
    }
    const { container } = render(
      <WorkbenchProvider projectId="proj-1" initialData={snapshot}>
        <Overview />
        <WorkbenchPane />
      </WorkbenchProvider>,
    )
    fireEvent.click(screen.getByText("Open overview"))
    expect(container.querySelector("video")).toBeNull()
    expect(screen.getByRole("heading", { name: "workbench.home.movies 1" })).toBeTruthy()
    expect(screen.getAllByText("旗舰宣传片")).toHaveLength(1)
    expect(screen.queryByText(/旗舰宣传片 · MP4/)).toBeNull()
    expect(screen.getByRole("button", { name: /开场方案/ })).toBeTruthy()
    fireEvent.click(screen.getByText("workbench.playOutput"))
    expect(container.querySelector("video")?.getAttribute("src")).toBe("/film.mp4")
    expect(screen.getByText("workbench.player.outputMode")).toBeTruthy()
    expect(screen.queryByText(/中文旁白|14 秒|v2/)).toBeNull()
  })

  it("keeps the movie MP4 stage clean and clutter-free without telemetry or scene-card bloat", async () => {
    const workbenchWithOutput: WorkbenchData = {
      ...sampleWorkbench,
      outputs: [
        {
          id: "out-1",
          type: "video",
          status: "completed",
          composition_id: "comp-1",
          composition_version_id: "ver-2",
          files: { video: "https://cdn.example.com/final.mp4" },
          created_at: "2026-11-27T12:00:00Z",
        },
      ],
    }
    const { container } = render(
      <WorkbenchProvider projectId="proj-1" initialData={workbenchWithOutput} defaultOpen>
        <WorkbenchPane />
      </WorkbenchProvider>,
    )

    const video = container.querySelector("video")
    expect(video).toBeTruthy()
    expect(video?.parentElement?.className).toContain("shrink-0")
    expect(screen.getByRole("link", { name: "workbench.player.download" }).hasAttribute("download")).toBe(true)
    expect(screen.getByRole("button", { name: "workbench.share.exportAction" })).toBeTruthy()
    expect(container.querySelector("[data-slot='output-beat-strip']")).toBeNull()
    expect(container.querySelector("[data-slot='output-playhead']")).toBeNull()
    expect(container.querySelector("[data-slot='output-audio-buses']")).toBeNull()
    expect(screen.queryByRole("button", { name: "workbench.player.citeCurrentScene" })).toBeNull()
    expect(screen.queryByRole("button", { name: "workbench.player.live.point" })).toBeNull()
    expect(screen.queryByRole("button", { name: "workbench.player.live.box" })).toBeNull()
    expect(within(screen.getByRole("tabpanel")).getByRole("button", { name: "workbench.player.live.annotate" })).toBeTruthy()
    expect(screen.getByRole("button", { name: "workbench.player.citeTime" })).toBeTruthy()
    expect(screen.getByRole("button", { name: "workbench.timeline.expand" })).toBeTruthy()

    // Portrait 9:16 and Landscape 16:9 share the exact same unified 3-zone studio-console layout on expand
    // (Left 68% Hero Monitor + Right 32% Editorial Script + Bottom Full-Film Cinema Mastering Console)
    // without remounting the <video> element (only the inner video aspect adapts).
    Object.defineProperty(video, "videoWidth", { configurable: true, value: 1080 })
    Object.defineProperty(video, "videoHeight", { configurable: true, value: 1920 })
    fireEvent.loadedMetadata(video!)
    fireEvent.click(screen.getByRole("button", { name: "workbench.timeline.expand" }))
    expect(container.querySelector('[data-movie-layout="studio-console"]')).toBeTruthy()
    expect(container.querySelector("video")).toBe(video)
    expect(await screen.findByRole("region", { name: "workbench.timeline.stripLabel" })).toBeTruthy()
    await waitFor(() => {
      expect(container.querySelector('[data-slot="mastering-console"]')).toBeTruthy()
      expect(container.querySelector('[data-slot="bipolar-emotion-horizon"]')).toBeTruthy()
    })
    expect(container.querySelector('[data-slot="mastering-level-meter"]')).toBeNull()
    expect(screen.queryByRole("meter")).toBeNull()
  })

  it("keeps the expanded script timeline open across head version updates without remounting MovieArtifactView", async () => {
    const base = sampleWorkbench.compositions[0]
    const makeData = (vid: string, outId: string): WorkbenchData => ({
      ...sampleWorkbench,
      compositions: [{
        ...base,
        current_version_id: vid,
        versions: [{ ...base.versions[0], version_id: vid, content_digest: vid.repeat(16).slice(0, 64) }, base.versions[1]],
      }],
      outputs: [exportFor(outId, vid)],
    })
    const { container, rerender } = render(
      <WorkbenchProvider projectId="proj-persist" initialData={makeData("ver-2", "out-2")} defaultOpen>
        <WorkbenchPane />
      </WorkbenchProvider>,
    )
    fireEvent.click(screen.getByRole("button", { name: "workbench.timeline.expand" }))
    expect(await screen.findByRole("region", { name: "workbench.timeline.stripLabel" })).toBeTruthy()

    // AI finishes an edit and publishes ver-3 -> timeline must STAY expanded and show transient updated badge!
    rerender(
      <WorkbenchProvider
        projectId="proj-persist"
        initialData={{
          ...makeData("ver-3", "out-3"),
          compositions: [
            {
              ...base,
              current_version_id: "ver-3",
              versions: [
                { ...base.versions[0], version_id: "ver-3", version: 3, content_digest: "3".repeat(64) },
                base.versions[1],
              ],
            },
          ],
          active_jobs: [],
        }}
        defaultOpen
      >
        <WorkbenchPane />
      </WorkbenchProvider>,
    )
    expect(container.querySelector('[data-slot="rhythm-xray-strip"]')).toBeTruthy()
    expect(container.querySelector("video")?.getAttribute("src")).toBe("/out-3.mp4")
    expect(container.querySelector('[data-slot="workbench-updated-badge"]')).toBeTruthy()

    // While an AI job is active, the reference monitor lights up the live activity indicator.
    rerender(
      <WorkbenchProvider
        projectId="proj-persist"
        initialData={{
          ...makeData("ver-3", "out-3"),
          active_jobs: [
            {
              job_id: "job-1",
              kind: "music",
              status: "running",
              conversation_id: null,
              receipt_id: null,
              target_version_id: "ver-3",
              created_at: null,
            },
          ],
        }}
        defaultOpen
      >
        <WorkbenchPane />
      </WorkbenchProvider>,
    )
    expect(container.querySelector('[data-slot="workbench-live-activity"]')).toBeTruthy()
  })

  it("supports unified click-to-pin and drag-to-box annotation with inline note popover on the MP4 stage", async () => {
    const onCite = vi.fn<(mention: ChatMention, note?: string) => void>()
    const workbenchWithOutput: WorkbenchData = {
      ...sampleWorkbench,
      outputs: [
        {
          id: "out-1",
          type: "video",
          status: "completed",
          composition_id: "comp-1",
          composition_version_id: "ver-2",
          files: { video: "https://cdn.example.com/final.mp4" },
          created_at: "2026-11-27T12:00:00Z",
        },
      ],
    }
    const { container } = render(
      <WorkbenchProvider projectId="proj-1" initialData={workbenchWithOutput} defaultOpen onCiteMention={onCite}>
        <WorkbenchPane />
      </WorkbenchProvider>,
    )

    const video = container.querySelector("video")!
    Object.defineProperty(video, "videoWidth", { value: 1920, configurable: true })
    Object.defineProperty(video, "videoHeight", { value: 1080, configurable: true })
    Object.defineProperty(video, "currentTime", { value: 2.5, writable: true, configurable: true })
    video.pause = vi.fn()
    const overlay = container.querySelector<HTMLElement>("[data-no-viewer-gesture]")!
    vi.spyOn(overlay, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 640, 360))

    // Toggle annotate on -> shows inner viewfinder corners (no full-frame outline) and click (< 6px drag) to pin a point.
    fireEvent.click(screen.getByRole("button", { name: "workbench.player.live.annotate" }))
    expect(container.querySelector("[data-slot='viewfinder-corners']")).toBeTruthy()
    fireEvent.resize(window)
    fireEvent.pointerDown(overlay, { button: 0, pointerType: "mouse", pointerId: 1, clientX: 320, clientY: 180 })
    fireEvent.pointerUp(overlay, { button: 0, pointerType: "mouse", pointerId: 1, clientX: 322, clientY: 181 })

    const noteInput1 = screen.getByPlaceholderText("workbench.player.annotatePlaceholder")
    fireEvent.change(noteInput1, { target: { value: "把这里改亮一点" } })
    fireEvent.keyDown(noteInput1, { key: "Enter" })

    expect(onCite).toHaveBeenCalledTimes(1)
    expect(onCite).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: "output",
        id: "out-1",
        region: expect.objectContaining({
          coordinateSpace: "source_pixels",
          mediaTimeMs: 2500,
          sourceSize: { width: 1920, height: 1080 },
        }),
      }),
      "把这里改亮一点",
    )

    // Direct canvas drag (>= 6px) without clicking annotate first also opens the inline note popover.
    fireEvent.pointerDown(overlay, { button: 0, pointerType: "mouse", pointerId: 2, clientX: 160, clientY: 90 })
    fireEvent.pointerMove(overlay, { button: 0, pointerType: "mouse", pointerId: 2, clientX: 480, clientY: 270 })
    fireEvent.pointerUp(overlay, { button: 0, pointerType: "mouse", pointerId: 2, clientX: 480, clientY: 270 })

    const noteInput2 = screen.getByPlaceholderText("workbench.player.annotatePlaceholder")
    fireEvent.change(noteInput2, { target: { value: "字幕放大一号" } })
    fireEvent.click(screen.getByRole("button", { name: "workbench.player.annotateAddToChat" }))

    expect(onCite).toHaveBeenCalledTimes(2)
    expect(onCite).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: "output",
        id: "out-1",
        region: expect.objectContaining({
          coordinateSpace: "source_pixels",
          mediaTimeMs: 2500,
          sourceSize: { width: 1920, height: 1080 },
          sourceRect: { x: 480, y: 270, width: 960, height: 540 },
        }),
      }),
      "字幕放大一号",
    )
  })

  it("runs progressive 3+2 spotlight tour covering annotate, details expand, save template, script, and rhythm strip", async () => {
    window.localStorage.removeItem("repurposer-workbench-annotate-tour")
    window.localStorage.removeItem("repurposer-workbench-expanded-tour")
    const origMatchMedia = window.matchMedia
    window.matchMedia = vi.fn().mockReturnValue({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }) as unknown as typeof window.matchMedia
    try {
      const workbenchWithOutput: WorkbenchData = {
        ...sampleWorkbench,
        outputs: [
          {
            id: "out-tour-1",
            type: "video",
            status: "completed",
            composition_id: "comp-1",
            composition_version_id: "ver-2",
            files: { video: "https://cdn.example.com/final.mp4" },
            created_at: "2026-11-27T12:00:00Z",
          },
        ],
      }
      render(
        <AuthContext.Provider
          value={{
            user: { id: "u1", email: "a@b.com", name: "User" } as never,
            updateUser: vi.fn(),
            isAuthenticated: true,
            loginOpen: false,
            setLoginOpen: vi.fn(),
            requireAuth: vi.fn(),
            refreshAuth: vi.fn(),
          }}
        >
          <WorkbenchProvider projectId="proj-tour" initialData={workbenchWithOutput} defaultOpen>
            <WorkbenchPane />
          </WorkbenchProvider>
        </AuthContext.Provider>,
      )

      // Collapsed Step 1: Frame annotate
      expect(
        await screen.findByText("workbench.tour.annotateTitle", undefined, { timeout: 2500 }),
      ).toBeTruthy()
      fireEvent.click(screen.getByRole("button", { name: "tour.next" }))

      // Collapsed Step 2: Expand script & rhythm details
      expect(await screen.findByText("workbench.tour.detailsTitle")).toBeTruthy()
      fireEvent.click(screen.getByRole("button", { name: "tour.next" }))

      // Collapsed Step 3: Save as reusable template
      expect(await screen.findByText("workbench.tour.templateTitle")).toBeTruthy()
      fireEvent.click(screen.getByRole("button", { name: "workbench.tour.gotIt" }))

      expect(window.localStorage.getItem("repurposer-workbench-annotate-tour")).toBeTruthy()

      // Expanding the script & rhythm details for the first time triggers Expanded 2-step Tour.
      fireEvent.click(screen.getByRole("button", { name: "workbench.timeline.expand" }))
      expect(
        await screen.findByText("workbench.tour.expandedTitle", undefined, { timeout: 2500 }),
      ).toBeTruthy()
      fireEvent.click(screen.getByRole("button", { name: "tour.next" }))

      expect(await screen.findByText("workbench.tour.expandedRhythmTitle")).toBeTruthy()
      fireEvent.click(screen.getByRole("button", { name: "workbench.tour.gotIt" }))
      expect(window.localStorage.getItem("repurposer-workbench-expanded-tour")).toBeTruthy()
    } finally {
      window.matchMedia = origMatchMedia
      window.localStorage.removeItem("repurposer-workbench-annotate-tour")
      window.localStorage.removeItem("repurposer-workbench-expanded-tour")
    }
  })
})

describe("HTML version previews", () => {
  const versionId = "00000000-0000-4000-8000-000000000002"
  const compositionId = "00000000-0000-4000-8000-000000000001"
  const digest = "b".repeat(64)
  const manifest = {
    contract_version: 1 as const,
    mode: "preview_live" as const,
    entry: "index.html",
    provenance: { composition_id: compositionId, version_id: versionId, content_digest: digest, runtime_digest: "c".repeat(64) },
    output: { width: 320, height: 180, timebase: 90000, fps: { num: 30, den: 1 } },
    duration_frames: 90,
    assets: [{ path: "index.html", sha256: "d".repeat(64) }],
    scenes: [{ scene_id: "intro", start_frame: 0, end_frame: 90, heavy_3d: false, scene_digest: "e".repeat(64) }],
    audio_buses: ["voice", "music", "sfx", "foley"].map(bus => ({ bus, fx_chain: { version: 1, nodes: [] } })),
  }

  const bundlePath = `/api/v1/projects/proj-1/compositions/${versionId}/runtime-bundle`
  const proxyEntry = bundlePath + "/test-lease/index.html"

  function openPreview(
    duration = sampleWorkbench.compositions[0].versions[0].duration_seconds,
    outputs: WorkbenchOutput[] = [],
  ) {
    const composition = sampleWorkbench.compositions[0]
    const data: WorkbenchData = {
      ...sampleWorkbench,
      active_jobs: [],
      outputs,
      compositions: [{
        ...composition,
        composition_id: compositionId,
        current_version_id: versionId,
        versions: [
          { ...composition.versions[0], version_id: versionId, content_digest: digest, duration_seconds: duration },
          { ...composition.versions[1] },
        ],
      }],
    }
    vi.mocked(apiFetch).mockClear()
    const onCite = vi.fn()
    const viewer = (snapshot: WorkbenchData) => (
      <WorkbenchProvider projectId="proj-1" initialData={snapshot} onCiteMention={onCite}>
        <WorkbenchStateProbe />
        <AssistantText text={
          `[HTML draft](#workbench:version/${versionId}) · [Second draft](#workbench:version/ver-1) ` +
          `[Timed draft](#workbench:version/${versionId}?t=14) [Old export](#workbench:output/older) ` +
          "[Export](#workbench:output/newer) [Timed export](#workbench:output/newer?t=1.5)"
        } hydrated />
        <WorkbenchPane />
      </WorkbenchProvider>
    )
    const result = render(viewer(data))
    fireEvent.click(screen.getByRole("button", { name: "HTML draft" }))
    return { container: result.container, data, onCite, refresh: (snapshot: WorkbenchData) => result.rerender(viewer(snapshot)) }
  }

  it("seeks the live draft at the requested frame and switches exports in the very same tab", async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({
      entry_url: proxyEntry, opening_frame: 0, manifest: { ...manifest, duration_frames: 450 },
    }))
    const { container, data, refresh } = openPreview(15, [exportFor("older", "ver-1", compositionId)])
    const tab = screen.getByRole("tab", { name: "旗舰宣传片" })
    const iframe = await screen.findByTitle<HTMLIFrameElement>("workbench.player.live.title")
    await waitFor(() => expect(iframe.src).toBe("http://localhost:8000" + proxyEntry))
    const peer = iframe.contentWindow!
    const post = vi.spyOn(peer, "postMessage").mockImplementation(() => {})
    await act(async () => {
      window.dispatchEvent(new MessageEvent("message", {
        source: peer, origin: "null",
        data: { channel: "rookie-runtime-v1", type: "ready", version_id: versionId, content_digest: digest },
      }))
    })
    expect(screen.getByRole("slider", { name: "workbench.player.live.seek" }).hasAttribute("disabled")).toBe(false)
    fireEvent.click(screen.getByText("Timed draft"))
    expect(container.querySelector("iframe")).toBe(iframe)
    const probe = screen.getByTestId("wb-probe").dataset
    expect(probe.pinned).toBe("true")
    await waitFor(() => expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: "seek", frame: 420 }), "*"))
    expect(probe.output).toBe("")
    fireEvent.click(screen.getByText("Old export"))
    expect(container.querySelector("video")?.getAttribute("src")).toBe("/older.mp4")
    expect(probe.version).toBe("ver-1")
    refresh({ ...data, outputs: [exportFor("newer", versionId, compositionId), ...data.outputs] })
    expect(probe.output).toBe("older")
    expect(screen.getAllByRole("tab")).toEqual([tab])
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({ entry_url: proxyEntry, manifest }))
    fireEvent.click(screen.getByText("workbench.player.switchToDraft"))
    expect(probe.preferDraft).toBe("true")
    expect(probe.pinned).toBe("false")
    expect(probe.version).toBe(versionId)
    expect(screen.queryByText("workbench.player.newerDraftAvailable")).toBeNull()
    expect(await screen.findByTitle("workbench.player.live.title")).toBeTruthy()
    expect(container.querySelector("video")).toBeNull()
    fireEvent.click(screen.getByText("Timed export"))
    expect(probe.preferDraft).toBe("false")
    expect(container.querySelector("video")?.currentTime).toBe(1.5)
    expect(screen.getAllByRole("tab")).toEqual([tab])
  })

  it("keeps download and share actions in explicit live mode when the cut has an export", async () => {
    const outputs = [exportFor("newer", versionId, compositionId), exportFor("older", "ver-1", compositionId)]
    const { container, data, refresh } = openPreview(15, outputs)
    expect(container.querySelector("video")?.getAttribute("src")).toBe("/newer.mp4")
    fireEvent.click(screen.getByText("Old export"))
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({ entry_url: proxyEntry, manifest, opening_frame: 0 }))
    fireEvent.click(screen.getByText("workbench.player.switchToDraft"))
    const frame = await screen.findByTitle("workbench.player.live.title")
    refresh({ ...data })
    expect(container.querySelector("iframe")).toBe(frame)
    expect(container.querySelector("video")).toBeNull()
    expect(screen.getByRole("link", { name: "workbench.player.download" }).getAttribute("href")).toBe("/newer.mp4")
    expect(screen.getByRole("button", { name: "workbench.share.exportAction" })).toBeTruthy()
    expect(container.querySelector("[data-slot='output-audio-buses']")).toBeNull()
    expect(screen.getAllByRole("tab")).toHaveLength(1)
  })

  it("hides download and share on unexported live drafts and supports timecode and range citation", async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({
      entry_url: proxyEntry, opening_frame: 0, manifest: { ...manifest, duration_frames: 450 },
    }))
    const { onCite } = openPreview(15, [])
    const iframe = await screen.findByTitle<HTMLIFrameElement>("workbench.player.live.title")
    await waitFor(() => expect(iframe.src).toBe("http://localhost:8000" + proxyEntry))
    const peer = iframe.contentWindow!
    vi.spyOn(peer, "postMessage").mockImplementation((message: unknown) => {
      const cmd = message as { type?: string; request_id?: string; frame?: number }
      if (cmd?.type === "seek" && cmd.request_id) {
        window.dispatchEvent(new MessageEvent("message", {
          source: peer, origin: "null",
          data: {
            channel: "rookie-runtime-v1",
            type: "seeked",
            version_id: versionId,
            content_digest: digest,
            request_id: cmd.request_id,
            frame: cmd.frame,
          },
        }))
      }
    })
    await act(async () => {
      window.dispatchEvent(new MessageEvent("message", {
        source: peer, origin: "null",
        data: { channel: "rookie-runtime-v1", type: "ready", version_id: versionId, content_digest: digest },
      }))
    })

    // Unexported draft does not display misleading download or share buttons.
    expect(screen.queryByRole("link", { name: "workbench.player.download" })).toBeNull()
    expect(screen.queryByRole("button", { name: "workbench.share.exportAction" })).toBeNull()

    // Scrub to frame 60 (2s), cite exact timecode, then expand semantic timeline to select & annotate a range.
    const slider = screen.getByRole("slider", { name: "workbench.player.live.seek" })
    await waitFor(() => expect(slider.hasAttribute("disabled")).toBe(false))
    await act(async () => {
      fireEvent.change(slider, { target: { value: "60" } })
    })
    fireEvent.click(screen.getByRole("button", { name: "workbench.player.citeTime" }))
    expect(onCite).toHaveBeenCalledWith({
      type: "output",
      id: versionId,
      label: "旗舰宣传片 · 0:02",
    })

    // Live draft exposes symmetric mute control alongside expand & annotate.
    expect(screen.getByRole("button", { name: "workbench.player.mute" })).toBeTruthy()

    // Expand script & rhythm timeline and double-click a chapter to annotate directly into Composer.
    fireEvent.click(screen.getByRole("button", { name: "workbench.timeline.expand" }))
    expect(await screen.findByRole("region", { name: "workbench.timeline.stripLabel" })).toBeTruthy()
    fireEvent.doubleClick(await screen.findByTitle(/开场主张/))
    const noteInput = await screen.findByLabelText("workbench.timeline.notePlaceholder")
    fireEvent.change(noteInput, { target: { value: "这里节奏再紧凑一点" } })
    fireEvent.keyDown(noteInput, { key: "Enter" })
    expect(onCite).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: "output",
        id: versionId,
        quote: expect.stringMatching(/^\[time=/),
      }),
      "这里节奏再紧凑一点",
    )
  })

  it("upgrades a following draft to MP4, follows a new head, and preserves explicitly timed history", async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({ entry_url: proxyEntry, manifest }))
    const { container, data, refresh } = openPreview()
    const probe = screen.getByTestId("wb-probe").dataset
    const tab = screen.getByRole("tab", { name: "旗舰宣传片" })
    await screen.findByTitle("workbench.player.live.title")
    const exported = { ...data, outputs: [exportFor("newer", versionId, compositionId)] }
    refresh(exported)
    expect(container.querySelector("iframe")).toBeNull()
    expect(container.querySelector("video")?.getAttribute("src")).toBe("/newer.mp4")
    expect(probe.output).toBe("newer")
    const comp = data.compositions[0]
    const edited = { ...exported, compositions: [{
      ...comp, current_version_id: "ver-3",
      versions: [{ ...comp.versions[0], version_id: "ver-3", version: 3 }, ...comp.versions],
    }] }
    refresh(edited)
    expect(probe.version).toBe("ver-3")
    expect(probe.output).toBe("")
    expect(container.querySelector("video")).toBeNull()
    expect(screen.queryByRole("link", { name: "workbench.player.download" })).toBeNull()
    const delivered = { ...edited, outputs: [exportFor("latest", "ver-3", compositionId), ...edited.outputs] }
    refresh(delivered)
    expect(container.querySelector("video")?.getAttribute("src")).toBe("/latest.mp4")
    fireEvent.click(screen.getByText("Timed draft"))
    refresh({ ...delivered })
    expect(probe.version).toBe(versionId)
    expect(probe.pinned).toBe("true")
    expect(container.querySelector("video")?.currentTime).toBe(14)
    expect(screen.getAllByRole("tab")).toEqual([tab])
  })

  it("waits on an empty timeline and mounts playback when the first clip arrives", async () => {
    const { data, container, refresh } = openPreview(0)
    expect(await screen.findByText("workbench.player.emptyTimeline")).toBeTruthy()
    expect(apiFetch).not.toHaveBeenCalled()
    const composition = data.compositions[0]
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({ entry_url: proxyEntry, manifest }))
    refresh({ ...data, compositions: [{ ...composition, versions: [
      { ...composition.versions[0], duration_seconds: 3 }, composition.versions[1],
    ] }] })
    await waitFor(() => expect(container.querySelector("iframe")).toBeTruthy())
  })

  it("requests the selected live bundle with credentials and mounts the API origin immediately", async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({ entry_url: proxyEntry, manifest, audio_events: [] }))
    const { container } = openPreview()
    await waitFor(() => expect(container.querySelector("iframe")?.src).toBe("http://localhost:8000" + proxyEntry))
    const bundleCalls = vi.mocked(apiFetch).mock.calls.filter(([url]) => url === bundlePath)
    expect(bundleCalls).toHaveLength(1)
    expect(apiFetch).toHaveBeenCalledWith(bundlePath, expect.objectContaining({ method: "POST", credentials: "include" }))
  })

  it("removes the iframe if the selected digest or version disappears on refresh", async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({ entry_url: proxyEntry, manifest }))
    const { container, data, refresh } = openPreview()
    await waitFor(() => expect(container.querySelector("iframe")).toBeTruthy())
    const composition = data.compositions[0]
    const selected = composition.versions[0]
    refresh({ ...data, compositions: [{ ...composition, versions: [{ ...selected, content_digest: "" }, composition.versions[1]] }] })
    expect(await screen.findByText("workbench.player.loadError")).toBeTruthy()
    expect(container.querySelector("iframe")).toBeNull()
    refresh({ ...data, compositions: [{ ...composition, versions: [composition.versions[1]] }] })
    expect(await screen.findByText("workbench.player.emptyTitle")).toBeTruthy()
    expect(vi.mocked(apiFetch).mock.calls.filter(([url]) => url === bundlePath)).toHaveLength(1)
  })

  it("uses the listed digest and renderer when version capabilities change", async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({ entry_url: proxyEntry, manifest }))
    const { container, data, refresh } = openPreview()
    await waitFor(() => expect(container.querySelector("iframe")).toBeTruthy())
    const composition = data.compositions[0]
    const version = composition.versions[0]
    refresh({ ...data, compositions: [{ ...composition, versions: [{ ...version, content_digest: "" }] }] })
    expect(await screen.findByText("workbench.player.loadError")).toBeTruthy()
    expect(container.querySelector("iframe")).toBeNull()
    expect(vi.mocked(apiFetch).mock.calls.filter(([url]) => url === bundlePath)).toHaveLength(1)
  })

  it("keeps a failed live preview on the live path for retry", async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(new Response(null, { status: 503 }))
    const { container } = openPreview(15, [exportFor("older", "ver-1", compositionId)])
    expect(container.querySelector("video")).toBeNull()
    const retry = await screen.findByRole("button", { name: "workbench.player.retry" })
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({ entry_url: proxyEntry, manifest }))
    fireEvent.click(retry)
    await waitFor(() => expect(container.querySelector("iframe")?.src).toBe("http://localhost:8000" + proxyEntry))
    expect(vi.mocked(apiFetch).mock.calls.map(([url]) => url).filter((u) => !String(u).endsWith("/storyboard"))).toEqual([bundlePath, bundlePath])
  })



  it.each([
    ["foreign origin", { entry_url: "https://untrusted.example/index.html", manifest }],
    ["another version", { entry_url: proxyEntry, manifest: {
      ...manifest, provenance: { ...manifest.provenance, version_id: "00000000-0000-4000-8000-000000000007" },
    } }],
    ["another digest", { entry_url: proxyEntry, manifest: {
      ...manifest, provenance: { ...manifest.provenance, content_digest: "a".repeat(64) },
    } }],
  ] as const)("declines %s without mounting or falling back to a scrub", async (reason, preview) => {
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json(preview))
    const { container } = openPreview()
    await screen.findByText(reason === "foreign origin" ? "Invalid runtime bundle entry" : "workbench.player.loadError")
    expect(container.querySelector("iframe")).toBeNull()
    expect(apiFetch).toHaveBeenCalledTimes(1)
  })

  it("lands directly on WorkbenchHome for captured web_page screenshots and cites the underlying asset id", async () => {
    const onCite = vi.fn()
    const data: WorkbenchData = {
      ...sampleWorkbench,
      compositions: [],
      outputs: [],
      assets: [
        {
          id: "web-asset-1",
          type: "web_page",
          title: "Skillin",
          file_url: "https://cdn.example/skillin-hero.png",
          processing_status: "completed",
          meta: {
            capture_url: "https://getskillin.app/",
            captured_shots: [
              { id: "hero", label: "Hero", url: "https://cdn.example/skillin-hero.png" },
              { id: "reps", label: "5-Min Money Reps", url: "https://cdn.example/skillin-reps.png" },
            ],
          },
          created_at: "2026-12-15T00:00:00Z",
        },
      ],
    }

    function ToggleTrigger() {
      const { toggleWorkbench } = useWorkbench()
      return <button onClick={toggleWorkbench}>Toggle workbench</button>
    }

    render(
      <WorkbenchProvider
        projectId="proj-1"
        initialData={data}
        onCiteMention={onCite}
      >
        <ToggleTrigger />
        <WorkbenchPane />
      </WorkbenchProvider>,
    )

    // Clicking the header Workbench toggle opens WorkbenchHome directly (never auto-hijacks the first web_page screenshot).
    fireEvent.click(screen.getByText("Toggle workbench"))
    expect(screen.getByRole("heading", { name: "workbench.home.assets 2" })).toBeTruthy()
    expect(await screen.findByText("Skillin · Hero")).toBeTruthy()
    const secondShot = await screen.findByText("Skillin · 5-Min Money Reps")
    fireEvent.click(secondShot)

    const imgs = await screen.findAllByRole("img", { name: "Skillin · 5-Min Money Reps" })
    expect(imgs.some((img) => img.getAttribute("src") === "https://cdn.example/skillin-reps.png")).toBe(true)

    fireEvent.click(screen.getByRole("button", { name: "workbench.inspector.citeInChat" }))
    expect(onCite).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "asset",
        id: "web-asset-1",
        label: "Skillin · 5-Min Money Reps",
      }),
    )
  })

  it("opens style frames from WorkbenchHome as a dedicated PNG tab instead of the script", async () => {
    const data: WorkbenchData = {
      ...sampleWorkbench,
      compositions: [],
      outputs: [],
      assets: [],
      documents: [
        {
          kind: "director_script",
          id: "script-1",
          title: "Skillin Launch Script",
          content: "# Skillin Launch Script\n\nBody text.",
          frames: [
            {
              snapshot_id: "snap-frame-1",
              intent: "00:11 · Real rep card",
              at_seconds: 11,
              kind: "mockup",
              sources: [],
              digest: "a".repeat(64),
              input_digest: "b".repeat(64),
              width: 1080,
              height: 1920,
            },
          ],
        },
      ],
    }

    render(
      <WorkbenchProvider projectId="proj-1" initialData={data} defaultOpen>
        <WorkbenchStateProbe />
        <WorkbenchPane />
      </WorkbenchProvider>,
    )

    const frameBtn = await screen.findByText("00:11 · Real rep card")
    fireEvent.click(frameBtn)
    await waitFor(() => {
      expect(screen.getByTestId("wb-probe").getAttribute("data-artifact")).toBe("frame:snap-frame-1")
    })
    expect(screen.queryByText("Body text.")).toBeNull()
  })

  it("previews universal project file types (audio, PDF, JSON text, 3D model) cleanly from Home", async () => {
    const onCite = vi.fn()
    const data: WorkbenchData = {
      ...sampleWorkbench,
      compositions: [],
      outputs: [],
      assets: [
        {
          id: "audio-1",
          type: "audio",
          title: "greybox_30s.wav",
          file_url: "/greybox_30s.wav",
          processing_status: "completed",
          meta: { duration_seconds: 30 },
          created_at: "2026-12-25T00:00:00Z",
        },
        {
          id: "pdf-1",
          type: "transcript",
          title: "brand-brief.pdf",
          file_url: "https://cdn.example/brand-brief.pdf",
          processing_status: "completed",
          meta: { mime_type: "application/pdf" },
          created_at: "2026-12-25T00:00:00Z",
        },
        {
          id: "json-1",
          type: "transcript",
          title: "beat-plan.json",
          file_url: null,
          processing_status: "completed",
          meta: { content: '{"bpm":120,"mood":"warm"}' },
          created_at: "2026-12-25T00:00:00Z",
        },
        {
          id: "glb-1",
          type: "model_3d",
          title: "product-hero.glb",
          file_url: "https://cdn.example/product-hero.glb",
          processing_status: "completed",
          meta: { size_bytes: 2_621_440 },
          created_at: "2026-12-25T00:00:00Z",
        },
      ],
    }

    const { container } = render(
      <WorkbenchProvider projectId="files-1" initialData={data} defaultOpen onCiteMention={onCite}>
        <WorkbenchPane />
      </WorkbenchProvider>,
    )

    // All 4 universal file types appear in Home (no silent filtering).
    expect(screen.getByRole("heading", { name: "workbench.home.assets 4" })).toBeTruthy()

    // 1. Centered audio preview + timecode citation.
    fireEvent.click(screen.getByRole("button", { name: /greybox_30s\.wav/ }))
    const audioEl = container.querySelector("audio")!
    expect(audioEl.getAttribute("src")).toBe("/greybox_30s.wav")
    audioEl.currentTime = 8.5
    fireEvent.timeUpdate(audioEl)
    fireEvent.click(screen.getByRole("button", { name: "workbench.player.citeTime" }))
    expect(onCite).toHaveBeenCalledWith({
      type: "asset",
      id: "audio-1",
      label: "greybox_30s.wav · 0:08.5",
    })

    // 2. PDF inline iframe preview.
    fireEvent.click(screen.getByRole("button", { name: "workbench.newTab" }))
    fireEvent.click(screen.getByRole("button", { name: /brand-brief\.pdf/ }))
    const pdfFrame = within(screen.getByRole("tabpanel")).getByTitle<HTMLIFrameElement>("brand-brief.pdf")
    expect(pdfFrame.getAttribute("src")).toBe("https://cdn.example/brand-brief.pdf")

    // 3. Pretty-printed JSON text preview + cite.
    fireEvent.click(screen.getByRole("button", { name: "workbench.newTab" }))
    fireEvent.click(screen.getByRole("button", { name: /beat-plan\.json/ }))
    expect(screen.getByText(/"bpm": 120/)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "workbench.inspector.citeInChat" }))
    expect(onCite).toHaveBeenLastCalledWith({
      type: "asset",
      id: "json-1",
      label: "beat-plan.json",
    })

    // 4. 3D GLB centered file card with size meta + cite.
    fireEvent.click(screen.getByRole("button", { name: "workbench.newTab" }))
    fireEvent.click(screen.getByRole("button", { name: /product-hero\.glb/ }))
    expect(screen.getByText(/2\.5 MB/)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "workbench.inspector.citeInChat" }))
    expect(onCite).toHaveBeenLastCalledWith({
      type: "asset",
      id: "glb-1",
      label: "product-hero.glb",
    })
  })

  it("renders bidirectional Director Pins (① ② ③) synced with Composer across monitor, script, timeline, and dock", async () => {
    const onRemove = vi.fn()
    const onSubmit = vi.fn(() => true)

    const comp = sampleWorkbench.compositions[0]
    const data: WorkbenchData = {
      ...sampleWorkbench,
      compositions: [comp],
      outputs: [exportFor("out-2", "ver-2")],
    }

    function ComposerBridgeSeed() {
      const wb = useWorkbench()
      useEffect(() => {
        wb.registerRemoveMentionHandler?.(onRemove)
        wb.registerSubmitComposerHandler?.(onSubmit)
        wb.setComposerDraft?.(
          "@旗舰宣传片 · 240×120 (0:02.0, 240×120) 标题再大一号\n@旗舰宣传片 · 0:04–0:07 「金句」 鼓点顶起来",
          [
            {
              type: "output",
              id: "out-2",
              label: "旗舰宣传片 · 240×120",
              region: {
                coordinateSpace: "source_pixels",
                mediaTimeMs: 2000,
                normalizedRect: { x: 0.2, y: 0.25, width: 0.3, height: 0.2 },
                viewportRect: { x: 60, y: 80, width: 90, height: 60 },
                sourceRect: { x: 200, y: 200, width: 240, height: 120 },
                sourceSize: { width: 1080, height: 1920 },
              },
            },
            {
              type: "output",
              id: "out-2",
              label: "旗舰宣传片 · 0:04–0:07 「金句」",
              quote: "[time=0:04–0:07] 金句",
            },
          ],
        )
      }, [wb])
      return null
    }

    const { container } = render(
      <WorkbenchProvider projectId="pins-1" initialData={data} defaultOpen>
        <ComposerBridgeSeed />
        <WorkbenchPane />
      </WorkbenchProvider>,
    )

    // Quiet Director Pin Tray renders both queued pins with ① and ②
    const tray = await screen.findByText("workbench.pins.queuedCount:2")
    expect(tray).toBeTruthy()
    expect(container.querySelectorAll('[data-slot="director-pin-chip"]')).toHaveLength(2)

    // Clicking pin #1 seeks <video> to 2.0s and reveals the spatial ghost box on the monitor!
    const video = container.querySelector("video")!
    const pinChips = container.querySelectorAll<HTMLElement>('[data-slot="director-pin-chip"]')
    fireEvent.click(within(pinChips[0]).getAllByRole("button")[0])
    expect(video.currentTime).toBeCloseTo(2, 1)
    expect(container.querySelector('[data-slot="spatial-director-pin"]')).toBeTruthy()

    // Expand timeline -> both pins render directly along the Cinema Mastering Console horizon once storyboard loads!
    fireEvent.click(screen.getByRole("button", { name: "workbench.timeline.expand" }))
    await waitFor(() => {
      expect(container.querySelectorAll('[data-slot="timeline-director-pin"]')).toHaveLength(2)
    })

    // Unified full-width Studio Transport Spine replaces the upper MediaTransportBar (zero duplicate timecode/annotate controls, zero <video> remount).
    expect(container.querySelector('[data-slot="studio-transport-spine"]')).toBeTruthy()
    expect(container.querySelector("video")).toBe(video)
    expect(screen.getAllByRole("button", { name: "workbench.player.live.annotate" })).toHaveLength(1)
    expect(screen.getAllByRole("button", { name: "workbench.player.citeTime" })).toHaveLength(1)

    // Removing pin #2 forwards exact composerIndex=1 to MentionEditor!
    const removeButtons = screen.getAllByRole("button", { name: "workbench.pins.removePin" })
    expect(removeButtons).toHaveLength(2)
    fireEvent.click(removeButtons[1])
    expect(onRemove).toHaveBeenCalledWith(1)

    // Clicking "Send to Rookie" triggers Composer submission directly.
    fireEvent.click(screen.getByRole("button", { name: "workbench.pins.executeAll" }))
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  it("supports zero-unmount Instant A/B Hold-to-Compare (pointer & B hotkey) and interactive Split-Screen Wipe when a previous rendered cut exists", () => {
    const comp = sampleWorkbench.compositions[0]
    const data: WorkbenchData = {
      ...sampleWorkbench,
      compositions: [
        {
          ...comp,
          current_version_id: "ver-3",
          versions: [
            { ...comp.versions[0], version_id: "ver-3", version: 3, content_digest: "3".repeat(64) },
            { ...comp.versions[0], version_id: "ver-2", version: 2, content_digest: "2".repeat(64), is_head: false },
          ],
        },
      ],
      outputs: [exportFor("out-3", "ver-3"), exportFor("out-2", "ver-2")],
    }

    const { container } = render(
      <WorkbenchProvider projectId="ab-1" initialData={data} defaultOpen>
        <input aria-label="typing-box" />
        <WorkbenchPane />
      </WorkbenchProvider>,
    )

    const mainVideo = container.querySelector<HTMLVideoElement>("video:not([data-slot='ab-compare-video'])")!
    expect(mainVideo).toBeTruthy()
    // Zero idle bandwidth/DOM overhead: sibling previous-cut video stays unmounted until hovered or triggered.
    expect(container.querySelectorAll("video")).toHaveLength(1)

    // Hold button -> lazy-mounts sibling video, shows previous cut HUD, and swaps audio without remounting main <video>.
    const holdBtn = container.querySelector<HTMLButtonElement>('[data-slot="ab-hold-button"]')!
    fireEvent.pointerDown(holdBtn, { pointerId: 1, button: 0, pointerType: "mouse" })
    const prevVideo = container.querySelector<HTMLVideoElement>('video[data-slot="ab-compare-video"]')!
    expect(prevVideo).toBeTruthy()
    expect(prevVideo.getAttribute("src")).toContain("out-2.mp4")
    expect(container.querySelector('[data-slot="ab-compare-hud"]')).toBeTruthy()
    expect(mainVideo.muted).toBe(true)
    expect(prevVideo.muted).toBe(false)
    expect(container.querySelector("video:not([data-slot='ab-compare-video'])")).toBe(mainVideo)

    fireEvent.pointerUp(holdBtn, { pointerId: 1 })
    expect(container.querySelector('[data-slot="ab-compare-hud"]')).toBeNull()
    expect(mainVideo.muted).toBe(false)
    expect(prevVideo.muted).toBe(true)

    // Holding keyboard 'B' outside inputs activates A/B; typing 'b' inside an <input> does NOT!
    const input = screen.getByLabelText("typing-box")
    input.focus()
    fireEvent.keyDown(input, { key: "b" })
    expect(container.querySelector('[data-slot="ab-compare-hud"]')).toBeNull()

    input.blur()
    fireEvent.keyDown(window, { key: "b" })
    expect(container.querySelector('[data-slot="ab-compare-hud"]')).toBeTruthy()
    fireEvent.keyUp(window, { key: "b" })
    expect(container.querySelector('[data-slot="ab-compare-hud"]')).toBeNull()

    // Toggle Split-Screen Wipe -> shows interactive divider slider & updates clip-path via keyboard arrows.
    const splitBtn = container.querySelector<HTMLButtonElement>('[data-slot="ab-wipe-toggle"]')!
    fireEvent.click(splitBtn)
    expect(container.querySelector('[data-slot="ab-wipe-overlay"]')).toBeTruthy()
    const slider = screen.getByRole("slider", { name: "workbench.monitor.compareWipeHandle" })
    expect(slider.getAttribute("aria-valuenow")).toBe("50")
    fireEvent.keyDown(slider, { key: "ArrowRight" })
    expect(slider.getAttribute("aria-valuenow")).toBe("55")
    expect(prevVideo.style.clipPath).toBe("inset(0 45% 0 0)")

    // Escape exits Split-Screen Wipe cleanly without unmounting <video>.
    fireEvent.keyDown(window, { key: "Escape" })
    expect(container.querySelector('[data-slot="ab-wipe-overlay"]')).toBeNull()
    expect(container.querySelector("video:not([data-slot='ab-compare-video'])")).toBe(mainVideo)
  })

  it("keeps existing spatial pin ① visible while boxing ② and composes ① + ② on direct send", async () => {
    const onCiteAndSend = vi.fn(() => true)
    const comp = sampleWorkbench.compositions[0]
    const data: WorkbenchData = {
      ...sampleWorkbench,
      compositions: [comp],
      outputs: [exportFor("out-2", "ver-2")],
    }

    function ComposableSeed() {
      const wb = useWorkbench()
      useEffect(() => {
        wb.registerCiteAndSendHandler?.(onCiteAndSend)
        wb.setComposerDraft?.(
          "@旗舰宣传片 · 240×120 (0:02.0, 240×120) 换成金色",
          [
            {
              type: "output",
              id: "out-2",
              label: "旗舰宣传片 · 240×120",
              region: {
                coordinateSpace: "source_pixels",
                mediaTimeMs: 2000,
                normalizedRect: { x: 0.2, y: 0.2, width: 0.25, height: 0.2 },
                viewportRect: { x: 60, y: 60, width: 80, height: 60 },
                sourceRect: { x: 200, y: 200, width: 240, height: 120 },
                sourceSize: { width: 1080, height: 1920 },
              },
            },
          ],
        )
      }, [wb])
      return null
    }

    const { container } = render(
      <WorkbenchProvider projectId="compose-pins" initialData={data} defaultOpen>
        <ComposableSeed />
        <WorkbenchPane />
      </WorkbenchProvider>,
    )

    const video = container.querySelector("video")!
    Object.defineProperty(video, "videoWidth", { value: 1920, configurable: true })
    Object.defineProperty(video, "videoHeight", { value: 1080, configurable: true })
    Object.defineProperty(video, "currentTime", { value: 2.0, writable: true, configurable: true })
    fireEvent.timeUpdate(video)

    // Pin ① is visible on the frame with its note before starting box ②.
    const pinsContainer = container.querySelector('[data-slot="spatial-director-pins"]')!
    expect(pinsContainer).toBeTruthy()
    expect(pinsContainer.getAttribute("data-interactive")).toBe("true")
    expect(pinsContainer.textContent).toContain("换成金色")

    // Drag box ② on the video -> pin ① stays visible (non-interactive) instead of vanishing!
    const overlay = container.querySelector<HTMLElement>("[data-no-viewer-gesture]")!
    vi.spyOn(overlay, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 640, 360))
    fireEvent.pointerDown(overlay, { button: 0, pointerType: "mouse", pointerId: 3, clientX: 100, clientY: 200 })
    fireEvent.pointerMove(overlay, { button: 0, pointerType: "mouse", pointerId: 3, clientX: 500, clientY: 320 })
    fireEvent.pointerUp(overlay, { button: 0, pointerType: "mouse", pointerId: 3, clientX: 500, clientY: 320 })

    expect(container.querySelector('[data-slot="spatial-director-pins"]')?.getAttribute("data-interactive")).toBe("false")
    expect(container.querySelector('[data-slot="spatial-director-pin"][data-pin-index="1"]')).toBeTruthy()

    // Direct send on box ② invokes the composable citeAndSendMention handler (composing ① + ②).
    const input = screen.getByPlaceholderText("workbench.player.annotatePlaceholder")
    fireEvent.change(input, { target: { value: "换成水面" } })
    fireEvent.click(screen.getByRole("button", { name: "workbench.player.annotateSendDirect" }))

    expect(onCiteAndSend).toHaveBeenCalledTimes(1)
    expect(onCiteAndSend).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "output",
        id: "out-2",
        region: expect.objectContaining({ coordinateSpace: "source_pixels" }),
      }),
      "换成水面",
    )
  })
})
