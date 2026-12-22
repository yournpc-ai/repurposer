// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { AssistantText } from "../rows/AssistantText"
import { StyleFrames } from "./StyleFrames"
import type { ProposalFrame } from "../domainTypes"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock("@/components/workbench/WorkbenchContext", () => ({
  useOptionalWorkbench: () => ({
    projectId: "proj-1",
    openWorkbench: vi.fn(),
  }),
  parseWorkbenchHref: () => null,
}))

vi.mock("@/lib/api", () => ({
  apiFetch: vi.fn().mockResolvedValue({
    ok: true,
    blob: () => Promise.resolve(new Blob(["png"], { type: "image/png" })),
  }),
}))

function makeFrame(idx: number, atSeconds: number, label: string): ProposalFrame {
  return {
    snapshot_id: `00000000-0000-0000-0000-00000000000${idx}`,
    digest: `digest-${idx}`,
    input_digest: `input-${idx}`,
    sources: [],
    width: 1920,
    height: 1080,
    at_seconds: atSeconds,
    intent: label,
    kind: "illustration",
  }
}

describe("StyleFrames & AssistantText multi-frame CoverFlow grouping", () => {
  afterEach(() => {
    cleanup()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    // jsdom lacks URL.createObjectURL/revokeObjectURL by default in some setups
    if (!URL.createObjectURL) {
      URL.createObjectURL = vi.fn(() => "blob:mock-frame")
    }
    if (!URL.revokeObjectURL) {
      URL.revokeObjectURL = vi.fn()
    }
    if (typeof IntersectionObserver === "undefined") {
      class MockIO {
        observe() {}
        disconnect() {}
      }
      vi.stubGlobal("IntersectionObserver", MockIO)
    }
  })

  it("renders a single frame as a standard figure without the CoverFlow deck", () => {
    const frames = [makeFrame(1, 14, "00:14 · Probability ignition")]
    const { container } = render(<StyleFrames frames={frames} surface="chat" />)
    expect(container.querySelector("figure[data-style-frame='chat']")).not.toBeNull()
    expect(container.querySelector("figure[data-style-frame-deck='true']")).toBeNull()
  })

  it("groups 5 consecutive markdown frame embeds into one CoverFlow carousel centered on slide 3", async () => {
    const frames = [
      makeFrame(1, 4, "00:04 · Blinking cursor"),
      makeFrame(2, 14, "00:14 · Probability bars"),
      makeFrame(3, 28, "00:28 · Autoregressive loop"),
      makeFrame(4, 48, "00:48 · Paris vs Sydney mirror"),
      makeFrame(5, 68, "01:08 · Silent closing cursor"),
    ]
    const md = [
      "Five key visual beats:",
      "",
      ...frames.map(f => `![${f.intent}](#workbench:frame/${f.snapshot_id})`),
      "",
      "Ready to produce?",
    ].join("\n")

    const { container } = render(
      <AssistantText text={md} hydrated inlineMedia={{ frames }} />,
    )

    const decks = container.querySelectorAll("figure[data-style-frame='chat'][data-style-frame-deck='true']")
    expect(decks).toHaveLength(1)

    const slides = container.querySelectorAll("[role='group'][aria-roledescription='slide']")
    expect(slides).toHaveLength(5)
    // Default centered index for 5 frames is index 2 (slide 3 of 5)
    expect(slides[2].getAttribute("data-active")).toBe("true")
    expect(screen.getByText("Autoregressive loop")).toBeTruthy()
    expect(screen.getByText("03 / 05 · 00:28")).toBeTruthy()

    // Clicking the Next button springs smoothly to slide 4
    fireEvent.click(screen.getByRole("button", { name: "Next" }))
    expect(await screen.findByText("Paris vs Sydney mirror")).toBeTruthy()
    expect(screen.getByText("04 / 05 · 00:48")).toBeTruthy()
  })
})
