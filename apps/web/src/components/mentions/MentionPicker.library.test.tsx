// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { createRef } from "react"
import { ThreadComposer } from "@/components/chat/ThreadComposer"
import type { MentionEditorHandle } from "./MentionEditor"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { MentionPicker } from "./MentionPicker"
import { apiFetch } from "@/lib/api"

vi.mock("@/lib/api", () => ({ apiFetch: vi.fn() }))
vi.mock("@/components/composer/ComposerSnowOverlay", () => ({ ComposerSnowOverlay: () => null }))

beforeEach(() => vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} }))
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
  Reflect.deleteProperty(Range.prototype, "getBoundingClientRect")
})

it("groups identically named assets and selects the permanent identity by keyboard", async () => {
  vi.mocked(apiFetch).mockResolvedValue(Response.json([{ id: "library-id", type: "image", title: "cover.png" }]))
  const select = vi.fn()
  render(<MentionPicker query="cover" position={{ left: 20, top: 80, bottom: 100 }}
    context={{ assets: [{ id: "project-id", name: "cover.png", kind: "image" }] }}
    onSelect={select} onClose={vi.fn()} />)
  expect(await screen.findByText("My library")).toBeTruthy()
  expect(screen.getByText("Project materials")).toBeTruthy()
  expect(within(screen.getByRole("listbox")).getAllByRole("option")).toHaveLength(2)
  expect(fireEvent.keyDown(window, { key: "Enter", isComposing: true })).toBe(true)
  expect(fireEvent.keyDown(window, { key: "ArrowDown", keyCode: 229 })).toBe(true)
  expect(select).not.toHaveBeenCalled()
  fireEvent.keyDown(window, { key: "ArrowDown" })
  fireEvent.keyDown(window, { key: "Enter" })
  expect(select).toHaveBeenCalledWith({ type: "asset", id: "library-id", label: "cover.png" })
})

it("keeps the panel size through library loading, scoped searches and an empty result", async () => {
  let finish!: (response: Response) => void
  vi.mocked(apiFetch).mockReturnValue(new Promise<Response>(resolve => { finish = resolve }))
  render(<MentionPicker query="" position={{ left: 20, top: 80, bottom: 100 }}
    context={{ files: [{ name: "scene.mp4", kind: "video" }] }}
    onSelect={vi.fn()} onClose={vi.fn()} />)
  const list = screen.getByRole("listbox")
  const panel = list.closest<HTMLElement>(".mention-menu")!
  expect(panel.style.height).toBe("300px")
  expect(screen.getByRole("status").getAttribute("aria-busy")).toBe("true")
  expect(within(list).getByRole("option", { name: /scene.mp4/ })).toBeTruthy()
  fireEvent.click(screen.getByRole("tab", { name: /Library/ }))
  expect(within(list).queryByRole("option")).toBeNull()
  await act(async () => finish(Response.json([{ id: "sky", title: "sky.jpg", type: "image" }])))
  expect(within(list).getByRole("option", { name: /sky.jpg/ })).toBeTruthy()
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "video" } })
  expect(screen.getByText("No matches")).toBeTruthy()
  expect(panel.style.height).toBe("300px")
  fireEvent.click(screen.getByRole("tab", { name: /Attached/ }))
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "sky" } })
  expect(screen.getByText("No matches")).toBeTruthy()
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "sce" } })
  expect(within(list).getByRole("option", { name: /scene.mp4/ })).toBeTruthy()
})

const exported = {
  id: "old-output", type: "video", title: "Final cut", source_kind: "output",
  thumbnail_url: "/poster.jpg", preview_url: "/film.mp4", project_title: "Summer", duration_seconds: 21,
}

