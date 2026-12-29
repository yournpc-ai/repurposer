import { useMemo, useState } from "react"
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"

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
  AudioLines,
  Check,
  Layers,
  Mic,
  Scan,
  SlidersHorizontal,
} from "@/components/ui/icons"
import { NumberTicker } from "@/components/ui/number-ticker"
import { SegmentedControl, type SegmentOption } from "@/components/ui/segmented-control-clean"
import { useAuth } from "@/lib/auth-context"
import { SITE_URL } from "@/lib/publicSite"

const PAGE_PATH = "/studio"
const PAGE_TITLE = "LiveBench v2 Studio — Frame-Level Review & Surgical Revisions — Rookie"
const PAGE_DESCRIPTION =
  "Review cuts on LiveBench v2 with a Dual-Plane Director's Score, Script | Blueprint D3 affective view, 16-LED 3-bus audio monitor, frame box-selection pins, and zero-unmount Hold-B A/B comparison."

type GestureId = "box" | "transcript" | "compare"

const GESTURES_EN = [
  {
    id: "box" as GestureId,
    tab: "Frame Box-Select",
    icon: Scan,
    title: "Click or drag directly on the video frame",
    body: "Switch on Scan to drop a single anchor point or draw a precision viewfinder box over any headline, chart curve, or UI button. Rookie packages the exact timestamp, scene context, and pixel region into your Composer draft.",
    bullets: [
      "Stack multiple numbered pins (① ② ③) across the cut before sending one turn",
      "Works identically on live interactive drafts and exported 1080p MP4s",
      "Built-in 0-credit voice dictation inside the floating note popover",
    ],
  },
  {
    id: "transcript" as GestureId,
    tab: "Script · Blueprint · Deck",
    icon: AudioLines,
    title: "Word-synced transcript, D3 affective blueprint & 16-LED audio monitor",
    body: "Expand LiveBench into the Dual-Plane Director's Score: switch the right pane between word-synced Script and the D3 Blueprint (360° Film DNA ring + Russell 2D phase space), above a true-pixel Plan-vs-Actual mastering horizon and a 16-LED Voice / Music / SFX monitor—zero V1/A1 track jargon.",
    bullets: [
      "50ms forced-aligned word pill tracks playback with zero jump flicker",
      "Click any act node, 2D emotional drift vector, or audio bus to pin surgical revisions",
      "Full-film mastering horizon & multi-frame contact strip fit 100% on one screen",
    ],
  },
  {
    id: "compare" as GestureId,
    tab: "Hold-B A/B Wipe",
    icon: SlidersHorizontal,
    title: "Hold B or drag the split-screen wipe against earlier exports",
    body: "Never wonder if a revision accidentally broke something else. Hold B on your keyboard to instantaneously lock-step switch picture and audio to the previous version with zero video unmount—or drag a vertical split wipe frame by frame.",
    bullets: [
      "Zero-unmount lock-step video & audio comparison at the exact millisecond",
      "Every exported MP4 remains permanently tied to its immutable version",
      "One-click save as reusable Master Template with typed variable slots",
    ],
  },
] as const

const GESTURES_ZH = [
  {
    id: "box" as GestureId,
    tab: "画面点选 / 框选",
    icon: Scan,
    title: "在视频画面上直接单击定锚或拉框指认",
    body: "开启「框选」即可在任意一帧的标题、数据曲线或界面按钮上单点定锚或拖拽四角取景框。Rookie 会把精确时间戳、场景语义与像素选区静默打包进你的批注草稿。",
    bullets: [
      "支持在全片连续攒入多处编号标记（① ② ③），一次提交给 Rookie 集中精修",
      "实时草稿（Live Draft）与正式导出 MP4 共用同一套框选交互",
      "浮层批注框内嵌 0 积分语音口述麦克风，边看片边说修改意见",
    ],
  },
  {
    id: "transcript" as GestureId,
    tab: "文稿 · 蓝图 · 总谱台",
    icon: AudioLines,
    title: "文稿 | 情绪蓝图双视图 · 16 段实时声场台 · 一屏母带总谱",
    body: "展开进入双平面导演总谱：右侧可在逐字提词「文稿」与 D3「情绪蓝图」（360° 电影 DNA 星盘 + Russell 2D 相空间）间一键切换，下方是 5 信号意图/实测地平线与「人声 / 配乐 / 音效」3 柱 16 段实时声场台——零 V1/A1 轨道黑话。",
    bullets: [
      "逐字滑动胶囊跟随播控精确到 50ms，点击任意词瞬间定位",
      "点击情绪蓝图偏差矢量、地平线锚点或声场柱即可带坐标直发精准返修",
      "全片情绪地平线、留白真空窗与真彩接触表 100% 一屏铺开",
    ],
  },
  {
    id: "compare" as GestureId,
    tab: "按住 B 键 A/B 对比",
    icon: SlidersHorizontal,
    title: "按住 B 键或拖动分屏卷帘，同毫秒对照上一版",
    body: "不用靠记忆猜新版有没有改歪。按住键盘 B 键即可把画面与音频同毫秒瞬切回上一版（主播放器零卸载、松手瞬回），也可以切出垂直分屏滑杆逐像素比对。",
    bullets: [
      "零重载锁步切音画，快速确认范围外镜头与原声毫无误伤",
      "每次正式导出绑定不可变版本，旧交付链接永久可回看与下载",
      "审完满意一键「存为母版模板」，沉淀为团队可复用资产",
    ],
  },
] as const

