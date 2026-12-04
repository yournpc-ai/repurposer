// @vitest-environment jsdom
import { createRef } from "react"
import { cleanup, fireEvent, render } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { MentionEditorHandle } from "@/components/mentions/MentionEditor"
import { HomeComposer } from "./HomeComposer"

const { launch } = vi.hoisted(() => ({ launch: vi.fn() }))
vi.mock("@/lib/useProjectLaunch", () => ({ useProjectLaunch: () => ({ launching: false, launch }) }))
vi.mock("@/lib/auth-context", () => ({ useAuth: () => ({ isAuthenticated: false, loginOpen: false }) }))
vi.mock("@/components/settings/settings-dialog-context", () => ({
  useSettingsDialog: () => ({ modalOpen: false }),
}))
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => (key === "home.placeholderPrompts" ? ["Create a film"] : key),
    i18n: { language: "en" },
  }),
}))
afterEach(cleanup)

it("submits the Home draft from the shared editor to project launch", () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
  const editorRef = createRef<MentionEditorHandle>()
  const dom = render(
    <HomeComposer
      prompt="Cut the opening"
      mentions={[]}
      selectedSkill={null}
      onPromptChange={() => {}}
      onMentionsChange={() => {}}
      onSkillChange={() => {}}
      editorRef={editorRef}
    />,
  )
  const editor = dom.getByRole("textbox")
  editor.textContent = "Cut the opening"
  fireEvent.input(editor)
  fireEvent.keyDown(editor, { key: "Enter" })
  expect(launch).toHaveBeenCalledWith(
    expect.objectContaining({ prompt: "Cut the opening", mentions: [], staged: [] }),
  )
})
