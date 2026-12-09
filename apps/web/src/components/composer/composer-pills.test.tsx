// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { toast } from "sonner"
import { Plus } from "@/components/ui/icons"
import { createRef } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { ComposerIconButton } from "./ComposerIconButton"
import { ComposerUploadButton } from "./ComposerUploadButton"
import { ComposerSendButton } from "./ComposerSendButton"
import { HomeComposer } from "@/components/home/HomeComposer"
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/chat/MessageScroller"
import type { MentionEditorHandle } from "@/components/mentions/MentionEditor"

vi.mock("react-i18next", async (importOriginal) => ({
  ...await importOriginal<typeof import("react-i18next")>(),
  useTranslation: () => ({
    i18n: { language: "en" },
    t: (key: string, opts?: { returnObjects?: boolean }) =>
      opts?.returnObjects ? ["Make a product launch trailer"] : key,
  }),
}))

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() },
}))

vi.mock("@/lib/auth-context", () => ({
  useAuth: () => ({ isAuthenticated: false, loginOpen: false }),
}))

const launch = vi.hoisted(() => vi.fn())
vi.mock("@/lib/useProjectLaunch", () => ({
  useProjectLaunch: () => ({ launching: false, launch }),
}))

vi.mock("@/lib/stagingUploads", () => ({
  useStagingUploads: () => ({
    staged: [],
    addFiles: vi.fn(),
    removeStaged: vi.fn(),
    retryStaged: vi.fn(),
    clearStaged: vi.fn(),
  }),
}))

vi.mock("@/components/settings/settings-dialog-context", () => ({
  useSettingsDialog: () => ({ modalOpen: false }),
}))

afterEach(() => {
  cleanup()
})