const STUDIO_FAQ_EN = [
  {
    q: "Why doesn't Rookie Studio look like a traditional multi-track Premiere timeline?",
    a: "In Rookie's editing room, Rookie operates the heavy tracks and keyframes while you sit in the director's chair. LiveBench v2 gives you a clean reference monitor, synced transcript, and full-film mastering view so you spend seconds pointing at what to refine instead of hours nudging clips.",
  },
  {
    q: "Can I queue several edits across different timestamps in one go?",
    a: "Yes. Every frame box-select, transcript phrase highlight, or mastering-deck range adds a numbered pin (① ② ③) to your Composer draft. Press Enter to stack more pins and submit them together in a single turn.",
  },
  {
    q: "If I revise a cut in Studio and later connect Codex or Claude Code via MCP, will my changes stay?",
    a: "Yes. Studio and Remote MCP share the exact same versioned cloud timeline with optimistic concurrency checks—stale writes are rejected and manual adjustments are preserved.",
  },
] as const

const STUDIO_FAQ_ZH = [
  {
    q: "为什么 Rookie 的工作台不像剪映或 PR 那样堆满可拖拽的 V1/A1 轨道？",
    a: "在 Rookie 的剪辑室里，繁琐的拉轨和打关键帧交给 Rookie，你坐在导演椅上把关品味。LiveBench v2 提供参考级监看器、逐字文稿和一屏母带总览，让你用几秒钟框出哪里要改，而不是花几小时手动对齐轨道。",
  },
  {
    q: "看一遍片子发现三处小毛病，可以攒在一起一次性让 Rookie 改完吗？",
    a: "可以。画面框选、文稿划句和母带选段都会生成双向同步的编号标记（① ② ③）攒入 Composer，回车继续看片批注，看完一键「交给 Rookie 修改」整批提交。",
  },
  {
    q: "在 Studio 里改完之后，再回到 Claude Code / Codex 用 MCP 继续剪，会互相覆盖吗？",
    a: "不会。Studio 与 Remote MCP 读写同一份带版本锁的云端工程，过期基线写入会被自动拒绝，你在 Studio 里确认过的修改全部保留。",
  },
] as const

function buildStudioStructuredData(): string {
  const canonicalUrl = `${SITE_URL}${PAGE_PATH}`
  const graph = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "SoftwareApplication",
        "@id": `${canonicalUrl}#app`,
        name: "Rookie LiveBench v2 Studio",
        url: canonicalUrl,
        operatingSystem: "Web, macOS",
        applicationCategory: "MultimediaApplication",
        description: PAGE_DESCRIPTION,
        publisher: { "@id": `${SITE_URL}/#organization` },
      },
      {
        "@type": "FAQPage",
        "@id": `${canonicalUrl}#faq`,
        mainEntity: STUDIO_FAQ_EN.map((item) => ({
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
          { "@type": "ListItem", position: 2, name: "LiveBench Studio", item: canonicalUrl },
        ],
      },
    ],
  }
  return JSON.stringify(graph).replace(/</g, "\\u003c")
}

export const Route = createFileRoute("/studio")({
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
          children: buildStudioStructuredData(),
        },
      ],
    }
  },
  component: StudioPage,
})

