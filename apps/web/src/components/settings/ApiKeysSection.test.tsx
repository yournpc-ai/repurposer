// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { I18nextProvider } from "react-i18next"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { createI18n } from "@/lib/i18n"
import { ApiKeysSection } from "./ApiKeysSection"

const stub = vi.hoisted(() => ({
  tab: "docs",
  key: "rookie_test_only_do_not_copy",
  post: vi.fn(),
  clipboard: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("./settings-dialog-context", () => ({
  useSettingsDialog: () => ({ apiKeysTab: stub.tab, setApiKeysTab: vi.fn() }),
}))
vi.mock("@/lib/api", () => ({
  API_URL: "https://rookie.neuronworks.co.uk",
  apiGet: async (url: string) => Response.json(
    url.startsWith("/api/v1/projects") ? [{ id: "existing", title: "Studio project" }] : { items: [] },
  ),
  apiPost: async (url: string, body: object) => {
    stub.post(url, body)
    if (url === "/api/v1/projects") return Response.json({ id: "new-id", title: "test" })
    return Response.json({
      id: "test", name: "test", api_key: stub.key, key_prefix: "rookie_test", created_at: new Date().toISOString(),
    })
  },
}))
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it.each(["en", "zh"] as const)("copies a complete install prompt in %s before authorization", async (locale) => {
  stub.tab = "docs"
  Object.defineProperty(navigator, "clipboard", { value: { writeText: stub.clipboard }, configurable: true })
  const i18n = createI18n(locale)
  render(<I18nextProvider i18n={i18n}><ApiKeysSection /></I18nextProvider>)
  await screen.findByText(i18n.t("apiKeys.createKeyCta"))
  fireEvent.click(screen.getAllByText(i18n.t("apiKeys.copy"))[0])
  const text = stub.clipboard.mock.calls[0][0]
  expect(text).toContain("https://rookie.neuronworks.co.uk/api/v1/agent/skill.md")
  expect(text).toContain("https://rookie.neuronworks.co.uk/api/v1/mcp")
  expect(text).toContain("ROOKIE_API_KEY")
  expect(text).not.toMatch(/\{\{|ROOKIE_API_KEY=/)
})

it("defaults to a personal account key without creating an empty project and keeps it out of setup snippets", async () => {
  stub.tab = "keys"
  const i18n = createI18n("en")
  const ui = <I18nextProvider i18n={i18n}><ApiKeysSection /></I18nextProvider>
  const result = render(ui)
  const field = screen.getByRole("textbox")
  fireEvent.change(field, { target: { value: "test" } })
  fireEvent.submit(field.closest("form")!)
  await waitFor(() => expect(screen.getByText(stub.key)).toBeTruthy())
  expect(stub.post.mock.calls).toEqual([
    ["/api/v1/api-keys", { name: "test" }],
  ])
  stub.tab = "docs"
  result.rerender(<I18nextProvider i18n={i18n}><ApiKeysSection /></I18nextProvider>)
  expect(document.body.textContent).not.toContain(stub.key)
  expect(document.body.textContent).toContain("Bearer <ROOKIE_API_KEY>")
})

it("supports switching to project-scoped access and selects an existing project without creating an empty one", async () => {
  stub.tab = "keys"
  const i18n = createI18n("en")
  const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView")
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() })
  try {
    render(<I18nextProvider i18n={i18n}><ApiKeysSection /></I18nextProvider>)
    const [access] = screen.getAllByRole("combobox")
    expect(access.textContent).toContain(i18n.t("apiKeys.account"))
    fireEvent.click(access)
    fireEvent.click(await screen.findByText(i18n.t("apiKeys.projectAccess")))
    await waitFor(() => {
      const combos = screen.getAllByRole("combobox")
      expect(combos.length).toBe(2)
      expect(combos[1].textContent).toContain("Studio project")
    })
    const field = screen.getByRole("textbox")
    fireEvent.change(field, { target: { value: "Luma" } })
    fireEvent.submit(field.closest("form")!)
    await screen.findByText(stub.key)
    expect(stub.post.mock.calls).toEqual([
      ["/api/v1/api-keys", { name: "Luma", mcp_project_id: "existing" }],
    ])
  } finally {
    if (scroll) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", scroll)
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView")
  }
})
