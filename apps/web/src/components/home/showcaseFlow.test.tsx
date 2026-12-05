// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { I18nextProvider } from "react-i18next"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { ReactNode } from "react"
import { AuthProvider } from "@/components/AuthProvider"
import { createI18n } from "@/lib/i18n"
import { setAuth } from "@/lib/auth"
import { fetchShowcaseDemo } from "@/lib/showcase"
import { Route as HomeRoute } from "@/routes/_app.home"
import { ShowcasePage } from "@/routes/s.$slug"

const nav = vi.hoisted(() => ({ navigate: vi.fn(), pathname: "" }))
vi.mock("@tanstack/react-router", async (original) => ({
  ...await original<typeof import("@tanstack/react-router")>(),
  useNavigate: () => nav.navigate,
  useRouterState: () => ({ location: { pathname: nav.pathname } }),
  useLocation: () => ({ state: {} }),
}))
vi.mock("@/components/settings/AccountSettingsProvider", () => ({
  AccountSettingsProvider: ({ children }: { children: ReactNode }) => children,
}))
vi.mock("@/components/settings/settings-dialog-context", () => ({
  useSettingsDialog: () => ({ modalOpen: false }),
}))
vi.mock("@/components/ui/tour", () => ({ Tour: () => null }))
vi.mock("@/components/LoginDialog", () => ({
  LoginDialog: ({ open, onSuccess, onOpenChange }: {
    open: boolean; onSuccess: () => void; onOpenChange: (open: boolean) => void
  }) => open && <button onClick={() => {
    setAuth("token", { id: "user", email: "user@example.test", name: null })
    onOpenChange(false)
    onSuccess()
  }}>Sign in</button>,
}))

const row = {
  id: "demo", slug: "moon", section: "concepts", category: "explainers", aspect: "16:9",
  title: "Moon phases", style_tag: "Hand-drawn", video_url: "/moon.mp4", poster_url: "/moon.webp",
  prompt: "Old style description", featured: true,
}
const topic = "为什么天空是蓝色的？"
const requests = vi.fn(async (url: string, init?: RequestInit) => {
  const path = new URL(url).pathname
  if (path.endsWith("/showcase-demos/moon")) return Response.json(row)
  if (path.endsWith("/showcase-demos")) return Response.json({ items: [row] })
  if (path.endsWith("/projects") && init?.method === "POST") return Response.json({ id: "project" })
  if (path.endsWith("/assets/from-showcase")) {
    return Response.json({ id: "asset", type: "video", title: row.title, stream_url: "/project/moon.mp4" })
  }
  return Response.json({ items: [], models: [] })
})
const Home = HomeRoute.options.component!
const i18n = createI18n("en")
function tree(page: ReactNode) {
  return <I18nextProvider i18n={i18n}><AuthProvider>{page}</AuthProvider></I18nextProvider>
}

beforeEach(() => {
  nav.pathname = "/s/moon"
  vi.stubGlobal("fetch", requests)
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  const observer = class { observe() {} disconnect() {} }
  vi.stubGlobal("ResizeObserver", observer)
  vi.stubGlobal("IntersectionObserver", observer)
  HTMLElement.prototype.scrollTo = vi.fn()
  document.execCommand = (_command, _ui, text) => {
    document.activeElement?.append(document.createTextNode(text ?? ""))
    return true
  }
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  sessionStorage.clear()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it("plays publicly without an input, returns from login to home with a clean truncated reference chip, and attaches it only on send", async () => {
  const demo = await fetchShowcaseDemo("moon")
  const view = render(tree(<ShowcasePage demo={demo!} />))
  const video = screen.getByLabelText("Moon phases") as HTMLVideoElement
  expect(video.controls && video.getAttribute("src") === row.video_url).toBe(true)
  expect(screen.queryByRole("textbox")).toBeNull()
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull()
  expect(screen.getByRole("button", { name: "Copy link" })).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Make a similar video" }))
  expect(sessionStorage.getItem("repurposer:landing-create")).toContain('"referenceDemoSlug":"moon"')
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }))
  expect(nav.navigate).toHaveBeenCalledWith({ to: "/home" })
  nav.pathname = "/home"
  view.rerender(tree(<Home />))
  const label = await screen.findByText(row.title)
  const chip = label.closest("[data-chip-kind='reference']") as HTMLElement
  expect(chip).toBeTruthy()
  expect(screen.queryByText("Reference")).toBeNull()
  expect(label.className).toContain("truncate")
  expect(label.getAttribute("title")).toBe(row.title)
  expect(chip.querySelector("img")?.getAttribute("src")).toBe(row.poster_url)
  expect(requests.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0)
  const editor = screen.getByRole("textbox")
  editor.textContent = topic
  fireEvent.input(editor)
  fireEvent.keyDown(editor, { key: "Enter" })
  await waitFor(() => expect(nav.navigate).toHaveBeenLastCalledWith(expect.objectContaining({
    to: "/projects/$id",
    state: { firstMessage: expect.objectContaining({
      text: topic, attachments: [expect.objectContaining({ id: "asset", type: "video" })],
    }) },
  })))
  expect(requests).toHaveBeenCalledWith(expect.stringContaining("/projects/project/assets/from-showcase"),
    expect.objectContaining({ method: "POST", body: JSON.stringify({ slug: row.slug }) }))
  expect(document.querySelector("[data-chip-kind='reference']")).toBeNull()
})

it("selects an ordinary home card without inserting style text and removes all reference state with ×", async () => {
  nav.pathname = "/home"
  setAuth("token", { id: "user", email: "user@example.test", name: null })
  render(tree(<Home />))
  fireEvent.click((await screen.findAllByRole("button", { name: "Make a similar video · Moon phases" }))[0])
  expect(screen.getByRole("textbox").textContent).toBe("")
  expect(document.querySelector("[data-chip-kind='reference']")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Remove Moon phases" }))
  expect(document.querySelector("[data-chip-kind='reference']")).toBeNull()
  const editor = screen.getByRole("textbox")
  editor.textContent = topic
  fireEvent.input(editor)
  fireEvent.keyDown(editor, { key: "Enter" })
  await waitFor(() => expect(nav.navigate).toHaveBeenCalledWith(expect.objectContaining({
    state: { firstMessage: expect.objectContaining({ text: topic, attachments: [] }) },
  })))
  expect(requests.mock.calls.some(([url]) => url.includes("/assets/from-showcase"))).toBe(false)
})
