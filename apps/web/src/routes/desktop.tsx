import { useMemo, useState } from "react"
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"

import { DESKTOP_DOWNLOAD_URL } from "@/components/landing/content"
import {
  PublicFaqAccordion,
  PublicSiteFooter,
  PublicSiteHeader,
} from "@/components/public/PublicSiteChrome"
import { Badge } from "@/components/ui/badge-clean"
import { BlurCrossfade } from "@/components/ui/blur-crossfade"
import { Breadcrumb } from "@/components/ui/breadcrumb-clean"
import { Button } from "@/components/ui/button-clean"
import { Card, CardContent, CardHeader } from "@/components/ui/card-clean"
import {
  ArrowUpRight,
  Check,
  Download,
  Monitor,
  Scan,
  Share2,
  Workflow,
} from "@/components/ui/icons"
import { NumberTicker } from "@/components/ui/number-ticker"
import { SegmentedControl, type SegmentOption } from "@/components/ui/segmented-control-clean"
import { SetupGuide, type SetupGroup } from "@/components/ui/setup-guide-clean"
import { useAuth } from "@/lib/auth-context"
import { SITE_URL } from "@/lib/publicSite"

const PAGE_PATH = "/desktop"
const PAGE_TITLE = "Rookie Desktop for Mac — Resident AI Video Editor & Creator Ops"
const PAGE_DESCRIPTION =
  "Bring Rookie onto your Mac desktop. Capture screen regions with Shift+Cmd+6, co-create scripts and style frames at 0 Rookie credits using your existing AI subscriptions, and prefill finished cuts across 8 social platforms."

type PillarId = "byok" | "capture" | "ops"

const DESKTOP_PILLARS_EN = [
  {
    id: "byok" as PillarId,
    tab: "0-Credit Planning",
    icon: Workflow,
    tag: "0 credits before production",
    title: "Bring Your Existing AI Subscriptions",
    body: "Connect local CLI tools (Claude Code / agy) or macOS Keychain-encrypted BYOK API keys. Collaborate through research, director scripts, and style frames at zero Rookie credits—keys never leave your Mac.",
    bullets: [
      "Zero Rookie credits for pre-approval planning & script revisions",
      "Seamlessly switch to cloud models pay-as-you-go when committing to production",
      "Shared PlanTurn pipeline keeps full context across local and cloud turns",
    ],
  },
  {
    id: "capture" as PillarId,
    tab: "⇧⌘6 Capture",
    icon: Scan,
    tag: "Shift + Cmd + 6",
    title: "Native macOS Capture & Local Asset Library",
    body: "Press ⇧⌘6 anywhere on macOS to drag-select a clean screen region. Recordings land straight into your local Rookie library with instant local playback—no mandatory cloud upload until you decide to cut.",
    bullets: [
      "System-native macOS screencapture + local FFmpeg muxing",
      "Authorize local footage folders so Rookie can inspect & sample frames on disk",
      "Swap a 5-second product demo clip without re-uploading entire projects",
    ],
  },
  {
    id: "ops" as PillarId,
    tab: "8-Platform Ops",
    icon: Share2,
    tag: "Creator Ops 2.0 · 8 platforms",
    title: "One-Click Handoff to 8-Platform Publishing",
    body: "Send finished Studio MP4 exports, custom covers, and verified subtitles straight into Creator Ops. Generate native copy per platform and batch-prefill your main Chrome browser—always keeping the final Publish click in your hands.",
    bullets: [
      "YouTube, X, TikTok, Instagram, Xiaohongshu, Douyin, Bilibili & WeChat Channels",
      "Cookies never leave Chrome; companion MV3 extension never auto-clicks Publish",
      "Scheduled scouting inbox keeps inspiration separate from your video project tree",
    ],
  },
] as const

