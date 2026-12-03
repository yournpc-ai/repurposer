// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { MentionPicker } from "./MentionPicker"
import { apiFetch } from "@/lib/api"

vi.mock("@/lib/api", () => ({ apiFetch: vi.fn() }))

it("groups identically named assets and selects the permanent identity by keyboard", async () => {
  vi.mocked(apiFetch).mockResolvedValue(Response.json([{ id: "library-id", type: "image", title: "cover.png" }]))
  const select = vi.fn()
  render(<MentionPicker query="cover" position={{ left: 20, top: 80, bottom: 100 }}
    context={{ assets: [{ id: "project-id", name: "cover.png", kind: "image" }] }}
    onSelect={select} onClose={vi.fn()} />)
  expect(await screen.findByText("My library · reusable across chats")).toBeTruthy()
  expect(screen.getByText("Project materials")).toBeTruthy()
  expect(screen.getAllByRole("button")).toHaveLength(2)
  fireEvent.keyDown(window, { key: "ArrowDown" })
  fireEvent.keyDown(window, { key: "Enter" })
  expect(select).toHaveBeenCalledWith({ type: "asset", id: "library-id", label: "cover.png" })
})
