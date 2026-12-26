// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} })
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
})

const { apiFetchMock } = vi.hoisted(() => ({
  apiFetchMock: vi.fn(),
}))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}:${JSON.stringify(opts)}` : key,
    i18n: { language: "en", resolvedLanguage: "en" },
  }),
}))

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

vi.mock("@/lib/api", () => ({
  apiFetch: apiFetchMock,
}))

import { PublishTemplateAction } from "./PublishTemplateDialog"
import type { CompositionTemplateSummary } from "@/lib/templates"

const LINKED_TEMPLATE: CompositionTemplateSummary = {
  id: "tpl-s6-id",
  slug: "tpl-s6-split-input-cta",
  name: "Before / After + Input Box CTA",
  name_zh: "双屏对比 · 极简输入框互动款",
  description: "Pure white 9:16 split",
  category: null,
  aspect: "9:16",
  duration_seconds: 4.23,
  duration_sync_slot: "final_video",
  include_public_sample_copy: true,
  poster_url: null,
  preview_video_url: null,
  visibility: "public",
  use_count: 0,
  slot_count: 6,
  unique_media_groups: 2,
  text_slot_count: 4,
  page_count: 1,
  video_slots: ["rough_video", "final_video"],
  owned: true,
  source_composition_id: "comp-1",
  source_composition_version_id: "ver-1",
  source_project_id: "proj-1",
  source_conversation_id: "conv-1",
  created_at: null,
  updated_at: null,
}

afterEach(() => {
  cleanup()
  apiFetchMock.mockReset()
})

describe("PublishTemplateAction", () => {
  it("prefills linked template metadata and overwrites in place via POST /api/v1/templates", async () => {
    const onPublished = vi.fn()
    apiFetchMock.mockResolvedValueOnce(Response.json(LINKED_TEMPLATE, { status: 201 }))

    render(
      <PublishTemplateAction
        compositionVersionId="ver-2"
        defaultName="S6 Host"
        videoClipIds={["rough_video", "final_video"]}
        linkedTemplate={LINKED_TEMPLATE}
        onPublished={onPublished}
      />,
    )

    fireEvent.click(screen.getByRole("button", { name: "workbench.templatePublish.updateAction" }))
    const dialog = screen.getByRole("dialog")
    expect(within(dialog).getByDisplayValue("Before / After + Input Box CTA")).toBeTruthy()
    expect(within(dialog).getByDisplayValue("tpl-s6-split-input-cta")).toBeTruthy()

    fireEvent.click(within(dialog).getByRole("button", { name: "workbench.templatePublish.submitUpdate" }))

    await waitFor(() => expect(onPublished).toHaveBeenCalledWith(LINKED_TEMPLATE))
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/api/v1/templates",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          composition_version_id: "ver-2",
          template_id: "tpl-s6-id",
          name: "Before / After + Input Box CTA",
          name_zh: "双屏对比 · 极简输入框互动款",
          description: "Pure white 9:16 split",
          slug: "tpl-s6-split-input-cta",
          visibility: "public",
          include_public_sample_copy: true,
          duration_sync_slot: "final_video",
        }),
      }),
    )
    expect(within(dialog).getByRole("button", { name: "workbench.templatePublish.viewSlotsAction" })).toBeTruthy()
  })

  it("renders human-readable audit blocking_issues when backend rejects with HTTP 422", async () => {
    apiFetchMock.mockResolvedValueOnce(
      Response.json(
        {
          detail: {
            public_eligible: false,
            blocking_issues: [
              {
                clip_id: "bgm_1",
                category: "private_upload",
                reason: "Private upload has no public redistribution grant.",
              },
            ],
          },
        },
        { status: 422 },
      ),
    )

    render(
      <PublishTemplateAction
        compositionVersionId="ver-9"
        defaultName="My Cut"
        videoClipIds={["main_video"]}
      />,
    )

    fireEvent.click(screen.getByRole("button", { name: "workbench.templatePublish.saveAction" }))
    const dialog = screen.getByRole("dialog")
    fireEvent.click(within(dialog).getByRole("button", { name: "workbench.templatePublish.submitSave" }))

    const alert = await within(dialog).findByRole("alert")
    expect(alert.textContent).toContain("bgm_1")
    expect(alert.textContent).toContain("Private upload has no public redistribution grant.")
  })

  it("prefills Chinese title into the Chinese name field, uses Dialog footer, and keeps advanced options collapsed for new templates", async () => {
    apiFetchMock.mockResolvedValueOnce(
      Response.json(
        {
          ...LINKED_TEMPLATE,
          id: "tpl-zh-1",
          slug: null,
          name: "噪点里的雕刻师",
          name_zh: "噪点里的雕刻师",
          visibility: "private",
        },
        { status: 201 },
      ),
    )

    render(
      <PublishTemplateAction
        compositionVersionId="ver-zh"
        defaultName="噪点里的雕刻师"
        videoClipIds={["main_video"]}
        tourId="workbench-save-template"
      />,
    )

    const trigger = screen.getByRole("button", { name: "workbench.templatePublish.saveAction" })
    expect(trigger.getAttribute("data-tour")).toBe("workbench-save-template")
    fireEvent.click(trigger)

    const dialog = screen.getByRole("dialog")
    const zhInput = within(dialog).getByLabelText("workbench.templatePublish.nameZhLabel") as HTMLInputElement
    const enInput = within(dialog).getByLabelText("workbench.templatePublish.nameEnLabel") as HTMLInputElement
    expect(zhInput.value).toBe("噪点里的雕刻师")
    expect(enInput.value).toBe("")
    expect(dialog.querySelector(".ui-dlgc__foot")).toBeTruthy()

    // Advanced sync/slug section starts collapsed on fresh save and expands on click.
    const advBtn = within(dialog).getByRole("button", { name: /workbench\.templatePublish\.advancedToggle/ })
    expect(advBtn.getAttribute("aria-expanded")).toBe("false")
    expect(within(dialog).queryByLabelText("workbench.templatePublish.slugLabel")).toBeNull()
    fireEvent.click(advBtn)
    expect(advBtn.getAttribute("aria-expanded")).toBe("true")
    expect(within(dialog).getByLabelText("workbench.templatePublish.slugLabel")).toBeTruthy()

    fireEvent.click(within(dialog).getByRole("button", { name: "workbench.templatePublish.submitSave" }))
    await waitFor(() =>
      expect(apiFetchMock).toHaveBeenCalledWith(
        "/api/v1/templates",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            composition_version_id: "ver-zh",
            name: "噪点里的雕刻师",
            name_zh: "噪点里的雕刻师",
            description: null,
            visibility: "private",
            include_public_sample_copy: false,
            duration_sync_slot: "",
          }),
        }),
      ),
    )
  })
})
