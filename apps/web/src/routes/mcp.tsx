import { useMemo, useState } from "react"
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { LogoMark } from "@/components/LogoMark"
import { Badge } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { Card, CardContent, CardHeader } from "@/components/ui/card-clean"
import { CodeBlock } from "@/components/ui/code-block-clean"
import {
  ArrowLeft,
  ArrowUpRight,
  ExternalLink,
  Plus,
} from "@/components/ui/icons"
import { SegmentedControl, type SegmentOption } from "@/components/ui/segmented-control-clean"
import { SetupGuide, type SetupGroup } from "@/components/ui/setup-guide-clean"
import { useAuth } from "@/lib/auth-context"
import { SITE_URL } from "@/lib/publicSite"

const MCP_TITLE = "Rookie MCP Server — AI Video Editor for Claude Code, Codex & Cursor"
const MCP_DESCRIPTION =
  "Drive Rookie's AI-native cloud video engine from Claude Code, Codex, or Cursor via Streamable HTTP MCP. 50 zero-credit tools for motion graphics, grading, four-bus audio, and 60fps web capture—no local Adobe or CapCut install required."

const MCP_ENDPOINT = `${SITE_URL}/api/v1/mcp`
const SKILL_URL = `${SITE_URL}/api/v1/agent/skill.md`

type ClientTab = "codex" | "claude" | "cursor"
type ToolCategory = "all" | "capture" | "timeline" | "craft" | "review"

interface ToolCatalogItem {
  category: Exclude<ToolCategory, "all">
  name: string
  description: string
  descriptionZh: string
}

const TOOL_CATALOG: readonly ToolCatalogItem[] = [
  {
    category: "capture",
    name: "rookie_capture_web",
    description: "Capture crisp 60fps webpage recordings or screenshots via Playwright.",
    descriptionZh: "通过 Playwright 录制 60fps 清晰网页交互画面或截图。",
  },
  {
    category: "capture",
    name: "rookie_create_media_upload",
    description: "Request signed PUT URLs to upload local footage, audio, or images directly.",
    descriptionZh: "申请签名 PUT 地址，直接上传本地视频、音频或图片素材。",
  },
  {
    category: "capture",
    name: "rookie_search_music · sfx · voices",
    description: "Search built-in music, foley SFX, stock media, stickers, and narration voices.",
    descriptionZh: "检索内置配乐、音效、素材库、贴纸与旁白音色。",
  },
  {
    category: "timeline",
    name: "rookie_read_timeline · write_timeline",
    description: "Read and apply atomic, versioned timeline ops with conflict protection.",
    descriptionZh: "读取并提交带版本冲突保护的原子化时间线编辑操作。",
  },
  {
    category: "timeline",
    name: "rookie_insert_visual · insert_audio",
    description: "Place live footage, UI captures, SVG/D3 graphics, and four-bus audio clips.",
    descriptionZh: "在同一时间线上编排实拍、网页录屏、动态图形与四轨音频。",
  },
  {
    category: "timeline",
    name: "rookie_set_subtitles",
    description: "Add word-timed captions with safe-area styling and kinetic highlights.",
    descriptionZh: "生成逐词对齐的动态字幕，并保持安全区规范。",
  },
  {
    category: "craft",
    name: "rookie_set_color_grade · post_process",
    description: "Apply three-way grading, film halation, bloom, grain, and speed ramps.",
    descriptionZh: "设置三路调色、电影光晕、胶片颗粒与变速曲线。",
  },
  {
    category: "craft",
    name: "rookie_track_motion · set_mask",
    description: "Run motion tracking, corner-pin homography, and zero-credit subject matting.",
    descriptionZh: "执行运动追踪、平面透视贴合与零积分主体抠像。",
  },
  {
    category: "review",
    name: "rookie_preview_timeline",
    description: "Return versioned Studio player links and sampled frames for visual/audio QA.",
    descriptionZh: "返回带版本号的 Studio 有声预览链接与抽帧审片画面。",
  },
  {
    category: "review",
    name: "rookie_quote_export",
    description: "Compute an upfront 1080p MP4 credit quote without charging or starting export.",
    descriptionZh: "只读估算 1080p MP4 云端导出积分，不扣费、不自动触发导出。",
  },
]

