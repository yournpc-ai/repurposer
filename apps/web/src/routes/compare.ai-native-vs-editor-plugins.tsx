import { createFileRoute, Link, useNavigate } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"

import { LogoMark } from "@/components/LogoMark"
import { Badge } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { Card, CardContent, CardHeader } from "@/components/ui/card-clean"
import { ArrowLeft, ArrowUpRight, Plus } from "@/components/ui/icons"
import { useAuth } from "@/lib/auth-context"
import { SITE_URL } from "@/lib/publicSite"

const PAGE_PATH = "/compare/ai-native-vs-editor-plugins"
const PAGE_TITLE =
  "AI-Native Video Engine vs. Bolting MCP onto After Effects, Premiere & CapCut — Rookie"
const PAGE_DESCRIPTION =
  "Why an AI-native cloud video engine with built-in AE-class motion graphics, DaVinci-class color grading, and four-bus audio beats fragile MCP plugins wrapped around local desktop editors."

const COMPARISON_ROWS_EN = [
  {
    dimension: "Local software & licenses",
    rookie: "None — 100% cloud browser Studio. Zero local installs or Adobe/CapCut licenses.",
    plugins: "Must install and license AE, Premiere, DaVinci, or CapCut locally on a capable machine.",
    ffmpeg: "Local FFmpeg / Python / Playwright setup required.",
  },
  {
    dimension: "AI control reliability",
    rookie: "Engine built from day one for atomic, typed timeline operations and millisecond beat/word sync.",
    plugins: "AI operates human-oriented GUIs and fragile plugin bridges blind—prone to broken layouts and wasted runs.",
    ffmpeg: "Deterministic for simple trims, but multi-layer filter_complex graphs break easily.",
  },
  {
    dimension: "Motion design & compositing",
    rookie: "Built-in 3D typography, Swiss grids, SVG/D3/WebGL shaders, track mattes, corner-pin tracking, and zero-credit subject matting.",
    plugins: "Relies on brittle ExtendScript / plugin macros or preset templates.",
    ffmpeg: "No native motion design, matting, or spatial compositing.",
  },
  {
    dimension: "Color grading & sound mixing",
    rookie: "Built-in three-way film grading (halation, bloom, grain) + four-bus audio (dialogue, music, SFX, foley) with auto-ducking & J/L-cuts.",
    plugins: "Color and multi-bus audio are rarely controllable cleanly through external editor MCP wrappers.",
    ffmpeg: "Complex manual filter chains; hard to tune by ear.",
  },
  {
    dimension: "Visual QA & revisions",
    rookie: "Automatic sampled-frame & audio-level review + interactive Studio player with box/timestamp notes and immutable v1/v2 versions.",
    plugins: "Mostly blind execution; open desktop app manually to spot overlapped captions or mistimed cuts.",
    ffmpeg: "Re-render entire MP4 locally to inspect changes.",
  },
  {
    dimension: "External MCP dependency",
    rookie: "Not required. Works directly in browser; optional Streamable HTTP MCP exposes 50 native tools (0 Rookie credits) to Claude Code & Codex.",
    plugins: "Mandatory glue layer just to connect an LLM to a desktop editor.",
    ffmpeg: "Shell execution inside a coding agent.",
  },
] as const

