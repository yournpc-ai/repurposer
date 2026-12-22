// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { ComposerModelCatalog } from "@/lib/composerModels"
import { ComposerModelPicker } from "./ComposerModelPicker"

const ZH_LABELS: Record<string, string> = {
  "composer.modelPicker.tabs.chat": "对话",
  "composer.modelPicker.tabs.video": "视频",
  "composer.modelPicker.tabs.image": "图片",
  "composer.modelPicker.tabs.audio": "音频",
  "composer.modelPicker.music": "音乐",
  "composer.modelPicker.voice": "旁白",
  "composer.modelPicker.mediaModels.minimaxH3.desc": "电影感镜头与稳定动态",
  "composer.modelPicker.mediaModels.minimaxH3.caption": "768P · 5–6s · 稳定镜头生成",
  "composer.modelPicker.mediaModels.seedance20Mini.desc": "原生音轨同步生成",
  "composer.modelPicker.mediaModels.seedance20Mini.caption": "720P · 4–8s · 原生音轨",
  "composer.modelPicker.mediaModels.image01.desc": "快速生图与人物参考",
  "composer.modelPicker.mediaModels.image01.caption": "快速生图 · 支持人物参考",
  "composer.modelPicker.mediaModels.gptImage2.desc": "高清细节与文字排版",
  "composer.modelPicker.mediaModels.gptImage2.caption": "高清细节 · 强文字排版",
  "composer.modelPicker.mediaModels.minimalUnderscoreV3.desc": "本地程序化背景铺底",
  "composer.modelPicker.mediaModels.minimalUnderscoreV3.caption": "0 积分 · 代码合成",
  "composer.modelPicker.mediaModels.music30.desc": "完整编曲与情绪配乐",
  "composer.modelPicker.mediaModels.music30.caption": "高质感编曲 · 适配镜头节奏",
  "composer.modelPicker.mediaModels.speech28Hd.desc": "自然韵律与多语旁白",
  "composer.modelPicker.mediaModels.speech28Hd.caption": "高清人声 · 支持声纹克隆",
}

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "zh", resolvedLanguage: "zh" },
    t: (key: string, opts?: Record<string, unknown>) => {
      if (key === "composer.modelPicker.rate") return `${opts?.price} / 1M`
      return ZH_LABELS[key] ?? key
    },
  }),
}))

const CATALOG: ComposerModelCatalog = {
  models: [
    "MiniMax-M4",
    "DeepSeek-Flash",
    "MiniMax-M3.1-Flash",
    "deepseek-v4.1-flash",
    "claude-sonnet-5.5",
    "claude-opus-5.5",
    "gpt-5.2",
    "gemini-4-neon",
  ],
  output_usd_per_million: {
    "MiniMax-M4": 1.2,
    "DeepSeek-Flash": 0.4,
    "MiniMax-M3.1-Flash": 0.2,
    "deepseek-v4.1-flash": 0.4,
    "claude-sonnet-5.5": 15,
    "claude-opus-5.5": 25,
    "gpt-5.2": 18,
    "gemini-4-neon": 12,
  },
  default_model: "claude-sonnet-5.5",
  media: {
    music: "minimal-underscore-v3",
    video: "MiniMax-H3",
    voice: "speech-2.8-hd",
    image: "image-01",
  },
  media_options: {
    image: [
      { id: "image-01", label: "Image 01", provider: "minimax" },
      { id: "gpt-image-2", label: "GPT Image 2", provider: "b.ai" },
    ],
    video: [
      { id: "MiniMax-H3", label: "Hailuo H3", provider: "minimax" },
      { id: "seedance-2.0-mini", label: "Seedance 2.0 Mini", provider: "b.ai" },
    ],
    music: [{ id: "minimal-underscore-v3", label: "Minimal Underscore v3", provider: "programmatic" }],
    voice: [{ id: "speech-2.8-hd", label: "Speech 2.8 HD", provider: "minimax" }],
  },
}

function mouseEnter(element: HTMLElement) {
  const event = new MouseEvent("pointerover", { bubbles: true, cancelable: true })
  Object.defineProperty(event, "pointerType", { value: "mouse" })
  fireEvent(element, event)
}