const MCP_FAQ_EN = [
  {
    q: "Does editing via MCP spend Rookie credits?",
    a: "Direct MCP tools—reading and writing timelines, 60fps web capture, subtitles, color grading, motion tracking, four-bus audio, and previews—cost zero Rookie credits. Your own agent (Claude Code, Codex, or Cursor) uses its own allowance. Credits only apply if you explicitly delegate to Rookie Chat or confirm paid media generation / cloud MP4 export.",
  },
  {
    q: "Should I use a project key or a personal API key?",
    a: "Use a project key to scope your agent to a single Studio project (you can omit project_id on direct tool calls). Use a personal account key if your agent needs to list projects, create new ones, or check your credit wallet.",
  },
  {
    q: "How do I review and refine what my agent edited?",
    a: "Every preview call returns a versioned studio_url with exact timestamp fragments. Open it in Rookie Studio to play back with sound, compare versions, or circle a frame to request surgical follow-up edits.",
  },
  {
    q: "How is Rookie MCP different from letting my agent run FFmpeg locally?",
    a: "If you only need a quick local trim or format conversion, FFmpeg is already enough. Rookie gives your agent a shared cloud timeline with 60fps web UI capture, motion graphics, four-bus audio mixing, and an interactive Studio review player with immutable versions.",
  },
] as const

const MCP_FAQ_ZH = [
  {
    q: "通过 MCP 直接剪辑会消耗 Rookie 积分吗？",
    a: "不会。直调 50 个项目级时间线工具（读写时间线、60fps 网页录制、字幕、调色、运动追踪、四轨音频和预览）消耗 0 Rookie 积分，由你自己的 Agent（Claude Code / Codex / Cursor）使用自身额度。只有在你主动委托 Rookie Chat 或确认付费生成 / 云端 MP4 导出时才会消耗积分。",
  },
  {
    q: "项目密钥和个人账户密钥怎么选？",
    a: "项目密钥将权限限定在单个 Studio 工程内（调用直连工具时无需反复传 project_id）；个人账户密钥允许 Agent 列出全部项目、新建工程和查询余额。",
  },
  {
    q: "怎么查看和微调 Agent 剪出来的版本？",
    a: "每次预览都会返回带版本号与时间戳的 studio_url。直接在浏览器打开 Rookie Studio 即可带声回放、对比前后版本，或在画面中框选局部继续微调。",
  },
  {
    q: "既然 Codex / Claude 本地就能跑 FFmpeg，为什么还要接 Rookie MCP？",
    a: "如果只是简单裁剪或转码，本地 FFmpeg 就够用。Rookie 补齐的是本地脚本最难做好的部分：60fps 网页界面录制、动态视觉、四轨混音与可分享审片的云端 Studio 时间线。",
  },
] as const

const CLIENT_SNIPPETS: Record<
  ClientTab,
  { filename: string; language: string; code: string }
> = {
  codex: {
    filename: "Codex CLI · Streamable HTTP",
    language: "bash",
    code: `# 1. Export your API key (Studio → Settings → API Keys)
export ROOKIE_API_KEY="rk_live_..."

# 2. Register the Rookie MCP server
codex mcp add rookie \\
  --url ${MCP_ENDPOINT} \\
  --bearer-token-env-var ROOKIE_API_KEY

# 3. Restart Codex and verify your timeline
codex "Use Rookie to read my timeline and return a preview link."`,
  },
  claude: {
    filename: "Claude Code · Streamable HTTP",
    language: "bash",
    code: `# 1. Export your API key (Studio → Settings → API Keys)
export ROOKIE_API_KEY="rk_live_..."

# 2. Add Rookie MCP to Claude Code
claude mcp add --transport http rookie \\
  ${MCP_ENDPOINT} \\
  --header "Authorization: Bearer \${ROOKIE_API_KEY}"

# 3. Direct timeline tools cost 0 Rookie credits`,
  },
  cursor: {
    filename: "~/.cursor/mcp.json",
    language: "json",
    code: JSON.stringify(
      {
        mcpServers: {
          rookie: {
            url: MCP_ENDPOINT,
            headers: {
              Authorization: "Bearer <ROOKIE_API_KEY>",
            },
          },
        },
      },
      null,
      2,
    ),
  },
}

