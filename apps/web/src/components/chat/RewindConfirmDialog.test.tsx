// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { I18nextProvider } from "react-i18next"
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest"

import { WorkbenchProvider, useWorkbench } from "@/components/workbench/WorkbenchContext"
import { createI18n } from "@/lib/i18n"
import { CONVERSATIONS_CHANGED_EVENT, type WorkbenchData } from "@/lib/workbench"
import { ThreadScreen } from "./ThreadScreen"
import type { Turn } from "./store/threadReducer"

vi.mock("@/components/settings/settings-dialog-context", () => ({
  useSettingsDialog: () => ({ openCreditTopup: vi.fn() }),
}))
vi.mock("@/components/composer/ComposerSnowOverlay", () => ({ ComposerSnowOverlay: () => null }))

const oldDoc = { kind: "director_script" as const, id: "old", title: "第一稿", content: "片头" }
const newDoc = { ...oldDoc, id: "new", title: "字幕改版", content: "修改后的字幕" }
const workbench: WorkbenchData = {
  project: { id: "project", title: "宣传片", status: "active", language: "zh", updated_at: null },
  compositions: [], outputs: [], assets: [], active_jobs: [], skills: [], documents: [newDoc, oldDoc],
}
const history: Turn[] = [oldDoc, newDoc].map((block, index) => ({
  turn_id: block.id, run_id: block.id, seq: index + 1, status: "completed",
  user: { at: 1, text: index ? "修改字幕" : "创作宣传片" },
  delivery: { blocks: [{ message_id: block.id, block }], outputs: [], candidates: [] },
}))
const preview = {
  can_rewind: true, blocked_reason: null, retracted_turns: 1, has_billed_artifacts: true,
  compositions: [
    { composition_id: "a", name: "主片", current_version: 15, target_version: 12,
      current_clip_count: 85, target_clip_count: 72, edit_count: 3 },
    { composition_id: "b", name: "预告片", current_version: 2, target_version: 1,
      current_clip_count: 1, target_clip_count: 0, edit_count: 1 },
  ],
  documents: [{ id: "new", title: "字幕改版", frame_count: 2 }],
}

function WorkbenchProbe() {
  const { openWorkbench, activeArtifactKey, documentIds } = useWorkbench()
  return (
    <>
      <button onClick={() => openWorkbench({ tab: "document", documentId: "new" })}>打开改稿</button>
      <span data-testid="tab">{activeArtifactKey ?? "home"}</span>
      <span data-testid="docs">{[...(documentIds ?? [])].join(",")}</span>
    </>
  )
}

const path = "/api/v1/chat/conversations/chat"
const rewindPath = path + "/turns/new/rewind"

function mount(loadPreview: () => Promise<Response>, turns = history) {
  let confirmed = false
  const projectChanged = vi.fn()
  const sidebar = vi.fn()
  window.addEventListener(CONVERSATIONS_CHANGED_EVENT, sidebar)
  onTestFinished(() => window.removeEventListener(CONVERSATIONS_CHANGED_EVENT, sidebar))
  const documents = workbench.documents!.filter(doc => turns.some(turn => turn.turn_id === doc.id))
  const requests = vi.fn(async (url: string, init: RequestInit) => {
    const route = new URL(url).pathname
    if (route === path) return Response.json({ turns: confirmed ? turns.slice(0, -1) : turns })
    if (route === rewindPath + "-preview") return loadPreview()
    if (route === rewindPath && init.method === "POST") {
      confirmed = true
      return Response.json({
        restored_user_text: "原文\n修改字幕", retracted_turn_count: 1, retracted_document_ids: ["new"],
        reverted_compositions: [],
      })
    }
    if (route.endsWith("/workbench")) return Response.json({
      ...workbench, documents: confirmed ? documents.filter(doc => doc.id !== "new") : documents,
    })
    if (route.endsWith("/references")) return Response.json({ outputs: [], assets: [] })
    return Response.json([])
  })
  vi.stubGlobal("fetch", requests)
  render(
    <I18nextProvider i18n={createI18n("zh")}>
      <WorkbenchProvider projectId="project" initialData={{ ...workbench, documents }}>
        <ThreadScreen projectId="project" conversationId="chat" onProjectChanged={projectChanged} />
        <WorkbenchProbe />
      </WorkbenchProvider>
    </I18nextProvider>,
  )
  return { requests, projectChanged, sidebar }
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} })
  HTMLElement.prototype.scrollTo = vi.fn()
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  document.execCommand = (_command, _ui, text) => {
    document.activeElement?.append(document.createTextNode(text ?? ""))
    return true
  }
})
afterEach(() => {
  cleanup()
  sessionStorage.clear()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(document, "execCommand")
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal")
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close")
  Reflect.deleteProperty(HTMLElement.prototype, "scrollTo")
})