const DESKTOP_PILLARS_ZH = [
  {
    id: "byok" as PillarId,
    tab: "0 积分过稿",
    icon: Workflow,
    tag: "过稿共创 0 积分",
    title: "接入你已有的 AI 订阅与本机密钥",
    body: "支持接入本机 CLI（Claude Code / agy）或经 macOS 钥匙串加密的 BYOK API Key。用你自己的额度完成前期取证、编导稿打磨与风格帧共创，0 Rookie 积分，密钥永不离开本机。",
    bullets: [
      "定稿开工前，使用本机模型多轮过稿与改稿 0 积分",
      "批准开剪时可在同一会话内一键切回云端模型按量结算",
      "与云端共用同一套 PlanTurn 前置层，切换模型零上下文丢失",
    ],
  },
  {
    id: "capture" as PillarId,
    tab: "⇧⌘6 原生录屏",
    icon: Scan,
    tag: "全局快捷键 ⇧⌘6",
    title: "macOS 原生框选录屏与本机资产库",
    body: "在任意桌面界面按下 ⇧⌘6 拖选录屏区域，录完静默入库至「资产库 → 本机」并支持本地秒播，不必先传云端就能直接带入对话开始剪辑。",
    bullets: [
      "调用 macOS 原生 screencapture 与本机 FFmpeg 封装，遵循系统原生权限",
      "授权本机素材目录，允许 Rookie 直接抽帧预览与按需直传",
      "产品界面更新后，随手重录 5 秒即可原位换镜，保留原声与字幕",
    ],
  },
  {
    id: "ops" as PillarId,
    tab: "8 平台运营闭环",
    icon: Share2,
    tag: "Creator Ops 2.0 · 8 大平台",
    title: "审片完成直通 8 平台运营闭环",
    body: "在审片台一键将成片 MP4、定制封面与真实字幕送入运营台，按平台调性生成母语级文案，并通过主 Chrome 伴侣扩展一键预填视频与文案——最后一步发布永远由你亲自点击。",
    bullets: [
      "覆盖 YouTube、X、TikTok、Instagram、小红书、抖音、B站与微信视频号",
      "Cookie 永不离开你的主 Chrome，严格遵守人工最终点击发布红线",
      "定时巡检与对标选题静默进入收件箱，绝不污染左侧视频项目树",
    ],
  },
] as const

const DESKTOP_VS_WEB_EN = [
  {
    feature: "Zero-install browser editing & LiveBench review",
    desktop: "Full Studio + native macOS window & ⌘K search",
    web: "Instant access in any modern browser",
  },
  {
    feature: "Use existing Claude / ChatGPT / Gemini subscriptions",
    desktop: "Built-in BYOK & local CLI relay (0 credits pre-approval)",
    web: "Via optional Remote MCP from external agents",
  },
  {
    feature: "Screen capture & local folder library",
    desktop: "Native ⇧⌘6 region capture + authorized disk folders",
    web: "Manual file upload & 60fps URL capture",
  },
  {
    feature: "Creator Ops 8-platform publishing & scouting",
    desktop: "Built-in /ops workspace + Chrome MV3 companion",
    web: "Not included (Web stays focused on Studio)",
  },
  {
    feature: "Cloud project & version sync",
    desktop: "100% synced with Web Studio & Remote MCP",
    web: "100% synced with Rookie Desktop & Remote MCP",
  },
] as const

const DESKTOP_VS_WEB_ZH = [
  {
    feature: "完整剪辑台与 LiveBench 母带审片",
    desktop: "完整 Studio + macOS 原生顶栏与 ⌘K 全局搜索",
    web: "打开浏览器即用，免安装",
  },
  {
    feature: "接入自有 Claude / ChatGPT / Gemini 订阅",
    desktop: "原生 BYOK 与本机 CLI 中继（过稿共创 0 积分）",
    web: "可通过可选 Remote MCP 从外部 Agent 直连",
  },
  {
    feature: "录屏取材与本机素材目录",
    desktop: "原生 ⇧⌘6 框选录屏 + 本机授权目录直读",
    web: "手动上传本地素材 + 60fps 官网链接直采",
  },
  {
    feature: "Creator Ops 8 平台预填与定时巡检",
    desktop: "内置 /ops 运营台 + 主 Chrome MV3 伴侣扩展",
    web: "不含（网页版保持纯粹剪辑台）",
  },
  {
    feature: "云端工程与版本互通",
    desktop: "与 Web Studio 和 Remote MCP 实时共享同一工程",
    web: "与 Rookie Desktop 和 Remote MCP 实时共享同一工程",
  },
] as const

