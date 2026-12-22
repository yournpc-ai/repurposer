// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { I18nextProvider } from "react-i18next"
import { afterEach, describe, expect, it, vi } from "vitest"

import { createI18n } from "@/lib/i18n"
import {
  parseWorkbenchHref,
  WorkbenchProvider,
  useWorkbench,
} from "@/components/workbench/WorkbenchContext"
import { AssistantText } from "../rows/AssistantText"
import { DirectorScriptCard } from "./DirectorScriptCard"
import type { DirectorScriptBlock } from "../domainTypes"

vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }))

afterEach(() => {
  cleanup()
  sessionStorage.clear()
})

const SAMPLE_BLOCK: DirectorScriptBlock = {
  kind: "director_script",
  id: "doc-abc1234567",
  title: "promo-film-script.md",
  subtitle: "16:9 · 84s · 60fps",
  content: "# Promo Film Script\n\n## Act 1\nNo timelines. Just direction.",
  awaiting_approval: true,
}

function ActiveArtifactProbe() {
  const { isOpen, activeArtifact } = useWorkbench()
  return (
    <div data-testid="probe">
      {isOpen && activeArtifact?.kind === "markdown"
        ? `${activeArtifact.id}|${activeArtifact.title}`
        : "closed"}
    </div>
  )
}

describe("DirectorScriptCard & inline document links", () => {
  it("parses #workbench:document/<id> and #workbench:script/<id> hrefs", () => {
    expect(parseWorkbenchHref("#workbench:document/doc-123")).toEqual({
      tab: "document",
      documentId: "doc-123",
    })
    expect(parseWorkbenchHref("#workbench:script/doc-456")).toEqual({
      tab: "document",
      documentId: "doc-456",
    })
  })

  it("renders no extra bottom card/buttons and does not auto-open on live turns, opening only on click", () => {
    const { container } = render(
      <I18nextProvider i18n={createI18n("zh")}>
        <WorkbenchProvider projectId="p-live" initialData={null}>
          <AssistantText
            text="编导脚本与分镜方案已写好，请直接点开审阅：[promo-film-script.md](#workbench:document/doc-abc1234567)"
            hydrated={false}
          />
          <DirectorScriptCard block={SAMPLE_BLOCK} hydrated={false} />
          <ActiveArtifactProbe />
        </WorkbenchProvider>
      </I18nextProvider>,
    )

    expect(screen.getByTestId("probe").textContent).toBe("closed")

    fireEvent.click(screen.getByRole("button", { name: "promo-film-script.md" }))
    expect(screen.getByTestId("probe").textContent).toBe(
      "doc-abc1234567|promo-film-script.md",
    )
    expect(container.querySelectorAll("button")).toHaveLength(1)
  })

  it("stays closed on hydrated history reload and opens when inline #workbench:document link is clicked", () => {
    render(
      <I18nextProvider i18n={createI18n("zh")}>
        <WorkbenchProvider projectId="p-hist" initialData={null}>
          <AssistantText
            text="编导脚本与分镜方案已写好，请直接点开审阅：[promo-film-script.md](#workbench:document/doc-abc1234567)"
            hydrated={true}
          />
          <DirectorScriptCard block={SAMPLE_BLOCK} hydrated={true} />
          <ActiveArtifactProbe />
        </WorkbenchProvider>
      </I18nextProvider>,
    )

    expect(screen.getByTestId("probe").textContent).toBe("closed")

    fireEvent.click(screen.getByRole("button", { name: "promo-film-script.md" }))
    expect(screen.getByTestId("probe").textContent).toBe(
      "doc-abc1234567|promo-film-script.md",
    )
  })
})