it("lists an attached export once in All while keeping a different export with the same name", async () => {
  vi.mocked(apiFetch).mockResolvedValue(Response.json([exported, { ...exported, id: "other", project_title: "Winter" }]))
  render(<MentionPicker query="" position={{ left: 20, top: 80, bottom: 100 }}
    context={{ files: [{ id: "existing:output:old-output", name: "Final cut", kind: "video" }] }}
    onSelect={vi.fn()} onClose={vi.fn()} />)
  expect(await screen.findByText("Winter")).toBeTruthy()
  expect(within(screen.getByRole("listbox")).getAllByRole("option")).toHaveLength(2)
  expect(screen.queryByText("Summer")).toBeNull()
  fireEvent.click(screen.getByRole("tab", { name: /Library/ }))
  expect(screen.getByText("Summer")).toBeTruthy()
})

it("searches by project, shows a thumbnail and resolves a library pick before inserting the chip", async () => {
  vi.mocked(apiFetch).mockResolvedValue(Response.json([exported, { ...exported, id: "other", project_title: "Winter" }]))
  const select = vi.fn()
  const onPickLibrary = vi.fn(async () => "mounted-id")
  render(<MentionPicker query="summer" position={{ left: 20, top: 80, bottom: 100 }}
    context={{ assets: [], onPickLibrary }} onSelect={select} onClose={vi.fn()} />)
  const option = await screen.findByRole("option", { name: /Summer/ })
  expect(screen.queryByText("Winter")).toBeNull()
  expect(within(option).getByText("Summer")).toBeTruthy()
  expect(option.querySelector("img")?.getAttribute("src")).toBe("/poster.jpg")
  expect(option.querySelector("img")?.className).toContain("size-5")
  fireEvent.keyDown(window, { key: "Enter" })
  await waitFor(() => expect(select).toHaveBeenCalledWith({ type: "asset", id: "mounted-id", label: "Final cut" }))
  expect(onPickLibrary).toHaveBeenCalledWith({
    sourceKind: "output", sourceId: "old-output", title: "Final cut", mediaKind: "video",
    previewUrl: "/film.mp4", posterUrl: "/poster.jpg", durationSeconds: 21,
  })
})

it("mounts a cross-project video in ThreadComposer and sends only its new Asset identity", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  Object.defineProperty(Range.prototype, "getBoundingClientRect", { configurable: true, value: () => new DOMRect() })
  vi.mocked(apiFetch).mockImplementation(async path => {
    if (path.endsWith("/chat/references")) return Response.json({ assets: [], outputs: [] })
    if (path.endsWith("/library/materials")) return Response.json([exported])
    if (path.endsWith("/assets/from-existing")) return Response.json({ id: "local", title: "Final cut", type: "video" })
    return Response.json([])
  })
  const send = vi.fn(async () => true)
  render(<ThreadComposer projectId="current" editorRef={createRef<MentionEditorHandle>()} conversationId={null}
    chatBusy={false} canStop={false} empty={false} handleStop={vi.fn()} chatOutputs={[]} send={send}
    selection={{ catalog: null, model: null, selectModel: vi.fn(), mediaModels: null, selectMediaModel: vi.fn() }} reasoningEffort="high" setReasoningEffort={vi.fn()} />)
  const editor = screen.getByRole("textbox")
  editor.focus()
  editor.textContent = "Use @"
  window.getSelection()!.collapse(editor.firstChild!, 5)
  fireEvent.input(editor)
  fireEvent.click(await screen.findByRole("option", { name: /Final cut/ }))
  expect((await within(editor).findByText("Final cut")).closest("[data-mention-id]")?.getAttribute("data-mention-id")).toBe("local")
  expect(within(editor).getByText("0:21")).toBeTruthy()
  expect(apiFetch).toHaveBeenCalledWith("/api/v1/projects/current/assets/from-existing", {
    method: "POST", body: { source_kind: "output", source_id: "old-output" },
  })
  fireEvent.keyDown(editor, { key: "Enter" })
  await waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({
    mentions: [{ type: "asset", id: "local", label: "Final cut" }],
  })))
})