const DESKTOP_FAQ_EN = [
  {
    q: "Do my API keys or local CLI credentials get uploaded to Rookie's servers?",
    a: "Never. BYOK API keys are encrypted locally using macOS Keychain (safeStorage), and local CLI subscriptions execute directly on your Mac. Requests flow through an outbound local relay without ever transmitting plaintext credentials to Rookie servers.",
  },
  {
    q: "How does the 0-credit pre-approval workflow work in Rookie Desktop?",
    a: "Before you approve the director script to start production, you can use your own local CLI or BYOK model at zero Rookie credits to inspect footage, iterate on questions, and refine the script and style frames. Once approved for production, you can switch seamlessly to cloud models pay-as-you-go inside the same conversation without losing context.",
  },
  {
    q: "Does the Chrome companion extension ever auto-publish posts on my behalf?",
    a: "Never. Rookie enforces a strict human-in-the-loop publishing rule: the extension only uploads your local MP4 and prefills titles, descriptions, and tags inside your own logged-in Chrome tab. You always review and click Publish yourself.",
  },
  {
    q: "Can I start a project on Desktop and review or share it in Web Studio?",
    a: "Yes. Rookie Desktop and Web Studio share the exact same cloud project timeline, immutable versions, and shareable preview links.",
  },
] as const

const DESKTOP_FAQ_ZH = [
  {
    q: "我的 API Key 或本机订阅凭据会上传到 Rookie 服务器吗？",
    a: "绝不会。BYOK API Key 经 macOS 钥匙串（safeStorage）加密保存在本机，本机 CLI 订阅直接在你的 Mac 上运行，服务端永不触碰明文密钥或订阅凭据。",
  },
  {
    q: "Desktop 里的「过稿前 0 积分」具体指什么？",
    a: "在批准编导稿正式开工之前，你可以用自己的本机 CLI 或 BYOK 模型 0 积分完成素材取证、多轮编导共创与风格帧打磨；定稿开工时，可以在同一会话内一键切回云端模型按量结算，上下文零丢失。",
  },
  {
    q: "Creator Ops 和 Chrome 扩展会自动帮我点「发布」吗？",
    a: "绝不会。Rookie 严格执行人工最终确认红线：扩展只在你已登录的主 Chrome 标签页中注入本地 MP4 视频与改写好的文案，最后一步发布永远由你本人复核并点击。",
  },
  {
    q: "Desktop 建的工程可以和网页版 Studio 互通吗？",
    a: "完全互通。Desktop、Web Studio 与 Remote MCP 读写同一套云端时间线与不可变版本，在哪一端手改都能无缝接力。",
  },
] as const