function buildMcpStructuredData(): string {
  const canonicalUrl = `${SITE_URL}/mcp`
  const graph = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "TechArticle",
        "@id": `${canonicalUrl}#article`,
        headline: MCP_TITLE,
        description: MCP_DESCRIPTION,
        url: canonicalUrl,
        inLanguage: "en-US",
        dateModified: "2026-12-25",
        publisher: { "@id": `${SITE_URL}/#organization` },
        about: { "@id": `${SITE_URL}/#software` },
      },
      {
        "@type": "FAQPage",
        "@id": `${canonicalUrl}#faq`,
        mainEntity: MCP_FAQ_EN.map((item) => ({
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
          { "@type": "ListItem", position: 2, name: "MCP", item: canonicalUrl },
        ],
      },
    ],
  }
  return JSON.stringify(graph).replace(/</g, "\\u003c")
}

export const Route = createFileRoute("/mcp")({
  head: () => {
    const canonicalUrl = `${SITE_URL}/mcp`
    return {
      links: [
        { rel: "canonical", href: canonicalUrl },
        {
          rel: "help",
          type: "text/markdown",
          href: SKILL_URL,
          title: "Rookie Skill and MCP setup",
        },
      ],
      meta: [
        { title: MCP_TITLE },
        { name: "description", content: MCP_DESCRIPTION },
        { property: "og:type", content: "article" },
        { property: "og:site_name", content: "Rookie" },
        { property: "og:url", content: canonicalUrl },
        { property: "og:title", content: MCP_TITLE },
        { property: "og:description", content: MCP_DESCRIPTION },
        { property: "og:image", content: `${SITE_URL}/og.png` },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: MCP_TITLE },
        { name: "twitter:description", content: MCP_DESCRIPTION },
        { name: "twitter:image", content: `${SITE_URL}/og.png` },
      ],
      scripts: [
        {
          type: "application/ld+json",
          children: buildMcpStructuredData(),
        },
      ],
    }
  },
  component: McpPage,
})