it.each([true, false])("previews changes, submits restore=%s and restores the editor, script tab and sidebar", async restore => {
  const { requests, projectChanged, sidebar } = mount(async () => Response.json(preview))
  const actions = await screen.findAllByRole("button", { name: "回溯到此节点" })
  fireEvent.click(screen.getByText("打开改稿"))
  expect(screen.getByTestId("tab").textContent).toBe("document:new")
  fireEvent.click(actions[1])
  const dialog = within(screen.getByRole("dialog", { name: "确认回溯到此节点" }))
  expect(dialog.getByRole("status").textContent).toContain("正在检查")
  const box = await dialog.findByRole<HTMLInputElement>("checkbox", { name: "同时将视频时间线恢复到此节点前的版本" })
  expect(box.checked).toBe(true)
  expect(dialog.getByText(/将撤回 1 轮对话/)).toBeTruthy()
  expect(dialog.getByText("v15 → v12")).toBeTruthy()
  expect(dialog.getByText("3 项修改 · 片段 85 → 72")).toBeTruthy()
  expect(dialog.getByText("恢复为空白时间线")).toBeTruthy()
  expect(dialog.getByText("字幕改版")).toBeTruthy()
  expect(dialog.getByText(/2 张风格帧/)).toBeTruthy()
  expect(dialog.getByText(/积分不会退回/)).toBeTruthy()
  if (!restore) {
    fireEvent.click(box)
    expect(box.checked).toBe(false)
    expect(dialog.getByText(/保留当前视频时间线/)).toBeTruthy()
  }
  fireEvent.click(dialog.getByRole("button", { name: "确认回溯" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  const textbox = screen.getByRole("textbox")
  expect(textbox.textContent).toBe("原文\n修改字幕")
  expect(document.activeElement).toBe(textbox)
  expect(screen.getAllByRole("button", { name: "回溯到此节点" })).toHaveLength(1)
  expect(screen.getByTestId("tab").textContent).toBe("document:old")
  expect(screen.getByTestId("docs").textContent).toBe("old")
  const calls = requests.mock.calls.map(([url, init]) => ({ path: new URL(url).pathname, ...init }))
  expect(calls.filter(c => c.method === "POST")).toMatchObject([
    { path: rewindPath, body: JSON.stringify({ revert_timeline: restore }) },
  ])
  expect(calls.filter(c => c.path === path)).toHaveLength(2)
  expect(calls.some(c => c.path.endsWith("/workbench"))).toBe(true)
  expect(projectChanged).toHaveBeenCalledOnce()
  expect(sidebar).toHaveBeenCalledOnce()
})

it("keeps confirmation disabled on load failure and while blocked, with no irrelevant warnings", async () => {
  const load = vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({
      ...preview, compositions: [], documents: [], has_billed_artifacts: false,
      can_rewind: false, blocked_reason: "请先停止正在进行的导出。",
    }))
  const { requests } = mount(load)
  fireEvent.click((await screen.findAllByRole("button", { name: "回溯到此节点" }))[1])
  expect(await screen.findByText("暂时无法加载回溯预览。")).toBeTruthy()
  const confirm = screen.getByRole<HTMLButtonElement>("button", { name: "确认回溯" })
  expect(confirm.disabled).toBe(true)
  fireEvent.click(screen.getByRole("button", { name: createI18n("zh").t("common.retry") }))
  expect(await screen.findByText("请先停止正在进行的导出。")).toBeTruthy()
  expect(confirm.disabled).toBe(true)
  expect(screen.queryByRole("checkbox")).toBeNull()
  expect(screen.queryByText(/积分不会退回/)).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "取消" }))
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(requests.mock.calls.some(([, init]) => init.method === "POST")).toBe(false)
})

it("disables rewind across the whole conversation during production", async () => {
  const load = vi.fn()
  mount(load, [history[0], { ...history[1], status: "working" }])
  const actions = await screen.findAllByRole<HTMLButtonElement>("button", { name: "回溯到此节点" })
  expect(actions).toHaveLength(2)
  for (const action of actions) {
    expect(action.disabled).toBe(true)
    fireEvent.click(action)
  }
  expect(load).not.toHaveBeenCalled()
  expect(screen.queryByRole("dialog")).toBeNull()
})

it("rewinds a question reply with the only script and returns to Workbench Home", async () => {
  const { requests } = mount(async () => Response.json({
    ...preview, compositions: [], has_billed_artifacts: false,
  }), [{ ...history[1], user: { at: 1, qa: [{ question: "修改哪一项？", answer: "修改字幕" }] } }])
  const action = await screen.findByRole("button", { name: "回溯到此节点" })
  fireEvent.click(screen.getByText("打开改稿"))
  expect(screen.getByTestId("tab").textContent).toBe("document:new")
  fireEvent.click(action)
  await screen.findByText(/将撤回 1 轮对话/)
  expect(screen.queryByRole("checkbox")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "确认回溯" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(screen.getByTestId("tab").textContent).toBe("home")
  expect(screen.getByTestId("docs").textContent).toBe("")
  expect(screen.queryByRole("button", { name: "回溯到此节点" })).toBeNull()
  expect(document.activeElement).toBe(screen.getByRole("textbox"))
  expect(requests.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(1)
})