function buildDesktopStructuredData(): string {
  const canonicalUrl = `${SITE_URL}${PAGE_PATH}`
  const graph = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "SoftwareApplication",
        "@id": `${canonicalUrl}#app`,
        name: "Rookie Desktop",
        alternateName: "Rookie AI Video Editor for Mac",
        url: canonicalUrl,
        operatingSystem: "macOS",
        applicationCategory: "MultimediaApplication",
        applicationSubCategory: "AI Video Editor",
        description: PAGE_DESCRIPTION,
        publisher: { "@id": `${SITE_URL}/#organization` },
        featureList: [
          "Bring your own AI subscriptions (Claude Code, agy, Keychain-encrypted BYOK) for 0-credit pre-approval co-creation",
          "Native macOS Shift+Cmd+6 region screen capture and local asset library",
          "Creator Ops 2.0 with human-confirmed 8-platform Chrome companion prefill",
          "Full cloud sync with Rookie Web Studio and 53 cloud + 7 local zero-credit MCP tools",
        ],
      },
      {
        "@type": "FAQPage",
        "@id": `${canonicalUrl}#faq`,
        mainEntity: DESKTOP_FAQ_EN.map((item) => ({
          "@type": "Question",
          name: item.q,
          acceptedAnswer: { "@type": "Answer", text: item.a },
        })),
      },
      {
        "@type": "BreadcrumbList",
        "@id": `${canonicalUrl}#breadcrumb`,
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Home", item: `${SITE_URL}/` },
          { "@type": "ListItem", position: 2, name: "Rookie Desktop for Mac", item: canonicalUrl },
        ],
      },
    ],
  }
  return JSON.stringify(graph).replace(/</g, "\\u003c")
}

export const Route = createFileRoute("/desktop")({
  head: () => {
    const canonicalUrl = `${SITE_URL}${PAGE_PATH}`
    return {
      links: [{ rel: "canonical", href: canonicalUrl }],
      meta: [
        { title: PAGE_TITLE },
        { name: "description", content: PAGE_DESCRIPTION },
        { property: "og:type", content: "website" },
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
          children: buildDesktopStructuredData(),
        },
      ],
    }
  },
  component: DesktopPage,
})