describe("Composer and scroll-to-bottom controls", () => {
  it("uses flat tools and a filled primary send or stop action", () => {
    render(
      <div>
        <ComposerIconButton icon={Plus} label="Attach" />
        <ComposerSendButton label="Send" />
        <ComposerSendButton label="Stop" stop />
        <ComposerUploadButton label="Assets" onFiles={() => {}} />
      </div>,
    )

    for (const name of ["Attach", "Send", "Stop", "Assets"]) {
      const btn = screen.getByRole("button", { name })
      expect(btn.className).toContain("composer-control")
    }
    const stopBtn = screen.getByRole("button", { name: "Stop" })
    expect(stopBtn.getAttribute("data-variant")).toBe("primary")
    expect(screen.getByRole("button", { name: "Attach" }).getAttribute("data-variant")).toBe("ghost")
  })

  it("renders HomeComposer shell with rounded corners and compact toolbar buttons", () => {
    const originalMatchMedia = window.matchMedia
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))
    try {
      const editorRef = createRef<MentionEditorHandle | null>()
      const { container } = render(
        <HomeComposer
          prompt=""
          onPromptChange={() => {}}
          mentions={[]}
          onMentionsChange={() => {}}
          selectedSkill={null}
          onSkillChange={() => {}}
          editorRef={editorRef}
        />,
      )

      const shell = container.querySelector('[data-slot="home-composer"]') as HTMLElement | null
      expect(shell).toBeTruthy()
      expect(shell?.className).toContain("rounded-[22px]")
      expect(shell?.style.getPropertyValue("--ui-crdc-radius")).toBe("22px")

      const assetsBtn = screen.getByRole("button", { name: "composer.assetsUpload" })
      const sendBtn = screen.getByRole("button", { name: "chat.send" })
      expect(screen.queryByRole("button", { name: "composer.contextRemaining" })).toBeNull()
      expect(assetsBtn.className).toContain("composer-control")
      expect(sendBtn.className).toContain("composer-control")
    } finally {
      window.matchMedia = originalMatchMedia
    }
  })

  it("focuses the missing required field on send, then launches with only the completed text", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    try {
      const editorRef = createRef<MentionEditorHandle>()
      render(<HomeComposer prompt="Draft" onPromptChange={() => {}} mentions={[]} onMentionsChange={() => {}}
        selectedSkill={null} onSkillChange={() => {}} editorRef={editorRef} />)
      act(() => { editorRef.current!.insertBrief("Animate: [Copy]\\nPacing: [optional:Any changes]") })
      const send = screen.getByRole("button", { name: "chat.send" })
      fireEvent.click(screen.getByText("[Any changes]"))
      fireEvent.click(send)
      expect(launch).not.toHaveBeenCalled()
      expect(toast.message).toHaveBeenCalledWith("recipes.shelf.requiredSlot")
      expect(window.getSelection()?.toString()).toBe("[Copy]")
      const range = window.getSelection()!.getRangeAt(0)
      range.deleteContents()
      range.insertNode(document.createTextNode("Moonrise"))
      fireEvent.input(screen.getByRole("textbox"))
      fireEvent.click(send)
      expect(launch).toHaveBeenCalledWith(expect.objectContaining({ prompt: "Animate: Moonrise\\nPacing:" }))
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("sends a template as opening context with the user's actual draft and uploads", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    try {
      const editorRef = createRef<MentionEditorHandle>()
      const template = {reference:{kind:"external" as const, skill_version_id:"selected-version"}, skill_id:"film",
        name:"Launch film", description:"", capabilities:["composition_template_v1"]}
      render(<HomeComposer prompt="" onPromptChange={() => {}} mentions={[]} onMentionsChange={() => {}}
        selectedSkill={template} onSkillChange={() => {}} editorRef={editorRef} />)
      const editor = screen.getByRole("textbox")
      const text = editor.querySelector("[data-skill-chip]")!.nextSibling!
      text.textContent = "Use two longer shots"
      fireEvent.input(editor)
      fireEvent.click(screen.getByRole("button", { name:"chat.send" }))
      expect(launch).toHaveBeenCalledWith(expect.objectContaining({prompt:"Use two longer shots",
        templateVersionId:"selected-version", skill:undefined, staged:[]}))
    } finally { vi.unstubAllGlobals() }
  })

  it("mounts a first-class template as a top poster chip and sends templateId with empty text", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    try {
      const editorRef = createRef<MentionEditorHandle>()
      const remove = vi.fn()
      render(
        <HomeComposer
          reference={{
            demo: {
              slug: "holiday-2026-story-journal",
              styleTag: "Tactile Collage Zine",
              styleTagZh: "手账拼贴",
              src: "/demo.mp4",
              poster: "/poster.webp",
              title: "2026 Photo Story Journal",
              prompt: "Use this template",
              category: "holiday",
              section: "year-in-review",
              aspect: "16:9",
              templateId: "86ed1be2-a576-4021-bb77-340c545b71ec",
            },
            remove,
          }}
          prompt=""
          onPromptChange={() => {}}
          mentions={[]}
          onMentionsChange={() => {}}
          selectedSkill={null}
          onSkillChange={() => {}}
          editorRef={editorRef}
        />,
      )
      const editor = screen.getByRole("textbox")
      expect(editor.querySelector("[data-skill-chip]")).toBeNull()
      expect(screen.getByText("2026 Photo Story Journal")).toBeTruthy()
      fireEvent.click(screen.getByRole("button", { name: "chat.send" }))
      expect(launch).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: "Use this template",
          templateId: "86ed1be2-a576-4021-bb77-340c545b71ec",
          referenceDemoSlug: undefined,
          skill: undefined,
        }),
      )
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("renders MessageScrollerButton as a circular monochrome floating pill when scrolled up", () => {
    const originalRO = globalThis.ResizeObserver
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver

    try {
      const { container } = render(
        <MessageScrollerProvider>
          <MessageScroller>
            <MessageScrollerViewport>
              <MessageScrollerContent>
                <div>Tall content</div>
              </MessageScrollerContent>
            </MessageScrollerViewport>
            <MessageScrollerButton />
          </MessageScroller>
        </MessageScrollerProvider>,
      )

      const viewport = container.querySelector('[data-slot="message-scroller-viewport"]') as HTMLElement
      Object.defineProperty(viewport, "scrollHeight", { value: 1200, configurable: true })
      Object.defineProperty(viewport, "clientHeight", { value: 400, configurable: true })
      Object.defineProperty(viewport, "scrollTop", { value: 100, writable: true, configurable: true })
      fireEvent.scroll(viewport)

      const jumpBtn = container.querySelector('[data-slot="message-scroller-button"]') as HTMLElement | null
      expect(jumpBtn).toBeTruthy()
      expect(jumpBtn?.className).toContain("rounded-full")
      expect(jumpBtn?.className).toContain("size-8")
      expect(jumpBtn?.style.getPropertyValue("--radius")).toBe("9999px")
    } finally {
      globalThis.ResizeObserver = originalRO
    }
  })
})
