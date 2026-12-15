// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { I18nextProvider } from "react-i18next"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { ReactNode } from "react"
import { AuthProvider } from "@/components/AuthProvider"
import { createI18n } from "@/lib/i18n"
import { setAuth } from "@/lib/auth"
import { stageLandingCreate } from "@/lib/landingCreate"
import { fetchShowcaseDemo } from "@/lib/showcase"
import { Route as HomeRoute } from "@/routes/_app.home"
import { AssetsPage } from "@/routes/_app.assets"
import { ShowcasePage } from "@/routes/s.$slug"

const nav = vi.hoisted(() => ({ navigate: vi.fn(), pathname: "", state: {} }))
vi.mock("@tanstack/react-router", async (original) => ({
  ...await original<typeof import("@tanstack/react-router")>(),
  useNavigate: () => nav.navigate,
  useRouterState: () => ({ location: { pathname: nav.pathname } }),
  useLocation: () => ({ state: nav.state }),
}))
vi.mock("@/components/settings/AccountSettingsProvider", () => ({
  AccountSettingsProvider: ({ children }: { children: ReactNode }) => children,
}))
vi.mock("@/components/settings/settings-dialog-context", () => ({
  useSettingsDialog: () => ({ modalOpen: false }),
}))
vi.mock("@/components/composer/ComposerSnowOverlay", () => ({
  ComposerSnowOverlay: () => null,
}))
vi.mock("@/components/ui/tour", () => ({
  Tour: ({ open }: { open: boolean }) => open && <div role="dialog" aria-label="Composer tour" />,
}))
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
  title_zh: "月相变化", prompt: "Explain in this hand-drawn style: ", prompt_zh: "用这种手绘风格讲清楚：", featured: true,
}
const template = {
  ...row, id: "template", slug: "journey", title: "Journey", title_zh: "我的旅程",
  template_id: "journey-template", video_url: "/journey.mp4", poster_url: null,
  prompt: "Turn my uploaded photos and clips into a similar cut for ", prompt_zh: "用我上传的照片和素材剪一支同款，主题是：",
}
const topic = "为什么天空是蓝色的？"
const delivered = {
  id: "output", title: "Last delivery", video_url: "/original.mp4", poster_url: "/original.jpg",
  project_id: "old", project_title: "Launch", duration_seconds: 32, created_at: "2026-12-01T00:00:00Z",
}
const photo = {
  id: "photo", title: "Cover", type: "image", source_kind: "asset",
  project_title: "Launch", thumbnail_url: "/cover.png",
}
const requests = vi.fn(async (url: string, init?: RequestInit) => {
  const path = new URL(url).pathname
  if (path.endsWith("/auth/oauth/exchange")) {
    return Response.json({ token: "token", user: { id: "user", email: "user@example.test", name: null } })
  }
  if (path.endsWith("/showcase-demos/moon")) return Response.json(row)
  if (path.endsWith("/showcase-demos")) return Response.json({ items: [row, template] })
  if (path.endsWith("/projects") && init?.method === "POST") return Response.json({ id: "project" })
  if (path.endsWith("/assets/library")) return Response.json({ uploads: [], exports: [delivered], audio: [], skills: [] })
  if (path.endsWith("/library/materials")) return Response.json([photo])
  if (path.endsWith("/staging/upload-url")) return Response.json({ key: "temp", upload_url: "/put" })
  if (path.endsWith("/assets/from-staging")) return Response.json({ id: "document", type: "transcript" })
  if (path.endsWith("/assets/from-existing")) {
    const { source_id } = JSON.parse(String(init?.body))
    return Response.json({ id: `local-${source_id}`, type: source_id === "photo" ? "image" : "video",
      stream_url: `/project/${source_id}` })
  }
  if (path.endsWith("/assets/from-showcase")) {
    return Response.json({ id: "asset", type: "video", title: row.title, stream_url: "/project/moon.mp4" })
  }
  return Response.json({ items: [], models: [] })
})
const Home = HomeRoute.options.component!
const i18n = createI18n("en")
function tree(page: ReactNode, locale = i18n) {
  return <I18nextProvider i18n={locale}><AuthProvider>{page}</AuthProvider></I18nextProvider>
}