const COMPARISON_ROWS_ZH = [
  {
    dimension: "本地软件与正版成本",
    rookie: "零安装——纯云端浏览器 Studio，无需购买或破解 AE / PR / 达芬奇 / 剪映。",
    plugins: "必须在本地安装并维护正版（或断网破解）AE / PR / 达芬奇 / 剪映，吃本地显卡与内存。",
    ffmpeg: "需本地配置 FFmpeg / Python / Playwright 环境。",
  },
  {
    dimension: "AI 操控可靠性（大脑与手脚）",
    rookie: "从底层即为 AI 原子化时间线操作设计，毫秒级对齐鼓点与词级时间戳。",
    plugins: "大模型隔着插件盲操给人类设计的 GUI 软件，常见「顶级理解配侏儒手脚」、易报错、双重耗额度。",
    ffmpeg: "简单裁剪很稳，但复杂多层滤镜图极易出错。",
  },
  {
    dimension: "AE 级动效与合成",
    rookie: "原生内置 3D 字体、动态排版、SVG/D3/WebGL 着色器、轨道遮罩、平面运动追踪与零积分主体抠像。",
    plugins: "依赖脆弱的 ExtendScript 脚本文本或受限的预设模板。",
    ffmpeg: "不具备原生动态图形、抠像与空间合成能力。",
  },
  {
    dimension: "达芬奇级调色与四轨混音",
    rookie: "原生内置三路电影调色（光晕/颗粒/局部调色）+ 人声/音乐/音效/环境音四轨自动闪避与 J/L-cut。",
    plugins: "多数外部剪辑软件 MCP 很难精细操控多轨混音与专业调色节点。",
    ffmpeg: "需要手写极难调试的音频滤镜链，无法边听边调。",
  },
  {
    dimension: "视觉审片与局部改稿",
    rookie: "内置抽帧画质与响度审片 + 云端 Studio 播放器支持框选画面/按时间戳改稿，保留历史版本对比。",
    plugins: "基本盲剪，需自己切回桌面软件手动排查字幕遮挡或切点错位。",
    ffmpeg: "每次改动都得本地重新渲染整条 MP4 再人工检查。",
  },
  {
    dimension: "是否必须外接 MCP",
    rookie: "不需要——网页端开箱即用；同时可选提供 50 个零积分原生工具的 Remote MCP 供 Claude Code / Codex 调用。",
    plugins: "必须靠 MCP / 插件胶水才能把 AI 接到桌面剪辑软件上。",
    ffmpeg: "需在本地 Coding Agent 终端里跑命令行脚本。",
  },
] as const

const BUILTIN_STACK_EN = [
  {
    replaces: "Instead of After Effects plugins",
    title: "Built-in Motion Design & Compositing",
    body: "3D kinetic typography, Swiss dynamic grids, SVG/D3 data visuals, Canvas2D & WebGL shaders, layered track mattes, planar corner-pin tracking, and zero-credit subject matting.",
  },
  {
    replaces: "Instead of DaVinci Resolve nodes",
    title: "Built-in Film Optics & Color Grading",
    body: "Three-way color grading, film halation, bloom, grain, tactile textures, speed ramps, whip transitions, and localized power-window adjustments.",
  },
  {
    replaces: "Instead of Premiere / Audition",
    title: "Built-in Four-Bus Sound Engine",
    body: "Dedicated dialogue, beat-synced music, SFX, and foley buses with automatic voice ducking, J/L-cut audio overlap, and loudness QA.",
  },
  {
    replaces: "Instead of manual screen capture",
    title: "Built-in 60fps Web UI Capture",
    body: "Paste a product URL to capture pixel-sharp 60fps UI views via Playwright directly into the timeline—no screen-recorder juggling.",
  },
] as const

const BUILTIN_STACK_ZH = [
  {
    replaces: "替代外挂 AE",
    title: "原生内置动效与视觉合成",
    body: "3D 空间字体、动态排版、SVG/D3 数据可视化、Canvas2D/WebGL 着色器、分层遮罩、运动与平面追踪、零积分主体抠像。",
  },
  {
    replaces: "替代外挂达芬奇",
    title: "原生内置电影光学与调色",
    body: "三路电影调色、胶片光晕（Halation）、柔光、胶片颗粒、变速曲线、甩镜转场与局部 Power Window 调色。",
  },
  {
    replaces: "替代外挂 PR / Audition",
    title: "原生内置四轨专业混音引擎",
    body: "人声旁白、鼓点对齐配乐、音效、环境音四总线独立编排，自动人声闪避、J/L-cut 声画交错与响度校验。",
  },
  {
    replaces: "替代手动录屏拼接",
    title: "原生内置 60fps 网页界面采集",
    body: "贴上产品官网链接即可用 Playwright 直接采集 60fps 清晰界面画面进入时间线，界面更新只需局部替换几秒。",
  },
] as const

const FAQ_EN = [
  {
    q: "Do I need After Effects, Premiere Pro, DaVinci Resolve, or CapCut installed to use Rookie?",
    a: "No. Rookie runs entirely in the cloud with its own AI-native rendering, motion design, compositing, grading, and four-bus audio engine. You do not need any local desktop editor or external-editor MCP plugin installed.",
  },
  {
    q: "Why does connecting ChatGPT or Claude to CapCut / AE via MCP often produce disappointing edits?",
    a: "Traditional editors were designed for human mouse-and-keyframe interaction, not LLM tool calls. Bolting an agent onto them via MCP creates a blind-agent bottleneck: limited state visibility, brittle UI/script bridges, local licensing friction, and high token burn without visual frame verification.",
  },
  {
    q: "Wait—doesn't Rookie also offer an MCP server? How is that different?",
    a: "Yes, and the direction is the opposite: external-editor MCP tries to puppet legacy local software (AE/PR/CapCut). Rookie's optional MCP server exposes Rookie's own AI-native cloud engine (50 zero-credit tools) directly to Claude Code, Codex, or Cursor—so you still need zero local editing software, and every change opens in Studio with audio and sampled-frame review.",
  },
  {
    q: "When should I still use local After Effects, Premiere, or DaVinci Resolve?",
    a: "Keep traditional desktop NLEs when you are finishing broadcast/cinema features requiring custom third-party VFX plugins (like Red Giant or Nuke pipelines), working with multi-terabyte local RAW cinema footage, or delivering native .prproj/.aep handoff files to a post house.",
  },
] as const

