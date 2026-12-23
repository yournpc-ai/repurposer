// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { ComposerModelCatalog } from "@/lib/composerModels"
import { ComposerModelPicker } from "./ComposerModelPicker"

const desktopState = vi.hoisted(() => ({ isDesktop: false }))
vi.mock("@/lib/desktop", async () => {
  const actual = await vi.importActual<typeof import("@/lib/desktop")>("@/lib/desktop")
  return {
    ...actual,
    useDesktopShell: () => ({ isDesktop: desktopState.isDesktop }),
  }
})

const ZH_LABELS: Record<string, string> = {
  "composer.modelPicker.tabs.chat": "对话",
  "composer.modelPicker.tabs.video": "视频",
  "composer.modelPicker.tabs.image": "图片",
  "composer.modelPicker.tabs.audio": "音频",
  "composer.modelPicker.tabs.search": "搜索",
  "composer.modelPicker.music": "音乐",
  "composer.modelPicker.voice": "旁白",
  "composer.modelPicker.asr": "字幕识别",
  "composer.modelPicker.mediaModels.minimaxH3.desc": "电影感镜头与稳定动态",
  "composer.modelPicker.mediaModels.minimaxH3.caption": "768P · 5–6s · 稳定镜头生成",
  "composer.modelPicker.mediaModels.seedance26.desc": "旗舰画质 · 电影级光影与声画同步",
  "composer.modelPicker.mediaModels.seedance26.caption": "旗舰档 · 720P–4K · 原生音轨",
  "composer.modelPicker.mediaModels.seedance20.desc": "性价比首选 · 画面稳定与精准运镜",
  "composer.modelPicker.mediaModels.seedance20.caption": "性价比默认 · 720P/1080P · 原生音轨",
  "composer.modelPicker.mediaModels.seedance20Mini.desc": "原生音轨同步生成",
  "composer.modelPicker.mediaModels.seedance20Mini.caption": "720P · 4–8s · 原生音轨",
  "composer.modelPicker.mediaModels.minimaxH3Image.desc": "原生高清生图 · 高性价比与多图参考",
  "composer.modelPicker.mediaModels.minimaxH3Image.caption": "默认生图 · 支持高清与多图参考",
  "composer.modelPicker.mediaModels.image01.desc": "快速生图与人物参考",
  "composer.modelPicker.mediaModels.image01.caption": "快速生图 · 支持人物参考",
  "composer.modelPicker.mediaModels.gptImage2.desc": "高清细节与文字排版",
  "composer.modelPicker.mediaModels.gptImage2.caption": "高清细节 · 强文字排版",
  "composer.modelPicker.mediaModels.minimalUnderscoreV3.desc": "本地程序化背景铺底",
  "composer.modelPicker.mediaModels.minimalUnderscoreV3.caption": "0 积分 · 代码合成",
  "composer.modelPicker.mediaModels.fasterWhisper.desc": "Rookie 内置语音转写与词轴对齐",
  "composer.modelPicker.mediaModels.fasterWhisper.caption": "0 积分 · 本地自托管识别",
  "composer.modelPicker.mediaModels.music30.desc": "完整编曲与情绪配乐",
  "composer.modelPicker.mediaModels.music30.caption": "高质感编曲 · 适配镜头节奏",
  "composer.modelPicker.mediaModels.speech28Hd.desc": "自然韵律与多语旁白",
  "composer.modelPicker.mediaModels.speech28Hd.caption": "高清人声 · 支持声纹克隆",
  "composer.modelPicker.cloudGroup": "云端",
  "composer.modelPicker.cliGroup": "本机订阅",
  "composer.modelPicker.localGroup": "本机 Key",
  "composer.modelPicker.contextWindow": "上下文",
  "composer.modelPicker.chatCost": "对话消耗",
  "composer.modelPicker.extended": "增强思考",
  "composer.modelPicker.freeChatCredits": "0 积分",
  "composer.modelPicker.cliRate": "0 积分 · 本机订阅",
  "composer.modelPicker.localKeyRate": "0 积分 · 本机 Key",
  "composer.modelPicker.manageLocal": "管理本机模型…",
  "composer.reasoningEffort.title": "思考深度",
  "composer.reasoningEffort.options.low.label": "极速",
  "composer.reasoningEffort.options.medium.label": "均衡",
  "composer.reasoningEffort.options.high.label": "深度",
  "composer.reasoningEffort.options.xhigh.label": "极深",
  "composer.reasoningEffort.options.max.label": "极限",
  "localModels.rescan": "重新扫描",
}

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "zh", resolvedLanguage: "zh" },
    t: (key: string, opts?: Record<string, unknown>) => {
      if (key === "composer.modelPicker.rate") return `${opts?.price} / 1M`
      if (key === "composer.modelPicker.creditRate") return `${opts?.credits} 积分 / 百万输出 tokens`
      if (key === "composer.modelPicker.cliQuotaRate") return `0 积分 · 5h 剩 ${opts?.fiveHour}% · 周剩 ${opts?.weekly}%`
      if (key === "composer.modelPicker.leftPct") return `剩余 ${opts?.pct}%`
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
  desktopState.isDesktop = false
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

    const trigger = screen.getByRole("button", { name: /Claude Sonnet 5.5/ })
    expect(trigger.querySelector(".ui-mdpc__trigger-effort")?.textContent).toBe("深度")
    fireEvent.click(trigger)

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

    const trigger = screen.getByRole("button", { name: /Claude Sonnet 5.5/ })
    expect(trigger.querySelector(".ui-mdpc__trigger-effort")?.textContent).toBe("深度")
    fireEvent.click(trigger)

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

    const trigger = screen.getByRole("button", { name: /Claude Sonnet 5.5/ })
    expect(trigger.querySelector(".ui-mdpc__trigger-effort")?.textContent).toBe("深度")
    fireEvent.click(trigger)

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

    const trigger = screen.getByRole("button", { name: /Claude Sonnet 5.5/ })
    expect(trigger.querySelector(".ui-mdpc__trigger-effort")?.textContent).toBe("深度")
    fireEvent.click(trigger)

    const captionEl = () => container.querySelector(".ui-mdpc__caption") as HTMLElement

    mouseEnter(screen.getByRole("option", { name: /Seedance 2.0 Mini/ }))
    expect(captionEl().textContent).toContain("720P · 4–8s · 原生音轨")

    mouseEnter(screen.getByRole("option", { name: /Minimal Underscore v3/ }))
    expect(captionEl().textContent).toContain("0 积分 · 代码合成")

    mouseEnter(screen.getByRole("option", { name: /Future Music X/ }))
    expect(captionEl().textContent).toContain("acme-audio")
  })

  it("moves thinking switch and effort selector into the hover flyout card while keeping the bottom info footer", () => {
    const selectModel = vi.fn()
    const onEffortChange = vi.fn()
    const { container } = render(
      <ComposerModelPicker
        selection={{
          catalog: CATALOG,
          model: "claude-sonnet-5.5",
          selectModel,
          mediaModels: CATALOG.media,
          selectMediaModel: vi.fn(),
        }}
        effort="high"
        onEffortChange={onEffortChange}
        disabled={false}
        side="bottom"
      />,
    )

    const trigger = screen.getByRole("button", { name: /Claude Sonnet 5.5/ })
    expect(trigger.querySelector(".ui-mdpc__trigger-effort")?.textContent).toBe("深度")
    fireEvent.click(trigger)

    // Main picker popover has NO pinned thinking switch / effort controls, and KEEPS the bottom footer
    expect(screen.queryByRole("switch", { name: "增强思考" })).toBeNull()
    expect(container.querySelector(".ui-mdpc__foot")?.textContent).toContain("↑↓")
    expect(container.querySelector(".ui-mdpc__foot")?.textContent).toContain("↵")

    // Hovering a chat model opens the side flyout card with source pill, context, cost, switch & effort
    mouseEnter(screen.getByRole("option", { name: /GPT-5\.2/ }))
    const flyout = document.querySelector("[data-ui-mdpc-flyout]") as HTMLElement
    expect(flyout).toBeTruthy()
    expect(flyout.textContent).toContain("云端")
    expect(flyout.textContent).toContain("400K")
    expect(flyout.textContent).toContain("$18 / 1M")
    expect(screen.getByRole("switch", { name: "增强思考" }).getAttribute("aria-checked")).toBe("true")

    // Clicking an effort pill selects the hovered model and updates effort (and "极速" isn't duplicated alongside the switch)
    expect(screen.queryByRole("radio", { name: "极速" })).toBeNull()
    fireEvent.click(screen.getByRole("radio", { name: "极限" }))
    expect(selectModel).toHaveBeenCalledWith("gpt-5.2")
    expect(onEffortChange).toHaveBeenCalledWith("max")

    // Hovering a media model hides the chat flyout card
    mouseEnter(screen.getByRole("option", { name: /Seedance 2.0 Mini/ }))
    expect(document.querySelector("[data-ui-mdpc-flyout]")).toBeNull()
  })

  it("shows local CLI subscription (with quota ring) and BYOK groups inside the Chat tab in Desktop mode", () => {
    desktopState.isDesktop = true
    const refreshLocalModels = vi.fn().mockResolvedValue(undefined)
    render(
      <ComposerModelPicker
        selection={{
          catalog: CATALOG,
          localModels: [
            {
              id: "cli:claude-code:claude-sonnet-4-6",
              kind: "cli",
              provider: "claude-code",
              providerName: "Claude Code CLI",
              model: "claude-sonnet-4-6",
              name: "Claude Sonnet 4.6",
              description: "Claude Code subscription · fast coding",
              speed: 4,
              quality: 4.5,
              efforts: ["low", "medium", "high"],
              quota: {
                group: "Claude Code 额度",
                windows: [
                  { label: "5h Window", remainingPct: 72 },
                  { label: "7d Window", remainingPct: 88 },
                ],
              },
            },
            {
              id: "local:deepseek:deepseek-chat",
              kind: "api_key",
              provider: "deepseek",
              providerName: "DeepSeek API",
              model: "deepseek-chat",
              name: "DeepSeek V3 (Key)",
              description: "BYOK local key",
              speed: 4.5,
              quality: 4,
            },
          ],
          refreshLocalModels,
          model: "claude-sonnet-5.5",
          selectModel: vi.fn(),
          mediaModels: CATALOG.media,
          selectMediaModel: vi.fn(),
        }}
        effort="medium"
        onEffortChange={vi.fn()}
        disabled={false}
        side="bottom"
      />,
    )

    const trigger = screen.getByRole("button", { name: /Claude Sonnet 5.5/ })
    expect(trigger.querySelector(".ui-mdpc__trigger-effort")?.textContent).toBe("均衡")
    fireEvent.click(trigger)

    // Still renders all 4 unified tabs
    expect(screen.getAllByRole("tab")).toHaveLength(4)

    // Local subscription renders ABOVE the speed/quality/cost table header, while BYOK and Cloud render BELOW it
    const cliGroupEl = document.querySelector('[data-group-id="cli"]') as HTMLElement
    const tableHeadEl = document.querySelector(".ui-mdpc__head") as HTMLElement
    const byokGroupEl = document.querySelector('[data-group-id="byok"]') as HTMLElement
    const cloudGroupEl = document.querySelector('[data-group-id="cloud"]') as HTMLElement
    expect(cliGroupEl).toBeTruthy()
    expect(tableHeadEl).toBeTruthy()
    expect(byokGroupEl).toBeTruthy()
    expect(cloudGroupEl).toBeTruthy()
    expect(Boolean(cliGroupEl.compareDocumentPosition(tableHeadEl) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
    expect(Boolean(tableHeadEl.compareDocumentPosition(byokGroupEl) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
    expect(Boolean(byokGroupEl.compareDocumentPosition(cloudGroupEl) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
    expect(screen.getByText("本机订阅")).toBeTruthy()
    expect(screen.getByText("本机 Key")).toBeTruthy()
    expect(screen.getByText("云端")).toBeTruthy()
    expect(screen.getByText("72%")).toBeTruthy()
    expect(screen.getByRole("button", { name: "管理本机模型…" })).toBeTruthy()

    // Hovering CLI model shows live quota windows, refresh button, and only CLI-supported efforts
    mouseEnter(screen.getByRole("option", { name: /Claude Sonnet 4\.6/ }))
    const flyout = document.querySelector("[data-ui-mdpc-flyout]") as HTMLElement
    expect(flyout.textContent).toContain("Claude Code CLI")
    expect(flyout.textContent).toContain("Claude Code 额度")
    expect(flyout.textContent).toContain("剩余 72%")
    expect(flyout.textContent).toContain("0 积分")
    expect(screen.queryByRole("radio", { name: "极限" })).toBeNull()
    expect(screen.getByRole("radio", { name: "均衡" })).toBeTruthy()
    expect(screen.getByRole("radio", { name: "深度" })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "重新扫描" }))
    expect(refreshLocalModels).toHaveBeenCalledWith(true)
  })

  it("renders selectable Search tab and switches between MiniMax Search and DeepSeek Search", () => {
    const selectMediaModel = vi.fn()
    const catalogWithSearch = {
      ...CATALOG,
      media: { ...CATALOG.media, search: "minimax-search" },
      media_options: {
        ...CATALOG.media_options,
        search: [
          { id: "minimax-search", label: "MiniMax Search", provider: "minimax" },
          { id: "deepseek-search", label: "DeepSeek Search", provider: "deepseek" },
        ],
      },
    }
    render(
      <ComposerModelPicker
        selection={{
          catalog: catalogWithSearch,
          model: "claude-sonnet-5.5",
          selectModel: vi.fn(),
          mediaModels: { ...catalogWithSearch.media },
          selectMediaModel,
        }}
        effort="medium"
        onEffortChange={vi.fn()}
        disabled={false}
        side="top"
      />,
    )

    fireEvent.click(screen.getByRole("button", { name: /Claude Sonnet 5.5/ }))
    const tabs = screen.getAllByRole("tab")
    expect(tabs).toHaveLength(5)
    fireEvent.click(screen.getByRole("tab", { name: /搜索/ }))
    fireEvent.click(screen.getByRole("option", { name: /DeepSeek Search/ }))
    expect(selectMediaModel).toHaveBeenCalledWith("search", "deepseek-search")
  })

  it("displays promotional discount badge and struck-through original price for discounted models", () => {
    const discountedCatalog: ComposerModelCatalog = {
      ...CATALOG,
      models: ["deepseek-v4.1-flash", "claude-sonnet-5.5"],
      output_usd_per_million: { "deepseek-v4.1-flash": 0.3, "claude-sonnet-5.5": 10.0 },
      output_credits_per_million: { "deepseek-v4.1-flash": 45, "claude-sonnet-5.5": 1500 },
      model_discounts: { "deepseek-v4.1-flash": 0.5 },
      original_output_usd_per_million: { "deepseek-v4.1-flash": 0.6 },
      original_output_credits_per_million: { "deepseek-v4.1-flash": 90 },
    }
    render(
      <ComposerModelPicker
        selection={{
          catalog: discountedCatalog,
          model: "deepseek-v4.1-flash",
          selectModel: vi.fn(),
          mediaModels: { ...discountedCatalog.media },
          selectMediaModel: vi.fn(),
        }}
        effort="medium"
        onEffortChange={vi.fn()}
        disabled={false}
        side="top"
      />,
    )

    fireEvent.click(screen.getByRole("button", { name: /DeepSeek V4\.1 Flash/ }))
    const option = screen.getByRole("option", { name: /DeepSeek V4\.1 Flash/ })
    expect(option.textContent).toContain("5 折")

    fireEvent.pointerEnter(option, { pointerType: "mouse" })
    const hoverCard = screen.getByRole("region", { name: "DeepSeek V4.1 Flash" })
    expect(hoverCard.textContent).toContain("90")
    expect(hoverCard.textContent).toContain("45")
    expect(hoverCard.textContent).toContain("5 折")
  })
})