function DesktopPage() {
  const { t, i18n } = useTranslation()
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? "en").toLowerCase().startsWith("zh")
  const { isAuthenticated, setLoginOpen } = useAuth()
  const navigate = useNavigate()
  const [activePillarId, setActivePillarId] = useState<PillarId>("byok")

  const handleOpenStudio = () => {
    if (isAuthenticated) void navigate({ to: "/home" })
    else setLoginOpen(true)
  }

  const pillars = isZh ? DESKTOP_PILLARS_ZH : DESKTOP_PILLARS_EN
  const activePillar = useMemo(
    () => pillars.find((p) => p.id === activePillarId) ?? pillars[0],
    [pillars, activePillarId],
  )
  const pillarOptions = useMemo<SegmentOption<PillarId>[]>(
    () => pillars.map((p) => ({ value: p.id, label: p.tab })),
    [pillars],
  )

  const setupGroups = useMemo<SetupGroup[]>(
    () =>
      isZh
        ? [
            {
              id: "install",
              title: "1. 安装并登录 Mac 客户端",
              tasks: [
                { id: "signin", label: "通过系统浏览器完成 OAuth PKCE 登录，云端工程即刻同步" },
                { id: "folders", label: "按需授权本机素材目录（~/Movies 等），无需提前上传云端" },
              ],
            },
            {
              id: "models",
              title: "2. 挂载本机 AI 订阅（0 积分过稿）",
              tasks: [
                { id: "cli", label: "启用本机 Claude Code / agy 订阅，或在钥匙串加密保存 BYOK API Key" },
                { id: "proposal", label: "用本机模型 0 积分完成素材取证、编导稿与风格帧共创" },
              ],
            },
            {
              id: "capture-ops",
              title: "3. ⇧⌘6 录屏剪片并直通 8 平台分发",
              tasks: [
                { id: "record", label: "任意屏幕按 ⇧⌘6 框选录屏，静默入库 /assets 本机标签" },
                { id: "ops", label: "审片完成点击「发往社媒」，主 Chrome 一键预填文案与 MP4 后人工发布" },
              ],
            },
          ]
        : [
            {
              id: "install",
              title: "1. Install & sign in on macOS",
              tasks: [
                { id: "signin", label: "Sign in via browser OAuth PKCE to sync all cloud projects immediately" },
                { id: "folders", label: "Optionally authorize local footage folders without mandatory uploads" },
              ],
            },
            {
              id: "models",
              title: "2. Connect your AI subscriptions (0-credit planning)",
              tasks: [
                { id: "cli", label: "Enable local Claude Code / agy CLI or save Keychain-encrypted BYOK keys" },
                { id: "proposal", label: "Co-create director scripts & style frames at zero Rookie credits" },
              ],
            },
            {
              id: "capture-ops",
              title: "3. Capture with ⇧⌘6 & publish across 8 platforms",
              tasks: [
                { id: "record", label: "Press ⇧⌘6 to region-record directly into /assets local library" },
                { id: "ops", label: "Send finished MP4s to /ops to prefill Chrome tabs—you click Publish" },
              ],
            },
          ],
    [isZh],
  )

  const compareRows = isZh ? DESKTOP_VS_WEB_ZH : DESKTOP_VS_WEB_EN
  const faqs = isZh ? DESKTOP_FAQ_ZH : DESKTOP_FAQ_EN
  const ActiveIcon = activePillar.icon

  return (
    <div className="min-h-svh bg-background text-foreground">
      <PublicSiteHeader currentPath="/desktop" maxWidthClass="max-w-5xl" />

      <main className="mx-auto max-w-5xl space-y-16 px-5 py-12 sm:px-8 sm:py-16">
        {/* Hero */}
        <section className="space-y-6">
          <Breadcrumb
            separator="chevron"
            items={[
              {
                label: t("nav.home"),
                href: "/",
                onClick: (e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
                  e.preventDefault()
                  void navigate({ to: "/" })
                },
              },
              { label: t("landing.publicNav.product") },
              { label: t("landing.footerItems.desktop") },
            ]}
          />

          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="neutral" size="md">
              <Monitor className="size-3.5" />
              <span>macOS Beta · Apple Silicon &amp; Intel</span>
            </Badge>
            <Badge tone="success" size="md">
              {isZh ? "过稿共创 0 积分" : "0 Credits Pre-Approval"}
            </Badge>
          </div>

          <h1 className="max-w-3xl text-3xl font-normal tracking-[-0.03em] sm:text-4xl">
            {isZh
              ? "把 Rookie 请驻到你的 Mac 桌面"
              : "Rookie Desktop — Resident AI Video Editor for Mac"}
          </h1>

          <p className="max-w-2xl text-base leading-relaxed text-muted-foreground">
            {isZh
              ? "不止是一个离线外壳：直接读你硬盘里的素材、按 ⇧⌘6 随手录屏、用你已有的 AI 订阅 0 积分共创编导稿，审片完成后一键预填分发至 8 大社媒平台。"
              : "Give Rookie direct access to local footage, native ⇧⌘6 screen capture, your existing AI subscriptions for zero-credit planning, and an 8-platform publishing handoff—all synced with cloud Studio."}
          </p>

          <div className="flex flex-wrap items-center gap-3">
            {DESKTOP_DOWNLOAD_URL ? (
              <a href={DESKTOP_DOWNLOAD_URL}>
                <Button variant="primary" icon={<Download className="size-4" />}>
                  {isZh ? "下载 Rookie for Mac" : "Download for Mac"}
                </Button>
              </a>
            ) : (
              <Button variant="primary" onClick={handleOpenStudio}>
                {isZh ? "进入 Studio 获取 Mac 内测版" : "Open Studio for Mac Beta Access"}
              </Button>
            )}
            <Button variant="secondary" onClick={handleOpenStudio}>
              {isZh ? "先在网页版 Studio 体验" : "Continue in Web Studio"}
            </Button>
          </div>

          {/* AffectUI NumberTicker Telemetry Strip */}
          <div className="grid grid-cols-3 gap-4 border-t border-subtle pt-6">
            <div className="space-y-1">
              <div className="font-mono text-2xl font-normal tracking-tight text-foreground tabular-nums">
                <NumberTicker value={0} duration={600} />
                <span className="ml-1 text-sm text-muted-foreground">
                  {isZh ? "积分" : "credits"}
                </span>
              </div>
              <div className="text-xs text-muted-foreground">
                {isZh ? "自有订阅过稿共创" : "Pre-approval with your AI plan"}
              </div>
            </div>
            <div className="space-y-1">
              <div className="font-mono text-2xl font-normal tracking-tight text-foreground tabular-nums">
                <NumberTicker value={60} duration={750} delay={80} />
              </div>
              <div className="text-xs text-muted-foreground">
                {isZh ? "53 云端 + 7 本机零积分工具" : "53 cloud + 7 local zero-credit tools"}
              </div>
            </div>
            <div className="space-y-1">
              <div className="font-mono text-2xl font-normal tracking-tight text-foreground tabular-nums">
                <NumberTicker value={8} duration={750} delay={140} />
              </div>
              <div className="text-xs text-muted-foreground">
                {isZh ? "Chrome 一键预填平台" : "Chrome prefill social platforms"}
              </div>
            </div>
          </div>
        </section>

        {/* Interactive Pillar Spotlight — AffectUI SegmentedControl + BlurCrossfade */}
        <section aria-labelledby="desktop-pillars-heading" className="space-y-5">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div className="space-y-1.5">
              <h2 id="desktop-pillars-heading" className="text-xl font-normal tracking-[-0.02em] sm:text-2xl">
                {isZh ? "为什么值得在 Mac 上装 Rookie Desktop" : "What Rookie Desktop Unlocks on macOS"}
              </h2>
              <p className="max-w-xl text-sm text-muted-foreground">
                {isZh
                  ? "把原本割裂的「录屏取材 → 剪片审片 → 社媒分发」收进一个冷静克制的桌面工作站。"
                  : "One calm workspace connecting screen capture, pre-approval directing, and cross-platform publishing."}
              </p>
            </div>

            <SegmentedControl
              variant="tray"
              size="sm"
              aria-label={isZh ? "查看桌面核心能力" : "Inspect desktop capability"}
              options={pillarOptions}
              value={activePillarId}
              onChange={setActivePillarId}
            />
          </div>

          <Card>
            <CardContent className="p-6">
              <BlurCrossfade id={`${activePillar.id}-${isZh ? "zh" : "en"}`} duration={360} blur={8}>
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="grid size-8 place-items-center rounded-md border border-subtle bg-muted text-foreground">
                      <ActiveIcon className="size-4" />
                    </span>
                    <div>
                      <h3 className="text-base font-medium text-foreground">{activePillar.title}</h3>
                      <p className="font-mono text-xs text-muted-foreground">{activePillar.tag}</p>
                    </div>
                  </div>
                  <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">
                    {activePillar.body}
                  </p>
                  <ul className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {activePillar.bullets.map((bullet) => (
                      <li
                        key={bullet}
                        className="flex items-start gap-2 rounded-lg bg-muted p-3 text-xs leading-relaxed text-muted-foreground"
                      >
                        <Check className="mt-0.5 size-3.5 shrink-0 text-success" />
                        <span>{bullet}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </BlurCrossfade>
            </CardContent>
          </Card>

          {/* Complete SSR summary cards for all 3 pillars so crawlers & skimmers see everything */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {pillars.map((pillar) => {
              const Icon = pillar.icon
              const isActive = pillar.id === activePillarId
              return (
                <Card
                  key={pillar.id}
                  interactive
                  selected={isActive}
                  onClick={() => setActivePillarId(pillar.id)}
                >
                  <CardHeader
                    titleAs="h3"
                    title={
                      <span className="inline-flex items-center gap-2">
                        <Icon className="size-4 text-muted-foreground" />
                        <span>{pillar.tab}</span>
                      </span>
                    }
                    description={pillar.tag}
                  />
                  <CardContent>
                    <p className="text-xs leading-relaxed text-muted-foreground">{pillar.body}</p>
                  </CardContent>
                </Card>
              )
            })}
          </div>
        </section>

        {/* AffectUI Interactive SetupGuide */}
        <section aria-labelledby="desktop-setup-heading" className="space-y-4">
          <div className="space-y-1">
            <h2 id="desktop-setup-heading" className="text-xl font-normal tracking-[-0.02em] sm:text-2xl">
              {isZh ? "三步上手工作流" : "Three-Step Desktop Workflow"}
            </h2>
            <p className="text-sm text-muted-foreground">
              {isZh
                ? "勾选下方清单体验从本地录屏、零积分过稿到 8 平台预填的完整闭环。"
                : "Walk through the local capture, zero-credit planning, and 8-platform handoff checklist."}
            </p>
          </div>
          <SetupGuide
            title={isZh ? "Rookie Desktop 启程清单" : "Rookie Desktop Checklist"}
            groups={setupGroups}
          />
        </section>

        {/* Desktop vs Web Studio Matrix */}
        <section aria-labelledby="desktop-compare-heading" className="space-y-4">
          <div className="space-y-1">
            <h2 id="desktop-compare-heading" className="text-xl font-normal tracking-[-0.02em] sm:text-2xl">
              {isZh ? "Rookie Desktop vs. 网页版 Studio" : "Rookie Desktop vs. Web Studio"}
            </h2>
            <p className="text-sm text-muted-foreground">
              {isZh
                ? "两端共用同一份云端工程、渲染内核与审片台，按场景自由切换。"
                : "Both share the exact same cloud timeline, rendering engine, and LiveBench review player."}
            </p>
          </div>

          <div className="overflow-x-auto rounded-xl border border-subtle thin-scroll">
            <table className="w-full min-w-[600px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-subtle bg-muted">
                  <th className="px-4 py-3 font-medium text-muted-foreground">
                    {isZh ? "能力维度" : "Capability"}
                  </th>
                  <th className="px-4 py-3 font-medium text-foreground">Rookie Desktop (Mac)</th>
                  <th className="px-4 py-3 font-medium text-muted-foreground">Web Studio</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-subtle">
                {compareRows.map((row) => (
                  <tr key={row.feature} className="align-top">
                    <th scope="row" className="px-4 py-3.5 font-medium text-foreground">
                      {row.feature}
                    </th>
                    <td className="px-4 py-3.5 text-foreground">{row.desktop}</td>
                    <td className="px-4 py-3.5 text-muted-foreground">{row.web}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Smooth AffectUI FAQ */}
        <section aria-labelledby="desktop-faq-heading" className="space-y-4 border-t border-subtle pt-10">
          <h2 id="desktop-faq-heading" className="text-xl font-normal tracking-[-0.02em] sm:text-2xl">
            {isZh ? "桌面端常见问题" : "Desktop FAQ"}
          </h2>
          <PublicFaqAccordion items={faqs} />
        </section>

        {/* Cross-links */}
        <section className="flex flex-col items-start justify-between gap-4 rounded-xl border border-subtle bg-card p-6 sm:flex-row sm:items-center">
          <div className="space-y-1">
            <h2 className="text-base font-medium">
              {isZh
                ? "深入看看 Rookie 底层的情绪 × 故事引擎（RAM-4）"
                : "Explore the RAM-4 Emotion × Story Engine under the hood"}
            </h2>
            <p className="text-sm text-muted-foreground">
              {isZh
                ? "了解开剪前 D3 情绪蓝图、24×24 结构听诊与 OKLCH 映画色彩如何工作。"
                : "See how pre-render affective blueprints, <5ms structural sensing, and OKLCH color work."}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link to="/engine">
              <Button variant="secondary" iconRight={<ArrowUpRight className="size-3.5" />}>
                {t("landing.footerItems.engine")}
              </Button>
            </Link>
            <Link to="/mcp">
              <Button variant="ghost">{t("landing.footerItems.mcp")}</Button>
            </Link>
          </div>
        </section>
      </main>

      <PublicSiteFooter maxWidthClass="max-w-5xl" />
    </div>
  )
}
