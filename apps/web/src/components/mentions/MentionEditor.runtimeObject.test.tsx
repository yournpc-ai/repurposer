// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { createRef } from "react"
import { afterEach, expect, it, vi } from "vitest"

import { WorkbenchProvider, useWorkbench } from "@/components/workbench/WorkbenchContext"
import { makeRuntimeObjectMention, type ChatMention } from "@/lib/mentions"
import { MentionEditor, type MentionEditorHandle } from "./MentionEditor"

vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }))

afterEach(cleanup)

it("injects a versioned frame target into the editor without an output and removes it with its chip", () => {
  const editor = createRef<MentionEditorHandle>()
  const onChange = vi.fn<(text: string, mentions: ChatMention[]) => void>()
  const target = {
    version_id: "5f669fec-d39f-4c42-a554-9ca1891864d1",
    content_digest: "a".repeat(64),
    frame: 48,
    scene_id: "intro",
    clip_id: "intro-title",
    object_id: 'Title "A" [1]',
    object_kind: "title",
    bbox: { x: 0.12, y: 0.23, width: 0.35, height: 0.18 },
  }
  const object = makeRuntimeObjectMention(target, "Headline")
  function CiteObject() {
    const { citeMention } = useWorkbench()
    return <button onClick={() => citeMention(object)}>Cite</button>
  }
  render(
    <WorkbenchProvider
      projectId="project"
      initialData={{
        project: { id: "project", title: "Draft", status: "active", language: "en", updated_at: null },
        compositions: [], outputs: [], assets: [], active_jobs: [], skills: [],
      }}
      onCiteMention={(mention) => editor.current!.insertMention(mention)}
    >
      <CiteObject />
      <MentionEditor ref={editor} onChange={onChange} onSubmit={vi.fn()} />
    </WorkbenchProvider>,
  )
  const legacy: ChatMention = { type: "asset", id: "logo", label: "Logo" }
  act(() => editor.current!.insertMention(legacy))
  fireEvent.click(screen.getByRole("button", { name: "Cite" }))
  fireEvent.click(screen.getByRole("button", { name: "Cite" }))
  expect(onChange.mock.lastCall?.[1]).toEqual([legacy, { ...object, target }])
  const textbox = screen.getByRole("textbox")
  textbox.append(document.createTextNode("把这个标题改大一点"))
  fireEvent.input(textbox)
  expect(editor.current!.getSubmitText()).toContain("@Headline")
  expect(onChange.mock.lastCall?.[0]).toContain("把这个标题改大一点")

  textbox.querySelector('[data-mention-type="runtime_object"]')!.remove()
  fireEvent.input(textbox)
  expect(onChange.mock.lastCall?.[1]).toEqual([legacy])
  expect(editor.current!.getSubmitText()).not.toContain("@Headline")
})

it("preserves multiple distinct region mentions and trailing notes on the same output", () => {
  const editor = createRef<MentionEditorHandle>()
  const onChange = vi.fn<(text: string, mentions: ChatMention[]) => void>()
  const regionA: ChatMention = {
    type: "output",
    id: "out-1",
    label: "0:12 · 选区 · 200×80 (40,60)",
    region: {
      coordinateSpace: "source_pixels",
      mediaTimeMs: 12000,
      sourceSize: { width: 1080, height: 1920 },
      sourceRect: { x: 40, y: 60, width: 200, height: 80 },
      normalizedRect: { x: 0.04, y: 0.03, width: 0.19, height: 0.04 },
      viewportRect: { x: 10, y: 15, width: 50, height: 20 },
    },
  }
  const regionB: ChatMention = {
    type: "output",
    id: "out-1",
    label: "0:35 · 选区 · 320×90 (120,840)",
    region: {
      coordinateSpace: "source_pixels",
      mediaTimeMs: 35000,
      sourceSize: { width: 1080, height: 1920 },
      sourceRect: { x: 120, y: 840, width: 320, height: 90 },
      normalizedRect: { x: 0.11, y: 0.44, width: 0.3, height: 0.05 },
      viewportRect: { x: 30, y: 210, width: 80, height: 22 },
    },
  }

  render(<MentionEditor ref={editor} onChange={onChange} onSubmit={vi.fn()} />)

  act(() => {
    editor.current!.insertMention(regionA)
    editor.current!.insertText("把这里标题放大")
    editor.current!.insertText("\n")
    editor.current!.insertMention(regionB)
    editor.current!.insertText("换个暖色滤镜")
  })

  expect(onChange.mock.lastCall?.[1]).toEqual([regionA, regionB])
  const submit = editor.current!.getSubmitText()
  expect(submit).toContain("把这里标题放大")
  expect(submit).toContain("换个暖色滤镜")
  expect(submit).toContain("0:12 · 选区")
  expect(submit).toContain("0:35 · 选区")
})
