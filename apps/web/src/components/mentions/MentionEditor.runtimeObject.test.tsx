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
