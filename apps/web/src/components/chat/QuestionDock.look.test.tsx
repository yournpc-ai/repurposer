// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { QuestionDock } from "./QuestionDock"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

afterEach(() => {
  cleanup()
})

const zineLook = {
  id: "risograph-zine",
  title: "Risograph Zine Collage",
  title_zh: "孔版蓝图拼贴",
  preview_url: "/looks/risograph-zine.webp",
  preview_aspect: "3:2" as const,
  medium: "mixed_collage",
  polarity: "warm",
  palette_hexes: ["#F3EDE0", "#1D1B18", "#2151B5", "#C95A3B"],
}

const crtLook = {
  id: "crt-phosphor-terminal",
  title: "CRT Phosphor Terminal",
  title_zh: "CRT 荧光复古终端",
  preview_url: "/looks/crt-phosphor-terminal.webp",
  preview_aspect: "3:2" as const,
  medium: "retro_display",
  polarity: "dark",
  palette_hexes: ["#07100A", "#D8F8E1", "#4ADE80", "#F59E0B"],
}

describe("QuestionDock dedicated visual look picker UI", () => {
  it("never renders look preview cards on ordinary choice questions even if look metadata is attached", () => {
    const onAnswer = vi.fn()
    const { container } = render(
      <QuestionDock
        kind="question"
        question="选择故事切口"
        inputKind="choice"
        options={[
          {
            id: "angle-1",
            label: "从真实冲突切入",
            description: "纯文字叙事方向",
            look: zineLook,
          },
        ]}
        onAnswer={onAnswer}
        answering={false}
      />,
    )

    expect(screen.getByText("从真实冲突切入")).toBeTruthy()
    expect(container.querySelectorAll(".ui-dcc__look-card")).toHaveLength(0)
    expect(container.querySelectorAll("img")).toHaveLength(0)
  })

  it("renders visual look image cards with swatches alongside an equal non-look original-world option", () => {
    const onAnswer = vi.fn()
    const { container } = render(
      <QuestionDock
        kind="question"
        question="这支片子你想放进哪种视觉世界？"
        inputKind="look"
        recommendedId="zine"
        options={[
          {
            id: "zine",
            label: "孔版蓝图拼贴",
            description: "保留实景主体，背景压成钴蓝孔版印刷场",
            look: zineLook,
          },
          {
            id: "crt",
            label: "CRT 荧光复古终端",
            description: "绿屏扫描线与克制终端浮窗",
            look: crtLook,
          },
          {
            id: "original",
            label: "由导演为你原创全新视觉世界",
            description: "不套既有样卡，按题材从零设计专属美术语言",
          },
        ]}
        onAnswer={onAnswer}
        answering={false}
      />,
    )

    const lookCards = container.querySelectorAll(".ui-dcc__look-card")
    expect(lookCards).toHaveLength(2)

    const images = container.querySelectorAll("img.ui-dcc__look-img")
    expect(images).toHaveLength(2)
    expect(images[0].getAttribute("src")).toBe("/looks/risograph-zine.webp")
    expect(images[1].getAttribute("src")).toBe("/looks/crt-phosphor-terminal.webp")

    // Palette swatch dots rendered inside look cards
    expect(lookCards[0].querySelectorAll(".ui-dcc__swatch")).toHaveLength(4)
    expect(lookCards[1].querySelectorAll(".ui-dcc__swatch")).toHaveLength(4)

    // Peer non-look original visual world renders as a standard option row below the grid
    const originalOption = screen.getByRole("option", { name: /由导演为你原创全新视觉世界/ })
    expect(originalOption.classList.contains("ui-dcc__opt")).toBe(true)
    expect(originalOption.querySelector("img")).toBeNull()

    // Clicking a look card answers with its option id
    fireEvent.click(lookCards[1])
    expect(onAnswer).toHaveBeenCalledWith("crt")

    // Clicking the peer original option answers cleanly
    fireEvent.click(originalOption)
    expect(onAnswer).toHaveBeenCalledWith("original")
  })

  it("supports batch group mode with look cards and records selected option state", () => {
    const onGroupAnswersChange = vi.fn()
    const onGroupSubmit = vi.fn()
    const { container } = render(
      <QuestionDock
        kind="question"
        question="先定方向"
        groupDigest="digest-look-1"
        items={[
          {
            slot: "production_direction",
            question: "选择视觉世界",
            input_kind: "look",
            recommended_id: "zine",
            options: [
              {
                id: "zine",
                label: "孔版蓝图拼贴",
                value: "risograph-zine",
                description: "暖纸与钴蓝拼贴",
                look: zineLook,
              },
              {
                id: "crt",
                label: "CRT 荧光复古终端",
                value: "crt-phosphor-terminal",
                description: "绿屏复古终端",
                look: crtLook,
              },
              {
                id: "original",
                label: "由导演为你原创全新视觉世界",
                value: "original",
                description: "自由定制",
              },
            ],
          },
        ]}
        groupAnswers={[{ slot: "production_direction", kind: "option", option_id: "zine" }]}
        onGroupAnswersChange={onGroupAnswersChange}
        onGroupSubmit={onGroupSubmit}
        options={[]}
        onAnswer={vi.fn()}
        answering={false}
      />,
    )

    const selectedCard = container.querySelector('.ui-dcc__look-card[data-look-id="risograph-zine"]')
    expect(selectedCard).not.toBeNull()
    expect(selectedCard?.hasAttribute("data-selected")).toBe(true)
    expect(selectedCard?.getAttribute("aria-pressed")).toBe("true")

    const crtCard = container.querySelector('.ui-dcc__look-card[data-look-id="crt-phosphor-terminal"]')!
    fireEvent.click(crtCard)
    expect(onGroupAnswersChange).toHaveBeenCalledWith([
      { slot: "production_direction", kind: "option", option_id: "crt" },
    ])
  })
})