const FAQ_ZH = [
  {
    q: "使用 Rookie 需要在本地安装 AE、PR、达芬奇或剪映吗？",
    a: "完全不需要。Rookie 是纯云端 AI 原生视频引擎，动效、合成、抠像、追踪、电影调色和四轨混音全部内置在引擎里，无需安装任何本地专业软件，也不需要配置外部剪辑软件的 MCP 插件。",
  },
  {
    q: "为什么把 ChatGPT / Claude 用 MCP 接到剪映或本地 AE 上，经常剪得很差还狂烧额度？",
    a: "传统软件是为人类点鼠标、K 关键帧设计的。用 MCP 强行外挂大模型去操控它们，模型看不到真实成片画面反馈（盲剪），接口覆盖残缺，还要叠加本地软件授权/性能门槛和上下文 Token 黑洞。",
  },
  {
    q: "Rookie 自己不也提供 MCP 吗？和剪映/AE MCP 有什么区别？",
    a: "方向完全相反：剪映/AE MCP 是把 AI 外挂到笨重的传统本地软件上；而 Rookie 本身就是 AI 原生云端引擎——你在网页端无需 MCP 就能直接用；如果你习惯在 Claude Code / Codex 里工作，也可以可选地用 Rookie MCP 零积分直调这套云端原生引擎的 50 个工具，依然不需要装任何本地软件。",
  },
  {
    q: "什么情况下还是应该用本地 AE、PR 或达芬奇？",
    a: "如果你在做院线/广电级长片、需要处理数 TB 本地 RAW 摄影机素材、依赖特定第三方本地特效插件，或者客户要求交付原生 .aep / .prproj 工程文件，传统本地软件依然更合适。",
  },
] as const

function buildStructuredData(): string {
  const canonicalUrl = `${SITE_URL}${PAGE_PATH}`
  const graph = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Article",
        "@id": `${canonicalUrl}#article`,
        headline: PAGE_TITLE,
        description: PAGE_DESCRIPTION,
        url: canonicalUrl,
        inLanguage: "en-US",
        datePublished: "2026-12-28",
        dateModified: "2026-12-28",
        author: { "@id": `${SITE_URL}/#organization` },
        publisher: { "@id": `${SITE_URL}/#organization` },
        about: { "@id": `${SITE_URL}/#software` },
      },
      {
        "@type": "FAQPage",
        "@id": `${canonicalUrl}#faq`,
        mainEntity: FAQ_EN.map((item) => ({
          "@type": "Question",
          name: item.q,
          acceptedAnswer: {
            "@type": "Answer",
            text: item.a,
          },
        })),
      },
      {
        "@type": "BreadcrumbList",
        "@id": `${canonicalUrl}#breadcrumb`,
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Home", item: `${SITE_URL}/` },
          {
            "@type": "ListItem",
            position: 2,
            name: "AI-Native Engine vs. Editor Plugins",
            item: canonicalUrl,
          },
        ],
      },
    ],
  }
  return JSON.stringify(graph).replace(/</g, "\\u003c")
}

export const Route = createFileRoute("/compare/ai-native-vs-editor-plugins")({
  head: () => {
    const canonicalUrl = `${SITE_URL}${PAGE_PATH}`
    return {
      links: [{ rel: "canonical", href: canonicalUrl }],
      meta: [
        { title: PAGE_TITLE },
        { name: "description", content: PAGE_DESCRIPTION },
        { property: "og:type", content: "article" },
        { property: "og:site_name", content: "Rookie" },
        { property: "og:url", content: canonicalUrl },
        { property: "og:title", content: PAGE_TITLE },
        { property: "og:description", content: PAGE_DESCRIPTION },
        { property: "og:image", content: `${SITE_URL}/og.png` },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: PAGE_TITLE },
        { name: "twitter:description", content: PAGE_DESCRIPTION },
        { name: "twitter:image", content: `${SITE_URL}/og.png` },
      ],
      scripts: [
        {
          type: "application/ld+json",
          children: buildStructuredData(),
        },
      ],
    }
  },
  component: CompareAiNativePage,
})