beforeEach(() => {
  nav.pathname = "/s/moon"
  nav.state = {}
  vi.stubGlobal("fetch", requests)
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  const observer = class { observe() {} disconnect() {} }
  vi.stubGlobal("ResizeObserver", observer)
  vi.stubGlobal("IntersectionObserver", observer)
  HTMLElement.prototype.scrollTo = vi.fn()
  Object.defineProperty(Range.prototype, "getBoundingClientRect", { configurable: true, value: () => new DOMRect() })
  document.execCommand = (_command, _ui, text) => {
    document.activeElement?.append(document.createTextNode(text ?? ""))
    return true
  }
})
afterEach(() => {
  cleanup()
  window.history.replaceState({}, "", "/")
  localStorage.clear()
  sessionStorage.clear()
  Reflect.deleteProperty(Range.prototype, "getBoundingClientRect")
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

function typeMention(editor: HTMLElement, text: string) {
  editor.focus()
  const node = document.createTextNode(text)
  editor.append(node)
  window.getSelection()!.collapse(node, text.length)
  fireEvent.input(editor)
}

it("takes a gallery export through Home, Attached and the first message alongside a staged file", async () => {
  nav.pathname = "/assets"
  setAuth("token", { id: "user", email: "user@example.test", name: null })
  const view = render(tree(<AssetsPage />))
  fireEvent.click(await screen.findByRole("button", { name: "Use in chat" }))
  expect(nav.navigate).toHaveBeenCalledWith({ to: "/home", state: {
    prefillAttachments: [expect.objectContaining({ sourceKind: "output", sourceId: "output" })],
  } })
  nav.state = nav.navigate.mock.calls[0][0].state
  nav.pathname = "/home"
  view.rerender(tree(<Home />))
  const editor = screen.getByRole("textbox")
  const chip = (await screen.findByTitle(delivered.title)).closest('[data-chip-kind="existing"]')!
  expect(chip.querySelector("img")?.getAttribute("src")).toBe(delivered.poster_url)
  expect(chip.textContent).toContain("0:32")
  expect(editor.textContent).toBe("")
  expect(document.activeElement).toBe(editor)
  expect(screen.queryByRole("dialog", { name: "Composer tour" })).toBeNull()
  typeMention(editor, "Reuse @")
  fireEvent.click(await screen.findByRole("tab", { name: /Attached/ }))
  fireEvent.click(screen.getByRole("option", { name: /Last delivery/ }))
  expect(editor.textContent?.trim()).toBe("Reuse @Last delivery")
  expect(requests.mock.calls.some(([url]) => url.endsWith("/from-existing"))).toBe(false)
  vi.stubGlobal("XMLHttpRequest", class {
    upload = {}
    status = 200
    onload?: () => void
    open() {}
    setRequestHeader() {}
    send() { this.onload?.() }
  })
  fireEvent.change(view.container.querySelector('input[type="file"]')!, {
    target: { files: [new File(["brief"], "brief.txt", { type: "text/plain" })] },
  })
  await waitFor(() => expect(document.querySelector('[data-upload-state="done"]')).toBeTruthy())
  fireEvent.keyDown(editor, { key: "Enter" })
  await waitFor(() => expect(nav.navigate).toHaveBeenLastCalledWith(expect.objectContaining({
    to: "/projects/$id",
    state: { firstMessage: expect.objectContaining({
      text: "Reuse @Last delivery",
      mentions: [{ type: "asset", id: "local-output", label: delivered.title }],
      attachments: [expect.objectContaining({ id: "document" }),
        expect.objectContaining({ id: "local-output", type: "video", url: "/project/output" })],
    }) },
  })))
  expect(requests).toHaveBeenCalledWith(expect.stringContaining("/projects/project/assets/from-existing"),
    expect.objectContaining({ method: "POST", body: JSON.stringify({ source_kind: "output", source_id: "output" }) }))
  expect(document.querySelector('[data-chip-kind="existing"]')).toBeNull()
})

it("adds a library pick to Home, deduplicates it and removes its inline pin with the attachment", async () => {
  nav.pathname = "/home"
  setAuth("token", { id: "user", email: "user@example.test", name: null })
  render(tree(<Home />))
  const editor = screen.getByRole("textbox")
  for (const text of ["Animate @", " @"]) {
    typeMention(editor, text)
    fireEvent.click(await screen.findByRole("tab", { name: /Library/ }))
    fireEvent.click(await screen.findByRole("option", { name: /Cover/ }))
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull())
  }
  expect(editor.textContent).toContain("@Cover")
  expect(document.querySelectorAll('[data-chip-kind="existing"]')).toHaveLength(1)
  expect(document.querySelector('[data-chip-kind="existing"] img')?.getAttribute("src")).toBe("/cover.png")
  fireEvent.click(screen.getByRole("button", { name: "Remove Cover" }))
  expect(editor.textContent?.trim()).toBe("Animate")
  expect(document.querySelector('[data-chip-kind="existing"]')).toBeNull()
  expect(requests.mock.calls.some(([url]) => url.endsWith("/from-existing"))).toBe(false)
})

it("counts distinct library attachments, local files and the reference pill against the same ten places", async () => {
  nav.pathname = "/home"
  const items = Array.from({ length: 9 }, (_, i) => ({
    sourceKind: "asset", sourceId: String(i), title: `Shot ${i}`, mediaKind: "video", previewUrl: "/scene.mp4",
  }))
  nav.state = { prefillAttachments: [...items, items[0]] }
  setAuth("token", { id: "user", email: "user@example.test", name: null })
  const view = render(tree(<Home />))
  fireEvent.click((await screen.findAllByRole("button", { name: "Make a similar video · Moon phases" }))[0])
  expect(document.querySelectorAll('[data-chip-kind="existing"]')).toHaveLength(9)
  expect(document.querySelector('[data-chip-kind="existing"] video')?.getAttribute("src")).toBe("/scene.mp4#t=0.001")
  expect(document.querySelector('[data-chip-kind="reference"]')).toBeTruthy()
  fireEvent.change(view.container.querySelector('input[type="file"]')!, {
    target: { files: [new File(["brief"], "brief.txt", { type: "text/plain" })] },
  })
  expect(requests.mock.calls.some(([url]) => url.endsWith("/staging/upload-url"))).toBe(false)
  expect(screen.queryByTitle("brief.txt")).toBeNull()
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
  const upload = document.querySelector('[data-tour="composer-assets"]')!
  expect(chip.classList.contains("composer-control")).toBe(true)
  expect(chip.parentElement).toBe(upload.parentElement)
  expect(chip.parentElement?.lastElementChild).toBe(chip)
  expect(chip.parentElement?.parentElement?.querySelector('[data-tour="composer-send"]')).toBeTruthy()
  expect(sessionStorage.getItem("repurposer:landing-create")).toBeNull()
  expect(screen.queryByRole("dialog", { name: "Composer tour" })).toBeNull()
  expect(screen.queryByText("Reference")).toBeNull()
  expect(label.className).toContain("truncate")
  expect(label.getAttribute("title")).toBe(row.title)
  expect(chip.querySelector("img")?.getAttribute("src")).toBe(row.poster_url)
  expect(requests.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0)
  const editor = screen.getByRole("textbox")
  expect(editor.textContent).toBe(row.prompt)
  expect(document.activeElement).toBe(editor)
  expect(window.getSelection()?.anchorNode).toBe(editor)
  expect(window.getSelection()?.anchorOffset).toBe(editor.childNodes.length)
  editor.append(topic)
  fireEvent.input(editor)
  fireEvent.keyDown(editor, { key: "Enter" })
  await waitFor(() => expect(nav.navigate).toHaveBeenLastCalledWith(expect.objectContaining({
    to: "/projects/$id",
    state: { firstMessage: expect.objectContaining({
      text: row.prompt + topic, attachments: [expect.objectContaining({ id: "asset", type: "video" })],
    }) },
  })))
  expect(requests).toHaveBeenCalledWith(expect.stringContaining("/projects/project/assets/from-showcase"),
    expect.objectContaining({ method: "POST", body: JSON.stringify({ slug: row.slug }) }))
  expect(document.querySelector("[data-chip-kind='reference']")).toBeNull()
})

it("prefills a home card and removes both the untouched prompt and the reference with ×", async () => {
  nav.pathname = "/home"
  setAuth("token", { id: "user", email: "user@example.test", name: null })
  render(tree(<Home />))
  fireEvent.click((await screen.findAllByRole("button", { name: "Make a similar video · Moon phases" }))[0])
  expect(screen.getByRole("dialog", { name: "Composer tour" })).toBeTruthy()
  expect(screen.getByRole("textbox").textContent).toBe(row.prompt)
  expect(document.querySelector("[data-chip-kind='reference']")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Remove Moon phases" }))
  expect(document.querySelector("[data-chip-kind='reference']")).toBeNull()
  const editor = screen.getByRole("textbox")
  expect(editor.textContent).toBe("")
  expect(screen.getByText(i18n.t("home.placeholderPrompts.0"))).toBeTruthy()
  editor.textContent = topic
  fireEvent.input(editor)
  fireEvent.keyDown(editor, { key: "Enter" })
  await waitFor(() => expect(nav.navigate).toHaveBeenCalledWith(expect.objectContaining({
    state: { firstMessage: expect.objectContaining({ text: topic, attachments: [] }) },
  })))
  expect(requests.mock.calls.some(([url]) => url.includes("/assets/from-showcase"))).toBe(false)
})

it("replaces only untouched localized prompts and keeps user edits across changes and removal", async () => {
  nav.pathname = "/home"
  setAuth("token", { id: "user", email: "user@example.test", name: null })
  render(tree(<Home />, createI18n("zh")))
  const card = (await screen.findAllByRole("button", { name: "拍同款 · 月相变化" }))[0]
  const useTemplate = screen.getAllByRole("button", { name: "套用模板 · 我的旅程" })[0]
  const editor = screen.getByRole("textbox")
  fireEvent.click(card)
  expect(editor.textContent).toBe(row.prompt_zh)
  fireEvent.click(useTemplate)
  expect(editor.textContent).toBe(template.prompt_zh)
  const pill = document.querySelector<HTMLElement>('[data-chip-kind="template"]')!
  expect(within(pill).getByText("模板")).toBeTruthy()
  expect(pill.querySelector("video")?.getAttribute("src")).toBe("/journey.mp4#t=0.001")
  editor.append("日本之旅")
  fireEvent.input(editor)
  fireEvent.click(card)
  expect(editor.textContent).toBe(template.prompt_zh + "日本之旅")
  fireEvent.click(screen.getByRole("button", { name: "移除 月相变化" }))
  expect(editor.textContent).toBe(template.prompt_zh + "日本之旅")
  expect(document.querySelector("[data-chip-kind]")).toBeNull()
  expect(requests.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false)
})

it("prefills starter prompt alongside an existing asset mention, swaps cleanly, and preserves the mention on removal", async () => {
  nav.pathname = "/home"
  nav.state = { prefillMention: { type: "asset", id: "asset", label: "My footage" } }
  setAuth("token", { id: "user", email: "user@example.test", name: null })
  render(tree(<Home />))
  const card = (await screen.findAllByRole("button", { name: "Make a similar video · Moon phases" }))[0]
  const useTemplate = screen.getAllByRole("button", { name: "Use template · Journey" })[0]
  const editor = screen.getByRole("textbox")
  const mention = within(editor).getByText("@My footage")
  fireEvent.click(card)
  expect(editor.contains(mention)).toBe(true)
  expect(editor.textContent).toBe(`@My footage ${row.prompt}`)
  fireEvent.click(useTemplate)
  expect(editor.contains(mention)).toBe(true)
  expect(editor.textContent).toBe(`@My footage ${template.prompt}`)
  fireEvent.click(screen.getByRole("button", { name: "Remove Journey" }))
  expect(editor.contains(mention)).toBe(true)
  expect(editor.textContent?.trim()).toBe("@My footage")
})

it("restores the ordinary placeholder and never sends a cleared reference as a prompt", async () => {
  nav.pathname = "/home"
  setAuth("token", { id: "user", email: "user@example.test", name: null })
  render(tree(<Home />))
  fireEvent.click((await screen.findAllByRole("button", { name: "Make a similar video · Moon phases" }))[0])
  const editor = screen.getByRole("textbox")
  editor.textContent = ""
  fireEvent.input(editor)
  expect(screen.getByText(i18n.t("home.placeholderPrompts.0"))).toBeTruthy()
  fireEvent.keyDown(editor, { key: "Enter" })
  expect(requests.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false)
  expect(screen.getByRole("button", { name: "Remove Moon phases" })).toBeTruthy()
})

it("finishes an OAuth callback on a public sample, then consumes the staged reference once on Home", async () => {
  nav.pathname = "/s/moon/"
  window.history.replaceState({}, "", "/s/moon/?oauth_code=example")
  stageLandingCreate({ referenceDemoSlug: row.slug })
  const view = render(tree(<div />))
  await waitFor(() => expect(nav.navigate).toHaveBeenCalledWith({ to: "/home" }))
  expect(requests).toHaveBeenCalledWith(expect.stringContaining("/auth/oauth/exchange"),
    expect.objectContaining({ method: "POST", body: JSON.stringify({ code: "example" }) }))
  expect(window.location.search).toBe("")
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull()
  nav.pathname = "/home"
  view.rerender(tree(<Home />))
  const composer = within(view.container.querySelector<HTMLElement>('[data-slot="home-composer"]')!)
  const title = await composer.findByTitle(row.title)
  const pill = title.closest<HTMLElement>('[data-chip-kind="reference"]')!
  expect(within(pill).getByRole("button", { name: "Remove Moon phases" })).toBeTruthy()
  const editor = composer.getByRole("textbox")
  expect(editor.textContent).toBe(row.prompt)
  expect(document.activeElement).toBe(editor)
  expect(screen.queryByRole("dialog", { name: "Composer tour" })).toBeNull()
  expect(sessionStorage.getItem("repurposer:landing-create")).toBeNull()
  expect(requests.mock.calls.filter(([url]) => url.endsWith("/showcase-demos/moon"))).toHaveLength(1)
  expect(requests.mock.calls.some(([url]) => url.endsWith("/projects"))).toBe(false)
})

it("keeps public video links accessible without a login dialog", () => {
  nav.pathname = "/v/public-video"
  render(tree(<div />))
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull()
  expect(nav.navigate).not.toHaveBeenCalled()
})
