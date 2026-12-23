// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { AssistantText } from "./AssistantText"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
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
    vi.useFakeTimers()
    const { container } = render(<AssistantText text={WIDE_TABLE_MD} streaming />)
    act(() => {
      vi.advanceTimersByTime(3000)
    })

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

  it("paces bursty multi-item streaming lists sequentially with zero CSS stagger", () => {
    vi.useFakeTimers()
    const visibleCounts: number[] = []
    const burstMd = [
      "整支片子的想法，简单说三点：",
      "",
      "- **故事线**：`16:9` 英文横屏，约 48 秒，全片没有旁白。开场只用一句大字停住两秒，手机出现显示实时会话屏，接着用真实录屏讲清两拍记录，最后回到暖白收住。",
      "- **画面气质**：沿用官网的暖白纸底和赤陶棕，深可可色重字重标题；界面全部用真实录屏与官方切图。",
      "- **节奏与声音**：一问一答式的快慢变化；一条暖色配乐贯穿，只在关键节点放很轻的提示音。",
    ].join("\n")

    const { container, rerender } = render(
      <AssistantText
        text={burstMd}
        streaming
        onVisibleCharsChange={(n) => visibleCounts.push(n)}
      />,
    )

    // Early frames reveal only the opening / first item; later items are not in the DOM yet.
    act(() => {
      vi.advanceTimersByTime(120)
    })
    expect(container.textContent).toContain("整支片子的想法")
    expect(container.textContent).not.toContain("节奏与声音")

    // Streaming animations use blurIn with stagger: 0 (no --sd-delay backlog).
    const animated = Array.from(container.querySelectorAll("[data-sd-animate]"))
    expect(animated.length).toBeGreaterThan(0)
    for (const el of animated) {
      const style = el.getAttribute("style") ?? ""
      expect(style).toContain("sd-blurIn")
      expect(style).not.toContain("--sd-delay:")
    }

    // Even if streaming flips to false while catching up, the pacer finishes smoothly.
    rerender(
      <AssistantText
        text={burstMd}
        streaming={false}
        onVisibleCharsChange={(n) => visibleCounts.push(n)}
      />,
    )
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(container.textContent).toContain("故事线")
    expect(container.textContent).toContain("画面气质")
    expect(container.textContent).toContain("节奏与声音")
    expect(visibleCounts[visibleCounts.length - 1]).toBe(Array.from(burstMd).length)
  })

  it("renders CJK bold emphasis adjacent to full-width corner brackets without literal asterisks", () => {
    const md = "好，方向定下来了——就按**「杂志编辑部·多巴胺曲线演绎」配「纯人声 + 克制拟音」**来做。"
    const { container } = render(<AssistantText text={md} hydrated />)
    const strong = container.querySelector('[data-streamdown="strong"], strong')
    expect(strong).toBeTruthy()
    expect(strong?.textContent).toBe("「杂志编辑部·多巴胺曲线演绎」配「纯人声 + 克制拟音」")
    expect(container.textContent).not.toContain("**")
  })
})
