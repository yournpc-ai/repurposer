// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { AssistantText } from "./AssistantText"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}))

afterEach(() => {
  cleanup()
})

const WIDE_TABLE_MD = [
  "Here is the act-by-act comparison across our current cut:",
  "",
  "| Act | Timecode | Visual Focus | Audio / SFX Layer | Pacing Notes |",
  "| --- | --- | --- | --- | --- |",
  "| Act 1: Hook | 0:00–0:04 | Hero kinetic headline + dark matte gradient | Sub-bass impact + crisp riser | Immediate punch, zero dead air |",
  "| Act 2: Problem | 0:04–0:10 | Split-screen noisy timeline comparison | Soft tape click + low bed | Build tension into reveal |",
  "| Act 3: Product | 0:10–0:22 | Live Studio workbench + frame callouts | Warm synth pulse + UI clicks | Hold 1.8s on each highlight |",
  "| Act 4: Proof | 0:22–0:28 | Metrics counter strip + customer quote | Swell into clean snare hit | Anchor typography center-left |",
  "| Act 5: Outro | 0:28–0:32 | Monochrome wordmark lockup | Tail reverb decay | Clean fade to black |",
  "",
  "Let me know which act you want to tighten next.",
].join("\n")

describe("AssistantText breakout tables", () => {
  it("wraps Markdown tables in a single semantic breakout container in static mode", () => {
    const { container } = render(<AssistantText text={WIDE_TABLE_MD} hydrated />)

    const breakout = container.querySelector('[data-breakout-table="true"]')
    expect(breakout).toBeTruthy()
    expect(breakout?.classList.contains("ui-th-table-breakout")).toBe(true)

    const frame = breakout?.querySelector(".ui-th-table-frame")
    expect(frame).toBeTruthy()

    const table = frame?.querySelector("table.ui-th-table")
    expect(table).toBeTruthy()

    // Overrides Streamdown's default nested table wrapper so breakout is never double-wrapped or clipped
    expect(container.querySelector('[data-streamdown="table-wrapper"]')).toBeNull()

    const headers = Array.from(table?.querySelectorAll("thead th.ui-th-table__th") ?? []).map(
      (th) => th.textContent?.trim(),
    )
    expect(headers).toEqual([
      "Act",
      "Timecode",
      "Visual Focus",
      "Audio / SFX Layer",
      "Pacing Notes",
    ])

    const rows = table?.querySelectorAll("tbody tr.ui-th-table__row") ?? []
    expect(rows.length).toBe(5)
    expect(rows[0]?.querySelectorAll("td.ui-th-table__td").length).toBe(5)
  })

  it("renders the same breakout table wrapper while streaming", () => {
    const { container } = render(<AssistantText text={WIDE_TABLE_MD} streaming />)

    const breakout = container.querySelector('[data-breakout-table="true"]')
    expect(breakout).toBeTruthy()
    expect(breakout?.querySelector(".ui-th-table-frame table.ui-th-table")).toBeTruthy()
    expect(container.querySelector('[data-streamdown="table-wrapper"]')).toBeNull()
  })
})

describe("AssistantText inline workbench media embeds", () => {
  it("renders verified #workbench:output embeds inline and ignores unknown #workbench images", () => {
    const onOpen = vi.fn()
    const md = [
      "成片做好了，先看一遍整体节奏：",
      "",
      "![OxValue 宣传片](#workbench:output/out-123)",
      "",
      "![伪造帧](#workbench:frame/unknown-frame)",
      "",
      "重点可以留意数字段。",
    ].join("\n")
    const { container } = render(
      <AssistantText
        text={md}
        hydrated
        inlineMedia={{
          outputs: [
            {
              id: "out-123",
              project_id: "proj-1",
              type: "video",
              render_status: "completed",
              files: { video: "https://cdn.example.com/film.mp4" },
              publishing: { title: "OxValue 宣传片", cover_image_url: "https://cdn.example.com/poster.jpg" },
              payload: { duration_seconds: 48 },
              created_at: "2026-12-14T00:00:00Z",
            } as never,
          ],
          onOpenOutput: onOpen,
        }}
      />,
    )
    expect(container.querySelector("video, img[src*='poster.jpg']")).toBeTruthy()
    expect(container.querySelector("img[src*='unknown-frame']")).toBeNull()
    expect(container.textContent).toContain("重点可以留意数字段")
  })

  it("applies staggered Streamdown blurIn on newly arrived whole blocks and skips animation when hydrated", () => {
    const liveEn = render(<AssistantText text="Opening cut is ready now." hydrated={false} />)
    const animatedEn = liveEn.container.querySelectorAll("[data-sd-animate]")
    expect(animatedEn.length).toBeGreaterThanOrEqual(4)
    expect(animatedEn[0]?.getAttribute("style")).toContain("sd-blurIn")
    expect(animatedEn[animatedEn.length - 1]?.getAttribute("style")).toContain("--sd-delay:")

    const liveZh = render(<AssistantText text="开场画面已经就绪。" hydrated={false} />)
    const animatedZh = liveZh.container.querySelectorAll("[data-sd-animate]")
    expect(animatedZh.length).toBeGreaterThanOrEqual(6)

    const hydrated = render(<AssistantText text="Opening cut is ready now." hydrated />)
    expect(hydrated.container.querySelectorAll("[data-sd-animate]")).toHaveLength(0)
  })
})
