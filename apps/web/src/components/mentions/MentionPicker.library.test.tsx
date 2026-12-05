// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { MentionPicker } from "./MentionPicker"
import { apiFetch } from "@/lib/api"

vi.mock("@/lib/api", () => ({ apiFetch: vi.fn() }))

beforeEach(() => vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} }))
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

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