function McpPage() {
  const { t, i18n } = useTranslation()
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? "en").toLowerCase().startsWith("zh")
  const { isAuthenticated, setLoginOpen } = useAuth()
  const navigate = useNavigate()

  const [clientTab, setClientTab] = useState<ClientTab>("codex")
  const [toolCategory, setToolCategory] = useState<ToolCategory>("all")

  const handleOpenStudio = () => {
    if (isAuthenticated) void navigate({ to: "/home" })
    else setLoginOpen(true)
  }

  const clientOptions = useMemo<SegmentOption<ClientTab>[]>(
    () => [
      { value: "codex", label: "Codex CLI" },
      { value: "claude", label: "Claude Code" },
      { value: "cursor", label: "Cursor / JSON" },
    ],
    [],
  )

  const toolCategoryOptions = useMemo<SegmentOption<ToolCategory>[]>(
    () => [
      { value: "all", label: isZh ? "全部" : "All", count: TOOL_CATALOG.length },
      { value: "capture", label: isZh ? "采集与素材" : "Capture & Media" },
      { value: "timeline", label: isZh ? "时间线" : "Timeline" },
      { value: "craft", label: isZh ? "视效与调色" : "Motion & Grade" },
      { value: "review", label: isZh ? "预览与估价" : "Preview & Quote" },
    ],
    [isZh],
  )

  const filteredTools = useMemo(
    () =>
      toolCategory === "all"
        ? TOOL_CATALOG
        : TOOL_CATALOG.filter((item) => item.category === toolCategory),
    [toolCategory],
  )

  const setupGroups = useMemo<SetupGroup[]>(
    () =>
      isZh
        ? [
            {
              id: "key",
              title: "1. 创建凭据",
              tasks: [
                { id: "open-settings", label: "登录 Rookie Studio，打开「设置 → API 密钥」" },
                { id: "env-var", label: "在宿主环境变量中设置 ROOKIE_API_KEY（切勿把密钥粘贴进对话）" },
              ],
            },
            {
              id: "connect",
              title: "2. 接入 Remote MCP 与 Skill",
              tasks: [
                { id: "add-mcp", label: "配置 Streamable HTTP 端点 /api/v1/mcp 并重启宿主 Agent" },
                { id: "install-skill", label: "加载官方 skill.md 作为 rookie-video-editor 工作流指南" },
              ],
            },
            {
              id: "edit",
              title: "3. 零积分直调并在 Studio 审片",
              tasks: [
                { id: "verify-read", label: "调用 rookie_read_timeline 验证工程访问权限" },
                { id: "preview-link", label: "编辑后调用 rookie_preview_timeline，在 Studio 播放并核对版本" },
              ],
            },
          ]
        : [
            {
              id: "key",
              title: "1. Create credentials",
              tasks: [
                { id: "open-settings", label: "Sign in to Rookie Studio and open Settings → API Keys" },
                { id: "env-var", label: "Export ROOKIE_API_KEY in your host environment (never paste keys in chat)" },
              ],
            },
            {
              id: "connect",
              title: "2. Connect Remote MCP & Skill",
              tasks: [
                { id: "add-mcp", label: "Register the Streamable HTTP endpoint /api/v1/mcp and restart your agent" },
                { id: "install-skill", label: "Load the official skill.md as rookie-video-editor for tool choreography" },
              ],
            },
            {
              id: "edit",
              title: "3. Edit with zero credits & review in Studio",
              tasks: [
                { id: "verify-read", label: "Call rookie_read_timeline to verify access to the target project" },
                { id: "preview-link", label: "Run rookie_preview_timeline and inspect the versioned studio_url" },
              ],
            },
          ],
    [isZh],
  )

  const activeSnippet = CLIENT_SNIPPETS[clientTab]
  const faqs = isZh ? MCP_FAQ_ZH : MCP_FAQ_EN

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
            <span className="text-sm text-muted-foreground">MCP</span>
          </div>
          <div className="flex items-center gap-2">
            <Link
              to="/gallery"
              className="hidden text-sm text-muted-foreground transition-colors hover:text-foreground sm:inline-flex"
            >
              {t("landing.footerItems.gallery")}
            </Link>
            <Button variant="primary" size="sm" onClick={handleOpenStudio}>
              {isZh ? "打开 Studio" : "Open Studio"}
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-14 px-5 py-12 sm:px-8 sm:py-16">
        {/* Hero */}
        <section className="space-y-5">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft className="size-4" />
            <span>{t("nav.home")}</span>
          </Link>

          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="success" size="md" live>
              {isZh ? "Streamable HTTP MCP · 已上线" : "Streamable HTTP MCP · Live"}
            </Badge>
            <Badge tone="neutral" size="md">
              {isZh ? "50 个零积分时间线工具" : "50 zero-credit timeline tools"}
            </Badge>
          </div>

          <h1 className="max-w-3xl text-3xl font-normal tracking-[-0.03em] leading-[1.16] sm:text-5xl">
            {isZh
              ? "专为 Claude Code、Codex 与 Cursor 打造的 MCP 视频剪辑服务器。"
              : "An MCP video editor built for Claude Code, Codex, and Cursor."}
          </h1>

          <p className="max-w-2xl text-base leading-relaxed text-muted-foreground">
            {isZh
              ? "不同于拿 MCP 当胶水去盲操本地剪映、AE 或 PR，Rookie 本身就是内置 AE 级动效、3D 字体、零积分抠像、电影调色与四轨混音的 AI 原生云端引擎——无需安装任何本地专业软件。你可以在浏览器直接使用，也可以把这套原生引擎的 50 个零积分工具接进 Claude Code、Codex 或 Cursor。"
              : "Unlike fragile MCP plugins that puppet local CapCut, Premiere, or After Effects installs, Rookie is an AI-native cloud engine with built-in motion graphics, 3D typography, matting, film grading, and four-bus audio. Use it standalone in Studio—or drive all 50 native timeline tools directly from Claude Code, Codex, or Cursor for zero Rookie credits."}
          </p>

          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <Button variant="primary" size="lg" onClick={handleOpenStudio}>
              {isZh ? "前往 Studio 获取 API 密钥" : "Get API key in Studio"}
            </Button>
            <Link to="/compare/ai-native-vs-editor-plugins">
              <Button variant="secondary" size="lg" iconRight={<ArrowUpRight className="size-3.5" />}>
                {isZh ? "为什么选择 AI 原生引擎？" : "AI-native vs editor plugins"}
              </Button>
            </Link>
            <a href={SKILL_URL} target="_blank" rel="noopener noreferrer">
              <Button variant="ghost" size="lg" iconRight={<ExternalLink className="size-3.5" />}>
                {isZh ? "官方 skill.md" : "skill.md"}
              </Button>
            </a>
          </div>
        </section>

        {/* Direct vs Delegated Cards (Affect UI Card + Badge) */}
        <section
          aria-labelledby="mcp-modes-heading"
          className="space-y-4 border-t border-border/60 pt-10"
        >
          <h2 id="mcp-modes-heading" className="text-xl font-normal tracking-[-0.02em] sm:text-2xl">
            {isZh ? "两种协同方式，权限与计费清晰分离" : "Direct editing vs. delegated directing"}
          </h2>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <Card as="article">
              <CardHeader
                title={isZh ? "用你自己的 Agent 直接剪辑" : "Direct editing with your own agent"}
                action={
                  <Badge tone="success" size="md">
                    {isZh ? "0 Rookie 积分" : "0 Rookie credits"}
                  </Badge>
                }
              />
              <CardContent>
                <p className="text-sm leading-relaxed text-muted-foreground">
                  {isZh
                    ? "默认模式：Claude Code、Codex 或 Cursor 使用自身额度，直接调用 50 个项目级工具完成网页录屏、时间线编排、字幕、调色、运动追踪、混音与有声预览，不触发 Rookie Chat。"
                    : "Default mode: Claude Code, Codex, or Cursor uses its own allowance to call 50 project-scoped tools directly—web capture, timeline assembly, subtitles, color grading, motion tracking, audio mixing, and previewing—without invoking Rookie Chat."}
                </p>
              </CardContent>
            </Card>

            <Card as="article">
              <CardHeader
                title={isZh ? "委托 Rookie 导演或云端导出" : "Delegated directing & cloud export"}
                action={
                  <Badge tone="neutral" size="md">
                    {isZh ? "按需计费 · 先估价" : "Quoted credits"}
                  </Badge>
                }
              />
              <CardContent>
                <p className="text-sm leading-relaxed text-muted-foreground">
                  {isZh
                    ? "如需把整条片子的创意规划交给 Rookie，可显式调用 rookie_send_instruction；需要成片下载时，先用只读工具 rookie_quote_export 查看精确积分报价，再回 Studio 确认导出 1080p MP4。"
                    : "When you want Rookie to direct creatively, explicitly call rookie_send_instruction. For final delivery, call read-only rookie_quote_export for an exact estimate, then confirm 1080p MP4 export inside Studio."}
                </p>
              </CardContent>
            </Card>
          </div>
        </section>

        {/* Interactive Setup: SegmentedControl + CodeBlock + SetupGuide */}
        <section
          id="setup"
          aria-labelledby="mcp-setup-heading"
          className="space-y-6 border-t border-border/60 pt-10"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 id="mcp-setup-heading" className="text-xl font-normal tracking-[-0.02em] sm:text-2xl">
                {isZh ? "60 秒完成接入" : "Connect in 60 seconds"}
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                {isZh
                  ? "支持 Streamable HTTP MCP 协议，凭据通过环境变量 ROOKIE_API_KEY 提供。"
                  : "Streamable HTTP MCP server at /api/v1/mcp authenticated via ROOKIE_API_KEY."}
              </p>
            </div>
            <SegmentedControl
              variant="tray"
              kind="tabs"
              size="sm"
              aria-label={isZh ? "选择 MCP 客户端" : "Select MCP client"}
              options={clientOptions}
              value={clientTab}
              onChange={setClientTab}
            />
          </div>

          <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
            <CodeBlock
              code={activeSnippet.code}
              language={activeSnippet.language}
              filename={activeSnippet.filename}
              showLineNumbers
              onCopy={() => toast.success(isZh ? "已复制到剪贴板" : "Copied to clipboard")}
            />
            <SetupGuide
              title={isZh ? "接入检查清单" : "Setup checklist"}
              groups={setupGroups}
            />
          </div>
        </section>

        {/* 50 Tools Catalog */}
        <section
          aria-labelledby="mcp-tools-heading"
          className="space-y-5 border-t border-border/60 pt-10"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 id="mcp-tools-heading" className="text-xl font-normal tracking-[-0.02em] sm:text-2xl">
                {isZh ? "云端时间线工具目录（50 个项目级工具）" : "50 project-scoped tools on one cloud timeline"}
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                {isZh
                  ? "连接后调用 tools/list 可获取全部完整 JSON Schema；以下是核心能力分组。"
                  : "Discover exact schemas via tools/list after connecting. Here are the core tool groups."}
              </p>
            </div>
            <SegmentedControl
              variant="buttons"
              size="sm"
              aria-label={isZh ? "按工具类别筛选" : "Filter tools by category"}
              options={toolCategoryOptions}
              value={toolCategory}
              onChange={setToolCategory}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {filteredTools.map((tool) => (
              <Card key={tool.name} as="article">
                <CardHeader
                  title={<span className="font-mono text-xs">{tool.name}</span>}
                  titleAs="h3"
                />
                <CardContent>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {isZh ? tool.descriptionZh : tool.description}
                  </p>
                </CardContent>
              </Card>
            ))}
          </div>
        </section>

        {/* FAQ */}
        <section
          aria-labelledby="mcp-faq-heading"
          className="space-y-4 border-t border-border/60 pt-10"
        >
          <h2 id="mcp-faq-heading" className="text-xl font-normal tracking-[-0.02em] sm:text-2xl">
            {isZh ? "常见问题" : "MCP FAQ"}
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

        {/* Bottom CTA */}
        <section className="flex flex-col items-start justify-between gap-4 rounded-xl border border-border/60 bg-card/40 p-6 sm:flex-row sm:items-center">
          <div className="space-y-1">
            <h2 className="text-base font-medium">
              {isZh ? "想看看 Rookie 实际剪出来的片子？" : "Want to see real cuts edited with Rookie?"}
            </h2>
            <p className="text-sm text-muted-foreground">
              {isZh
                ? "浏览公开成片画廊，涵盖产品发布片、交互界面演示与 3D 动态视觉。"
                : "Explore the public film gallery—product launches, UI demos, kinetic typography, and more."}
            </p>
          </div>
          <Link to="/gallery">
            <Button variant="secondary" iconRight={<ArrowUpRight className="size-3.5" />}>
              {t("landing.footerItems.gallery")}
            </Button>
          </Link>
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