function StudioPage() {
  const { t, i18n } = useTranslation()
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? "en").toLowerCase().startsWith("zh")
  const { isAuthenticated, setLoginOpen } = useAuth()
  const navigate = useNavigate()
  const [gestureId, setGestureId] = useState<GestureId>("box")

  const handleOpenStudio = () => {
    if (isAuthenticated) void navigate({ to: "/home" })
    else setLoginOpen(true)
  }

  const gestures = isZh ? GESTURES_ZH : GESTURES_EN
  const activeGesture = useMemo(
    () => gestures.find((g) => g.id === gestureId) ?? gestures[0],
    [gestures, gestureId],
  )
  const gestureOptions = useMemo<SegmentOption<GestureId>[]>(
    () => gestures.map((g) => ({ value: g.id, label: g.tab })),
    [gestures],
  )
  const faqs = isZh ? STUDIO_FAQ_ZH : STUDIO_FAQ_EN
  const ActiveIcon = activeGesture.icon

  return (
    <div className="min-h-svh bg-background text-foreground">
      <PublicSiteHeader currentPath="/studio" maxWidthClass="max-w-5xl" />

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
              { label: t("landing.footerItems.studio") },
            ]}
          />

          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="neutral" size="md">
              LiveBench v2
            </Badge>
            <Badge tone="success" size="md">
              {isZh ? "审片 · 框选 · A/B 对比" : "Review · Pin · A/B Wipe"}
            </Badge>
          </div>

          <h1 className="max-w-3xl text-3xl font-normal tracking-[-0.03em] sm:text-4xl">
            {isZh
              ? "LiveBench 审片台：把导演椅留给你，把繁琐轨道交给 Rookie"
              : "LiveBench Studio — Direct Every Revision Down to the Frame"}
          </h1>

          <p className="max-w-2xl text-base leading-relaxed text-muted-foreground">
            {isZh
              ? "默认纯净看片，按需展开逐字文稿与电影母带建筑台。在画面拉框、在文稿划句、按住 B 键同毫秒对比上一版——不碰一条复杂轨道，精准掌控每一帧修改。"
              : "Pure reference monitoring by default; expand into a word-synced transcript and full-film mastering deck on demand. Circle frames, highlight sentences, and hold B to A/B compare without wrestling legacy tracks."}
          </p>

          <div className="flex flex-wrap items-center gap-3">
            <Button variant="primary" onClick={handleOpenStudio}>
              {isZh ? "打开 Rookie Studio" : "Open Rookie Studio"}
            </Button>
            <Link to="/use-cases/saas-demos">
              <Button variant="secondary" iconRight={<ArrowUpRight className="size-3.5" />}>
                {isZh ? "查看五秒换镜场景" : "See 5-Second Clip Swap"}
              </Button>
            </Link>
          </div>

          <div className="grid grid-cols-3 gap-4 border-t border-subtle pt-6">
            <div className="space-y-1">
              <div className="font-mono text-2xl font-normal tracking-tight text-foreground tabular-nums">
                <NumberTicker value={0} duration={600} />
                <span className="ml-1 text-sm text-muted-foreground">
                  {isZh ? "个黑话轨道" : "V1/A1 jargon"}
                </span>
              </div>
              <div className="text-xs text-muted-foreground">
                {isZh ? "人话母带一屏铺开" : "Human-readable mastering deck"}
              </div>
            </div>
            <div className="space-y-1">
              <div className="font-mono text-2xl font-normal tracking-tight text-foreground tabular-nums">
                <NumberTicker value={0} duration={650} delay={70} />
                <span className="ml-1 text-sm text-muted-foreground">
                  {isZh ? "积分口述" : "credits"}
                </span>
              </div>
              <div className="text-xs text-muted-foreground">
                {isZh ? "批注框内置语音口述" : "Built-in voice dictation notes"}
              </div>
            </div>
            <div className="space-y-1">
              <div className="font-mono text-2xl font-normal tracking-tight text-foreground tabular-nums">
                <NumberTicker value={100} duration={800} delay={130} />
                <span className="ml-0.5 text-sm text-muted-foreground">%</span>
              </div>
              <div className="text-xs text-muted-foreground">
                {isZh ? "历史交付版本永久保留" : "Immutable v1/v2 history"}
              </div>
            </div>
          </div>
        </section>

        {/* Interactive 3-Gesture Spotlight */}
        <section aria-labelledby="studio-gestures-heading" className="space-y-5">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div className="space-y-1">
              <h2 id="studio-gestures-heading" className="text-xl font-normal tracking-[-0.02em] sm:text-2xl">
                {isZh ? "三种导演级审片与精修手势" : "Three Surgical Review Gestures"}
              </h2>
              <p className="text-sm text-muted-foreground">
                {isZh
                  ? "画面、文稿与时间轴共用一套防裁切浮层批注框与编号标记栈。"
                  : "Frame box-select, transcript phrases, and mastering ranges share one numbered pin stack."}
              </p>
            </div>
            <SegmentedControl
              variant="tray"
              size="sm"
              aria-label={isZh ? "选择审片手势" : "Select review gesture"}
              options={gestureOptions}
              value={gestureId}
              onChange={setGestureId}
            />
          </div>

          <Card>
            <CardContent className="p-6">
              <BlurCrossfade id={`${activeGesture.id}-${isZh ? "zh" : "en"}`} duration={350} blur={8}>
                <div className="space-y-4">
                  <div className="flex items-center gap-2.5">
                    <span className="grid size-8 place-items-center rounded-md border border-subtle bg-muted text-foreground">
                      <ActiveIcon className="size-4" />
                    </span>
                    <h3 className="text-base font-medium text-foreground">{activeGesture.title}</h3>
                  </div>
                  <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">
                    {activeGesture.body}
                  </p>
                  <ul className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {activeGesture.bullets.map((bullet) => (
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

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {[
              {
                icon: Layers,
                title: isZh ? "一键沉淀为母版模板" : "Save as Master Template",
                body: isZh
                  ? "满意的成片可直接发布为团队一等模板，暴露可替换素材槽与双语文案变量。"
                  : "Turn any approved film into a reusable CompositionTemplate with typed media slots and variables.",
              },
              {
                icon: Mic,
                title: isZh ? "免登录公开审片分享" : "Zero-Login Review Links",
                body: isZh
                  ? "一键生成公开播放与下载链接发给客户或同事，对方无需注册即可看片确认。"
                  : "Generate a clean public watch-and-download link for clients and teammates—no signup required.",
              },
              {
                icon: Scan,
                title: isZh ? "Studio ↔ Agent 双向接力" : "Studio ↔ Agent Relay",
                body: isZh
                  ? "支持从 Codex / Claude Code 的预览链接直达对应版本与时间点，手改永不丢失。"
                  : "Open versioned studio_url links straight from Codex or Claude Code with manual edits preserved.",
              },
            ].map((item) => {
              const Icon = item.icon
              return (
                <Card key={item.title}>
                  <CardHeader
                    titleAs="h3"
                    title={
                      <span className="inline-flex items-center gap-2">
                        <Icon className="size-4 text-muted-foreground" />
                        <span>{item.title}</span>
                      </span>
                    }
                  />
                  <CardContent>
                    <p className="text-sm leading-relaxed text-muted-foreground">{item.body}</p>
                  </CardContent>
                </Card>
              )
            })}
          </div>
        </section>

        {/* FAQ */}
        <section aria-labelledby="studio-faq-heading" className="space-y-4 border-t border-subtle pt-10">
          <h2 id="studio-faq-heading" className="text-xl font-normal tracking-[-0.02em] sm:text-2xl">
            {isZh ? "审片台常见问题" : "Studio FAQ"}
          </h2>
          <PublicFaqAccordion items={faqs} />
        </section>

        {/* Cross-links */}
        <section className="flex flex-col items-start justify-between gap-4 rounded-xl border border-subtle bg-card p-6 sm:flex-row sm:items-center">
          <div className="space-y-1">
            <h2 className="text-base font-medium">
              {isZh ? "想把这套审片台装进 Mac 桌面并打通 8 平台分发？" : "Bring LiveBench to macOS with Rookie Desktop"}
            </h2>
            <p className="text-sm text-muted-foreground">
              {isZh
                ? "查看 Rookie Desktop：⇧⌘6 原生录屏、自有 AI 订阅 0 积分过稿与 Creator Ops 运营闭环。"
                : "Native ⇧⌘6 capture, zero-credit planning with your AI subscriptions, and 8-platform Creator Ops."}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link to="/desktop">
              <Button variant="secondary" iconRight={<ArrowUpRight className="size-3.5" />}>
                {t("landing.footerItems.desktop")}
              </Button>
            </Link>
            <Link to="/engine">
              <Button variant="ghost">{t("landing.footerItems.engine")}</Button>
            </Link>
          </div>
        </section>
      </main>

      <PublicSiteFooter maxWidthClass="max-w-5xl" />
    </div>
  )
}