function CompareAiNativePage() {
  const { t, i18n } = useTranslation()
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? "en").toLowerCase().startsWith("zh")
  const { isAuthenticated, setLoginOpen } = useAuth()
  const navigate = useNavigate()

  const handleOpenStudio = () => {
    if (isAuthenticated) void navigate({ to: "/home" })
    else setLoginOpen(true)
  }

  const rows = isZh ? COMPARISON_ROWS_ZH : COMPARISON_ROWS_EN
  const stack = isZh ? BUILTIN_STACK_ZH : BUILTIN_STACK_EN
  const faqs = isZh ? FAQ_ZH : FAQ_EN

  return (
    <div className="min-h-svh bg-background text-foreground">
      <header className="border-b border-border/60">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-5 py-4 sm:px-8">
          <div className="flex items-center gap-3">
            <Link
              to="/"
              className="inline-flex items-center gap-2 text-sm font-semibold tracking-tight text-foreground transition-opacity hover:opacity-80"
            >
              <LogoMark className="size-5" />
              <span>Rookie</span>
            </Link>
            <span className="text-border">/</span>
            <span className="text-sm text-muted-foreground">
              {t("landing.footerItems.compare")}
            </span>
          </div>
          <div className="flex items-center gap-3">
            <Link
              to="/gallery"
              className="hidden text-sm text-muted-foreground transition-colors hover:text-foreground sm:inline-flex"
            >
              {t("landing.footerItems.gallery")}
            </Link>
            <Link
              to="/mcp"
              className="hidden text-sm text-muted-foreground transition-colors hover:text-foreground sm:inline-flex"
            >
              {t("landing.footerItems.mcp")}
            </Link>
            <Button variant="primary" size="sm" onClick={handleOpenStudio}>
              {isZh ? "打开 Studio" : "Open Studio"}
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-14 px-5 py-12 sm:px-8 sm:py-16">
        {/* BLUF Hero */}
        <section className="space-y-5">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft className="size-4" />
            <span>{t("nav.home")}</span>
          </Link>

          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="neutral" size="md">
              {isZh ? "架构对比 · 2026 年 12 月更新" : "Architecture comparison · Updated Dec 2026"}
            </Badge>
            <Badge tone="success" size="md">
              {isZh ? "无需本地安装 AE / PR / 剪映" : "Zero local Adobe / CapCut install"}
            </Badge>
          </div>

          <h1 className="max-w-3xl text-3xl font-normal tracking-[-0.03em] leading-[1.16] sm:text-5xl">
            {isZh
              ? "AI 原生内置专业引擎，vs. 用 MCP / 插件外接 AE、PR 或剪映"
              : "AI-native video engine vs. bolting MCP onto After Effects, Premiere & CapCut"}
          </h1>

          {/* BLUF Summary Card */}
          <Card as="section" aria-label={isZh ? "核心结论" : "Bottom line"}>
            <CardHeader
              title={isZh ? "一句话结论（BLUF）" : "Bottom line up front"}
              titleAs="h2"
            />
            <CardContent>
              <p className="text-sm leading-relaxed text-muted-foreground sm:text-base">
                {isZh
                  ? "把大模型通过 MCP 或插件外挂到剪映、AE、PR、达芬奇，本质上是在让顶级理解能力隔着脆弱接口盲操给人类设计的软件——本地仍要装软件、易出错、双重耗额度。Rookie 走的是另一条路：把 AE 级动态视觉与合成、达芬奇级电影调色、专业四轨混音和 60fps 网页采集直接 AI 原生内置在云端引擎中，无需任何本地专业软件或外部剪辑软件 MCP 胶水，浏览器开箱即用。"
                  : "Bolting an LLM onto CapCut, After Effects, Premiere, or DaVinci via MCP plugins pairs strong reasoning with brittle, blind control over human-designed GUIs—while still forcing you to install and license heavy desktop apps. Rookie takes the AI-native path: After Effects–class motion design and compositing, DaVinci-class film grading, four-bus audio mixing, and 60fps web capture are built directly into one cloud engine—no local editor install or external-editor MCP glue required."}
              </p>
            </CardContent>
          </Card>

          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <Button variant="primary" size="lg" onClick={handleOpenStudio}>
              {isZh ? "在浏览器直接试用 Rookie" : "Try Rookie in browser"}
            </Button>
            <Link to="/gallery">
              <Button variant="secondary" size="lg" iconRight={<ArrowUpRight className="size-3.5" />}>
                {isZh ? "看真实成片画廊" : "Watch real films"}
              </Button>
            </Link>
          </div>
        </section>

        {/* Structured Comparison Table */}
        <section
          aria-labelledby="compare-table-heading"
          className="space-y-4 border-t border-border/60 pt-10"
        >
          <h2
            id="compare-table-heading"
            className="text-xl font-normal tracking-[-0.02em] sm:text-2xl"
          >
            {isZh ? "三种 AI 视频剪辑架构横评" : "Side-by-side comparison"}
          </h2>

          <div className="overflow-x-auto rounded-[var(--aui-radius-lg)] border border-border/80 bg-card/40">
            <table className="w-full min-w-[640px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-border/80 text-xs text-muted-foreground">
                  <th className="w-[18%] px-4 py-3 font-medium">
                    {isZh ? "对比维度" : "Dimension"}
                  </th>
                  <th className="w-[30%] px-4 py-3 font-medium text-foreground">
                    {isZh ? "Rookie（AI 原生云端引擎）" : "Rookie (AI-Native Cloud Engine)"}
                  </th>
                  <th className="w-[28%] px-4 py-3 font-medium">
                    {isZh ? "外接 AE / PR / 剪映 MCP 插件" : "External-Editor MCP (AE / PR / CapCut)"}
                  </th>
                  <th className="w-[24%] px-4 py-3 font-medium">
                    {isZh ? "本地 Agent + FFmpeg" : "Local Agent + FFmpeg"}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {rows.map((row) => (
                  <tr key={row.dimension} className="align-top">
                    <td className="px-4 py-3.5 font-medium text-foreground">{row.dimension}</td>
                    <td className="px-4 py-3.5 text-foreground">{row.rookie}</td>
                    <td className="px-4 py-3.5 text-muted-foreground">{row.plugins}</td>
                    <td className="px-4 py-3.5 text-muted-foreground">{row.ffmpeg}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Built-in Pro Capabilities Grid */}
        <section
          aria-labelledby="builtin-stack-heading"
          className="space-y-4 border-t border-border/60 pt-10"
        >
          <div>
            <h2
              id="builtin-stack-heading"
              className="text-xl font-normal tracking-[-0.02em] sm:text-2xl"
            >
              {isZh
                ? "无需本地安装专业软件，Rookie 原生内置了什么？"
                : "What Rookie builds natively—with no desktop suite required"}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {isZh
                ? "所有能力统一在同一条云端可编辑时间线上，既可对话驱动，也可抽帧审片与逐秒精修。"
                : "Every layer lives on one editable cloud timeline with sampled-frame QA and timestamp-level revisions."}
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {stack.map((item) => (
              <Card key={item.title} as="article">
                <CardHeader
                  title={item.title}
                  titleAs="h3"
                  action={
                    <Badge tone="neutral" size="sm">
                      {item.replaces}
                    </Badge>
                  }
                />
                <CardContent>
                  <p className="text-sm leading-relaxed text-muted-foreground">{item.body}</p>
                </CardContent>
              </Card>
            ))}
          </div>
        </section>

        {/* Honest Decision Guide */}
        <section
          aria-labelledby="when-to-choose-heading"
          className="space-y-4 border-t border-border/60 pt-10"
        >
          <h2
            id="when-to-choose-heading"
            className="text-xl font-normal tracking-[-0.02em] sm:text-2xl"
          >
            {isZh ? "什么时候选 Rookie，什么时候留用传统桌面软件？" : "When to choose which"}
          </h2>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <Card as="article">
              <CardHeader
                title={isZh ? "适合选择 Rookie 的场景" : "Choose Rookie when…"}
                titleAs="h3"
                action={<Badge tone="success" size="sm">AI-native</Badge>}
              />
              <CardContent>
                <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-muted-foreground">
                  {isZh ? (
                    <>
                      <li>你需要快速交付产品发布片、SaaS 演示、3D 动态视觉、口播精剪或旅拍蒙太奇，不想折腾本地 AE/PR 授权和插件环境。</li>
                      <li>你厌倦了“AI 盲剪完一团糟”，希望有抽帧审片、框选画面改稿和历史版本对比。</li>
                      <li>你也用 Claude Code / Codex，想零积分直调专业云端视频引擎而不是写易碎的 FFmpeg 滤镜脚本。</li>
                    </>
                  ) : (
                    <>
                      <li>You want agency-grade product launch films, SaaS demos, kinetic typography, talking-head edits, or travel montages without installing Adobe or CapCut.</li>
                      <li>You want sampled-frame visual QA, box/timestamp revisions, and immutable version history in one cloud workspace.</li>
                      <li>You use Claude Code or Codex and want 50 zero-credit native timeline tools instead of fragile local editor plugins or FFmpeg scripts.</li>
                    </>
                  )}
                </ul>
              </CardContent>
            </Card>

            <Card as="article">
              <CardHeader
                title={isZh ? "依然适合传统桌面软件的场景" : "Stay on desktop NLEs / FFmpeg when…"}
                titleAs="h3"
              />
              <CardContent>
                <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-muted-foreground">
                  {isZh ? (
                    <>
                      <li>你只需要做一次简单的本地裁剪、转码或批量提取音频——本地 FFmpeg 最快最省。</li>
                      <li>你在制作院线长片、依赖多 TB 本地 RAW 素材或特定第三方本地 VFX 插件，且必须交付原生 .aep / .prproj 工程。</li>
                    </>
                  ) : (
                    <>
                      <li>You only need a deterministic local trim, format conversion, or audio extraction—plain FFmpeg is faster.</li>
                      <li>You are finishing cinema/broadcast features with multi-terabyte local RAW media, custom third-party VFX plugins, or native .aep/.prproj handoff requirements.</li>
                    </>
                  )}
                </ul>
              </CardContent>
            </Card>
          </div>
        </section>

        {/* FAQ */}
        <section
          aria-labelledby="compare-faq-heading"
          className="space-y-4 border-t border-border/60 pt-10"
        >
          <h2
            id="compare-faq-heading"
            className="text-xl font-normal tracking-[-0.02em] sm:text-2xl"
          >
            {isZh ? "常见问题" : "FAQ"}
          </h2>
          <div className="divide-y divide-border/60 border-t border-b border-border/60">
            {faqs.map((item, idx) => (
              <details key={item.q} open={idx === 0} className="group py-4 sm:py-5">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-sm font-medium text-foreground [&::-webkit-details-marker]:hidden">
                  <span>{item.q}</span>
                  <Plus className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 group-open:rotate-45 group-open:text-foreground" />
                </summary>
                <p className="mt-2.5 pr-8 text-sm leading-relaxed text-muted-foreground">
                  {item.a}
                </p>
              </details>
            ))}
          </div>
        </section>

        {/* Cross-links */}
        <section className="flex flex-col items-start justify-between gap-4 rounded-xl border border-border/60 bg-card/40 p-6 sm:flex-row sm:items-center">
          <div className="space-y-1">
            <h2 className="text-base font-medium">
              {isZh
                ? "想把这套 AI 原生引擎接进 Claude Code 或 Codex？"
                : "Want to drive this AI-native engine from Claude Code or Codex?"}
            </h2>
            <p className="text-sm text-muted-foreground">
              {isZh
                ? "查看 Rookie MCP 接入指南：50 个零积分直连工具，依然无需任何本地剪辑软件。"
                : "See the Rookie MCP guide: 50 zero-credit timeline tools over Streamable HTTP—still zero local editor installs."}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link to="/mcp">
              <Button variant="secondary" iconRight={<ArrowUpRight className="size-3.5" />}>
                {t("landing.footerItems.mcp")}
              </Button>
            </Link>
            <Link to="/gallery">
              <Button variant="ghost">{t("landing.footerItems.gallery")}</Button>
            </Link>
          </div>
        </section>
      </main>

      <footer className="border-t border-border/60">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-5 py-8 text-sm text-muted-foreground sm:px-8">
          <Link to="/" className="transition-colors hover:text-foreground">
            Rookie
          </Link>
          <div className="flex items-center gap-6">
            <Link to="/gallery" className="transition-colors hover:text-foreground">
              {t("landing.footerItems.gallery")}
            </Link>
            <Link to="/mcp" className="transition-colors hover:text-foreground">
              {t("landing.footerItems.mcp")}
            </Link>
            <Link to="/terms" className="transition-colors hover:text-foreground">
              {t("landing.footerItems.terms")}
            </Link>
            <Link to="/privacy" className="transition-colors hover:text-foreground">
              {t("landing.footerItems.privacy")}
            </Link>
          </div>
        </div>
      </footer>
    </div>
  )
}
