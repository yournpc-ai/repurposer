// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { I18nextProvider } from "react-i18next"
import { afterEach, expect, it, vi } from "vitest"

import { setAuth, clearAuth } from "@/lib/auth"
import { streamChat } from "@/lib/chat-stream"
import { createI18n } from "@/lib/i18n"
import { useStagingUploads } from "@/lib/stagingUploads"
import { Route } from "@/routes/_app.home"

const { navigate } = vi.hoisted(() => ({ navigate: vi.fn() }))
vi.mock("@tanstack/react-router", async (original) => ({
  ...await original<typeof import("@tanstack/react-router")>(),
  useNavigate: () => navigate,
  useLocation: () => ({ state: { prefillSkillVersionId: "private-version" } }),
}))
vi.mock("@/lib/auth-context", () => ({
  useAuth: () => ({ requireAuth: (action: () => Promise<void>) => action() }),
}))
vi.mock("@/lib/stagingUploads", () => ({ useStagingUploads: vi.fn() }))
vi.mock("@/components/home/DemoGallery", () => ({ DemoGallery: () => null }))
vi.mock("@/components/home/HomeComposer", () => ({ HomeComposer: () => null }))

afterEach(() => {
  cleanup()
  clearAuth()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it("opens the owner's saved composition from the library and attaches mixed slots to a new project", async () => {
  const reference = { kind: "external", skill_version_id: "private-version" }
  const video = new File(["video"], "intro.mp4", { type: "video/mp4" })
  const image = new File(["image"], "poster.png", { type: "image/png" })
  const addFiles = vi.fn()
  vi.mocked(useStagingUploads).mockReturnValue({
    staged: [image, video].map(file => ({
      localId: file.name, file, key: "staged/" + file.name, status: "done", progress: 1,
    })),
    addFiles, retryStaged: vi.fn(), clearStaged: vi.fn(), removeStaged: vi.fn(),
  })
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  const request = vi.fn(async (url: string, init: RequestInit) => {
    switch (new URL(url).pathname) {
      case "/api/v1/chat/skills":
        return Response.json({ items: [{ reference, capabilities: ["composition_template_v1"] }] })
      case "/api/v1/skills/private-version/slot-preview":
        return Response.json({
          name: "Private launch film", style_preset: null, video_spec: { fonts: [] },
          slots: [
            { code: "[01]", kind: "video", label_en: "Intro [01]" },
            { code: "[02]", kind: "image", label_en: "Poster" },
            { code: "[03]", kind: "text", label_en: "Title" },
          ],
        })
      case "/api/v1/projects":
        return Response.json({ id: "new-project" })
      case "/api/v1/projects/new-project/assets/from-staging": {
        const { type, key, title } = JSON.parse(String(init.body))
        expect(key).toBe("staged/" + title)
        return Response.json({ id: "attached-" + type, type, title })
      }
      default:
        throw new Error("Unexpected request to " + url)
    }
  })
  vi.stubGlobal("fetch", request)
  const Home = Route.options.component!
  render(<I18nextProvider i18n={createI18n("en")}><Home /></I18nextProvider>)
  const intro = await screen.findByLabelText("Intro [01]")
  const poster = screen.getByLabelText("[02] Poster")
  expect(intro.getAttribute("accept")).toContain("video/mp4")
  expect(poster.getAttribute("accept")).toContain("image/png")
  fireEvent.change(intro, { target: { files: [video] } })
  fireEvent.change(poster, { target: { files: [image] } })
  fireEvent.change(screen.getByLabelText("[03] Title"), { target: { value: "Our launch" } })
  expect(addFiles.mock.calls).toEqual([[[video]], [[image]]])
  fireEvent.submit(intro.closest("form")!)
  await waitFor(() => expect(navigate).toHaveBeenCalledWith(expect.objectContaining({
    to: "/projects/$id", params: { id: "new-project" },
    state: { firstMessage: expect.objectContaining({
      skill: reference, attachments: [],
      templateSlots: { "[01]": { asset_id: "attached-video" }, "[02]": { asset_id: "attached-image" }, "[03]": { text: "Our launch" } },
    }) },
  })))
})

it("delivers the server's slot number and minimum duration to chat when the upload is too short", async () => {
  setAuth("test-token", { id: "owner", email: "owner@example.test", name: null })
  const detail = "Slot [01] requires a video of at least 3.25 seconds."
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ detail }, { status: 422 })))
  await expect(streamChat({
    project_id: "new-project", first_message: true, message: "Apply template",
    skill: { kind: "external", skill_version_id: "private-version" },
    template_slots: { "[01]": { asset_id: "short-clip" } },
  }, { signal: new AbortController().signal })).rejects.toMatchObject({ name: "StreamTurnError", message: detail })
})