function setMetric(element: HTMLElement, prop: "offsetTop" | "scrollTop" | "scrollHeight" | "clientHeight", value: number) {
  Object.defineProperty(element, prop, { value, configurable: true })
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    media: "",
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe("ComposerModelPicker", () => {
  it("renders all 4 top-level type tabs with media counts and removes old collapsible media toggle", () => {
    render(
      <ComposerModelPicker
        selection={{
          catalog: CATALOG,
          model: "claude-sonnet-5.5",
          selectModel: vi.fn(),
          mediaModels: CATALOG.media,
          selectMediaModel: vi.fn(),
        }}
        effort="high"
        onEffortChange={vi.fn()}
        disabled={false}
        side="bottom"
      />,
    )

    fireEvent.click(screen.getByRole("button", { name: /Claude Sonnet 5.5/ }))

    const tabs = screen.getAllByRole("tab")
    expect(tabs).toHaveLength(4)
    expect(tabs[0].textContent).toBe("对话")
    expect(tabs[0].getAttribute("aria-selected")).toBe("true")
    expect(tabs[1].textContent).toBe("视频2")
    expect(tabs[2].textContent).toBe("图片2")
    expect(tabs[3].textContent).toBe("音频2")

    // Old collapsible mediaDetails disclosure is completely removed
    expect(screen.queryByRole("button", { name: "composer.modelPicker.media" })).toBeNull()

    // Unified list contains all 8 chat + 2 video + 2 image + 2 audio options
    const options = screen.getAllByRole("option")
    expect(options).toHaveLength(14)
    expect(screen.getByRole("option", { name: /DeepSeek V4.1 Flash, composer\.modelPicker\.deepseekV41Flash/ })).toBeTruthy()
    expect(screen.getByRole("option", { name: /Claude Opus 5.5, composer\.modelPicker\.claudeOpus55/ })).toBeTruthy()
    expect(screen.getByRole("option", { name: /GPT-5.2, composer\.modelPicker\.gpt52/ })).toBeTruthy()
    expect(screen.getByRole("option", { name: /Gemini 4 Neon, composer\.modelPicker\.gemini4Neon/ })).toBeTruthy()
    expect(screen.getByRole("option", { name: /Seedance 2.0 Mini, 原生音轨同步生成/ })).toBeTruthy()
    expect(screen.getByRole("option", { name: /GPT Image 2, 高清细节与文字排版/ })).toBeTruthy()
    expect(screen.getByRole("option", { name: /Minimal Underscore v3, 本地程序化背景铺底/ })).toBeTruthy()
    expect(screen.getByRole("option", { name: /Speech 2.8 HD, 自然韵律与多语旁白/ })).toBeTruthy()
  })

  it("jumps to the target section anchor when clicking a tab or navigating with arrows", () => {
    const { container } = render(
      <ComposerModelPicker
        selection={{
          catalog: CATALOG,
          model: "claude-sonnet-5.5",
          selectModel: vi.fn(),
          mediaModels: CATALOG.media,
          selectMediaModel: vi.fn(),
        }}
        effort="high"
        onEffortChange={vi.fn()}
        disabled={false}
        side="bottom"
      />,
    )

    fireEvent.click(screen.getByRole("button", { name: /Claude Sonnet 5.5/ }))

    const listEl = screen.getByRole("listbox")
    const scrollToSpy = vi.fn()
    Object.defineProperty(listEl, "scrollTo", { value: scrollToSpy, configurable: true })

    setMetric(container.querySelector('[data-section-id="chat"]') as HTMLElement, "offsetTop", 0)
    setMetric(container.querySelector('[data-section-id="video"]') as HTMLElement, "offsetTop", 380)
    setMetric(container.querySelector('[data-section-id="image"]') as HTMLElement, "offsetTop", 520)
    setMetric(container.querySelector('[data-section-id="audio"]') as HTMLElement, "offsetTop", 660)

    const imageTab = screen.getByRole("tab", { name: /图片/ })
    fireEvent.click(imageTab)
    expect(imageTab.getAttribute("aria-selected")).toBe("true")
    expect(scrollToSpy).toHaveBeenCalledWith({ top: 516, behavior: "smooth" })

    const videoTab = screen.getByRole("tab", { name: /视频/ })
    fireEvent.click(videoTab)
    expect(videoTab.getAttribute("aria-selected")).toBe("true")
    expect(scrollToSpy).toHaveBeenCalledWith({ top: 376, behavior: "smooth" })

    // Left/Right arrow navigation on tablist
    fireEvent.keyDown(videoTab, { key: "ArrowRight" })
    expect(imageTab.getAttribute("aria-selected")).toBe("true")
    fireEvent.keyDown(imageTab, { key: "ArrowRight" })
    const audioTab = screen.getByRole("tab", { name: /音频/ })
    expect(audioTab.getAttribute("aria-selected")).toBe("true")
    expect(scrollToSpy).toHaveBeenCalledWith({ top: 656, behavior: "smooth" })
  })

  it("auto-tracks the active tab when manually scrolling the list via scroll-spy", () => {
    const { container } = render(
      <ComposerModelPicker
        selection={{
          catalog: CATALOG,
          model: "claude-sonnet-5.5",
          selectModel: vi.fn(),
          mediaModels: CATALOG.media,
          selectMediaModel: vi.fn(),
        }}
        effort="high"
        onEffortChange={vi.fn()}
        disabled={false}
        side="bottom"
      />,
    )

    fireEvent.click(screen.getByRole("button", { name: /Claude Sonnet 5.5/ }))

    const listEl = screen.getByRole("listbox")
    setMetric(listEl, "scrollHeight", 1000)
    setMetric(listEl, "clientHeight", 320)
    setMetric(container.querySelector('[data-section-id="chat"]') as HTMLElement, "offsetTop", 0)
    setMetric(container.querySelector('[data-section-id="video"]') as HTMLElement, "offsetTop", 380)
    setMetric(container.querySelector('[data-section-id="image"]') as HTMLElement, "offsetTop", 520)
    setMetric(container.querySelector('[data-section-id="audio"]') as HTMLElement, "offsetTop", 660)

    const chatTab = screen.getByRole("tab", { name: /对话/ })
    const videoTab = screen.getByRole("tab", { name: /视频/ })
    const imageTab = screen.getByRole("tab", { name: /图片/ })
    const audioTab = screen.getByRole("tab", { name: /音频/ })

    setMetric(listEl, "scrollTop", 370)
    fireEvent.scroll(listEl)
    expect(videoTab.getAttribute("aria-selected")).toBe("true")
    expect(chatTab.getAttribute("aria-selected")).toBe("false")

    setMetric(listEl, "scrollTop", 510)
    fireEvent.scroll(listEl)
    expect(imageTab.getAttribute("aria-selected")).toBe("true")

    // Near bottom forces last section active
    setMetric(listEl, "scrollTop", 676)
    fireEvent.scroll(listEl)
    expect(audioTab.getAttribute("aria-selected")).toBe("true")
  })

  it("keeps popover open when picking media models and closes when picking a chat model", () => {
    const selectModel = vi.fn()
    const selectMediaModel = vi.fn()
    render(
      <ComposerModelPicker
        selection={{
          catalog: CATALOG,
          model: "claude-sonnet-5.5",
          selectModel,
          mediaModels: CATALOG.media,
          selectMediaModel,
        }}
        effort="high"
        onEffortChange={vi.fn()}
        disabled={false}
        side="bottom"
      />,
    )

    const trigger = screen.getByRole("button", { name: /Claude Sonnet 5.5/ })
    fireEvent.click(trigger)

    fireEvent.click(screen.getByRole("option", { name: /GPT Image 2/ }))
    expect(selectMediaModel).toHaveBeenCalledWith("image", "gpt-image-2")
    expect(trigger.getAttribute("aria-expanded")).toBe("true")

    fireEvent.click(screen.getByRole("option", { name: /Seedance 2.0 Mini/ }))
    expect(selectMediaModel).toHaveBeenCalledWith("video", "seedance-2.0-mini")
    expect(trigger.getAttribute("aria-expanded")).toBe("true")

    fireEvent.click(screen.getByRole("option", { name: /GPT-5\.2/ }))
    expect(selectModel).toHaveBeenCalledWith("gpt-5.2")
    expect(trigger.getAttribute("aria-expanded")).toBe("false")
  })

  it("updates the bottom Swap caption when hovering media models and falls back for unknown IDs", () => {
    const catalogWithFutureMusic: ComposerModelCatalog = {
      ...CATALOG,
      media_options: {
        ...CATALOG.media_options,
        music: [
          ...(CATALOG.media_options?.music ?? []),
          { id: "future-music-x", label: "Future Music X", provider: "acme-audio" },
        ],
      },
    }
    const { container } = render(
      <ComposerModelPicker
        selection={{
          catalog: catalogWithFutureMusic,
          model: "claude-sonnet-5.5",
          selectModel: vi.fn(),
          mediaModels: catalogWithFutureMusic.media,
          selectMediaModel: vi.fn(),
        }}
        effort="high"
        onEffortChange={vi.fn()}
        disabled={false}
        side="bottom"
      />,
    )

    fireEvent.click(screen.getByRole("button", { name: /Claude Sonnet 5.5/ }))

    const captionEl = () => container.querySelector(".ui-mdpc__caption") as HTMLElement

    mouseEnter(screen.getByRole("option", { name: /Seedance 2.0 Mini/ }))
    expect(captionEl().textContent).toContain("720P · 4–8s · 原生音轨")

    mouseEnter(screen.getByRole("option", { name: /Minimal Underscore v3/ }))
    expect(captionEl().textContent).toContain("0 积分 · 代码合成")

    mouseEnter(screen.getByRole("option", { name: /Future Music X/ }))
    expect(captionEl().textContent).toContain("acme-audio")
  })
})
