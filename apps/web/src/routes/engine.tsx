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
  Film,
  Layers,
  Palette,
  Scan,
  Sparkles,
} from "@/components/ui/icons"
import { NumberTicker } from "@/components/ui/number-ticker"
import { SegmentedControl, type SegmentOption } from "@/components/ui/segmented-control-clean"
import { TrendChart, type TrendSeries } from "@/components/ui/trend-chart-clean"
import { useAuth } from "@/lib/auth-context"
import { SITE_URL } from "@/lib/publicSite"

const PAGE_PATH = "/engine"
const PAGE_TITLE = "RAM-4 Emotion × Story Engine & OKLCH Color Pipeline — Rookie"
const PAGE_DESCRIPTION =
  "How Rookie's AI-native video engine pairs continuous Valence × Arousal emotional arcs with a beat-level causal story spine, detects stagnation in <5ms with a 24×24 structural sensor, and renders Studio WebGPU 3D and perceptual OKLCH color."

type ArcId =
  | "man_in_a_hole"
  | "cinderella"
  | "rags_to_riches"
  | "icarus"
  | "tragedy"
  | "oedipus"
  | "steady"

interface NarrativeArcSpec {
  id: ArcId
  labelEn: string
  labelZh: string
  shapeEn: string
  shapeZh: string
  bestForEn: string
  bestForZh: string
  noteEn: string
  noteZh: string
  /** Valence mapped to 0..100 for AffectUI TrendChart (-1.0 -> 0, 0 -> 50, +1.0 -> 100) */
  valence: number[]
  /** Arousal mapped to 0..100 (0.0 -> 0, 1.0 -> 100) */
  arousal: number[]
}

const ACT_LABELS_EN = ["Open", "Setup", "Turn", "Tension", "Climax", "Resolve"]
const ACT_LABELS_ZH = ["开场", "铺垫", "转折", "张力", "高潮", "收尾"]

const NARRATIVE_ARCS: readonly NarrativeArcSpec[] = [
  {
    id: "man_in_a_hole",
    labelEn: "Man in a Hole",
    labelZh: "先抑后扬",
    shapeEn: "Steady open → dip into friction → decisive recovery",
    shapeZh: "常态开场 → 坠入痛点困境 → 破局回升",
    bestForEn: "Product launches, SaaS demos, and opinion essays.",
    bestForZh: "产品发布会、SaaS 演示与观点口播。",
    noteEn:
      "Opens grounded, drops Valence into the real user problem before resolving cleanly—preventing hollow hype from second zero.",
    noteZh:
      "先克制立住常态，把情绪效价下压到真实痛点，再随方案落地回升，避免开场就堆砌空洞口号。",
    valence: [56, 44, 18, 34, 76, 88],
    arousal: [30, 48, 66, 78, 88, 62],
  },
  {
    id: "cinderella",
    labelEn: "Cinderella",
    labelZh: "升落再升",
    shapeEn: "Rise → setback & breathing vacuum → final release",
    shapeZh: "希冀攀升 → 挫折真空 → 终局释放",
    bestForEn: "Founder stories, case studies, and brand documentaries.",
    bestForZh: "创始人故事、客户案例与品牌纪录片。",
    noteEn:
      "Pairs a brief pre-climax audio/visual vacuum with an uplifting payoff so the final beat lands with earned contrast.",
    noteZh:
      "在高潮前配合短时视听留白（真空窗），让终局释放具备可感知的反差与余韵。",
    valence: [28, 66, 78, 22, 72, 94],
    arousal: [26, 56, 70, 32, 84, 72],
  },
  {
    id: "rags_to_riches",
    labelEn: "Rags to Riches",
    labelZh: "持续攀升",
    shapeEn: "Quiet setup → layered build → bright crescendo",
    shapeZh: "克制铺垫 → 逐层递进 → 明朗爆发",
    bestForEn: "Hardware reveals, milestone recaps, and beat-locked montages.",
    bestForZh: "硬件发布、里程碑回顾与卡点高燃混剪。",
    noteEn:
      "Tracks rising Arousal against Cognitive Rhythm R(t) so the build accelerates cleanly without exhausting viewer attention.",
    noteZh:
      "同步观测唤醒度与认知负荷节律 R(t)，确保节奏逐层提速而不至于信息过载。",
    valence: [22, 36, 52, 68, 82, 94],
    arousal: [20, 38, 54, 70, 84, 92],
  },
  {
    id: "icarus",
    labelEn: "Icarus",
    labelZh: "先扬后抑",
    shapeEn: "High-energy promise → inflection → sobering warning",
    shapeZh: "高开红利 → 拐点反转 → 冷静警示",
    bestForEn: "Tech explainers, industry critiques, and myth-busting videos.",
    bestForZh: "科技科普、行业批判与反常识剖析。",
    noteEn:
      "Shifts OKLCH theme slots from warm highlights into cool slate tension at the turning point instead of relying on loud graphics.",
    noteZh:
      "在叙事拐点通过 OKLCH 双极色槽从暖色自然滑向冷压岩蓝，而非靠喧宾夺主的大字特效硬拗反转。",
    valence: [46, 78, 90, 52, 24, 16],
    arousal: [42, 74, 88, 72, 54, 34],
  },
  {
    id: "tragedy",
    labelEn: "Tragedy",
    labelZh: "沉静下探",
    shapeEn: "Warm familiarity → quiet unraveling → lingering aftermath",
    shapeZh: "温暖日常 → 失落剥离 → 沉静余震",
    bestForEn: "Post-mortems, historical retrospectives, and reflective essays.",
    bestForZh: "复盘反思、历史回顾与深度随笔。",
    noteEn:
      "Preserves low-arousal breathing room in the final act rather than forcing an artificial upbeat outro.",
    noteZh:
      "在终幕保留低唤醒度的沉静留白，绝不强行拼接违和的鸡汤式结尾。",
    valence: [84, 72, 54, 36, 22, 14],
    arousal: [38, 52, 68, 72, 46, 24],
  },
  {
    id: "oedipus",
    labelEn: "Oedipus",
    labelZh: "落升再落",
    shapeEn: "Cold crisis → brief relief → deeper second shock",
    shapeZh: "危机开场 → 短暂喘息 → 深刻余震",
    bestForEn: "Investigative explainers, security demos, and thriller teasers.",
    bestForZh: "深度调查、安全攻防演示与悬疑预告。",
    noteEn:
      "Separates cold suspense (negative Valence, high Arousal) from bright peaks—impossible with a single 1D energy bar.",
    noteZh:
      "精准区分「冷压悬疑（负效价 + 高张力）」与「暖燃高潮」，解决一维能量条无法区分冷暖的盲区。",
    valence: [20, 26, 70, 62, 18, 12],
    arousal: [80, 68, 44, 74, 90, 56],
  },
  {
    id: "steady",
    labelEn: "Steady (Exempt)",
    labelZh: "静谧豁免",
    shapeEn: "Intentional low-variance calm — zero forced drama",
    shapeZh: "刻意克制的低方差平稳 —— 绝不强迫戏剧反转",
    bestForEn: "Minimalist product films, craft documentaries, and calm vlogs.",
    bestForZh: "极简静物陈列、工艺纪录片、禅意与克制品牌宣言。",
    noteEn:
      "RAM-4 explicitly exempts steady films from 'flat arc' warnings, focusing instead on breathing cadence and OKLCH palette harmony.",
    noteZh:
      "RAM-4 硬编码静谧片豁免机制：绝不对克制作品报「弧线平淡」警告，转而守护呼吸均匀度与色域一致性。",
    valence: [52, 54, 56, 54, 58, 56],
    arousal: [28, 32, 34, 30, 34, 28],
  },
] as const

const RAM4_DIMENSIONS_EN = [
  {
    tag: "Director axis 01",
    name: "Arousal a(t) ∈ [0, 1]",
    body: "Measures tension and kinetic momentum—combining pure physical narrative drive (spoken information flow, SSM turning pulses, valence shifts), cut cadence, motion energy, music dynamics, and transient hits.",
  },
  {
    tag: "Director axis 02 + Story Spine",
    name: "Valence v(t) ∈ [-1, +1] & causal_shift",
    body: "Distinguishes cool suspense (-1) from warm resolution (+1) while capturing each act's 'but / therefore' causal turn—verified against real 60fps video, OKLab warmth, and blind-audience readability.",
  },
  {
    tag: "Engine invariant 01",
    name: "Cognitive Rhythm R(t)",
    body: "Computed deterministically from words-per-minute, cut frequency, motion energy, and silence windows to flag pacing overload or mid-film dead zones.",
  },
  {
    tag: "Engine invariant 02",
    name: "Cross-Modal Sync C(t)",
    body: "Quantifies how tightly visual transitions, kinetic accents, SFX peaks, and narration keywords lock onto the musical beat grid and vacuum windows.",
  },
] as const

const RAM4_DIMENSIONS_ZH = [
  {
    tag: "导演可控轴 01",
    name: "Arousal（唤醒度 / 张力）a(t)",
    body: "刻画从静谧低缓到紧绷高燃的能量变化，融合纯物理叙事驱动力（口播信息流、SSM 转折脉冲、效价跃迁）、分镜切点、配乐动态与音效瞬态。",
  },
  {
    tag: "导演可控轴 02 + 叙事因果脊柱",
    name: "Valence（冷暖效价）v(t) × causal_shift",
    body: "区分冷压悬疑（-1）与暖燃释怀（+1），并显式建模每幕「但是 / 因此」的因果状态跃迁——由全片 60fps 审片与 OKLab 实测闭环校验。",
  },
  {
    tag: "引擎衍生不变量 01",
    name: "Cognitive Rhythm（认知节律）R(t)",
    body: "由词速（WPM）、切点频率、画面运动量与留白呼吸纯确定性推导，精准识别信息过载与中段发呆，不消耗额外模型 Token。",
  },
  {
    tag: "引擎衍生不变量 02",
    name: "Cross-Modal Sync（跨模态咬合）C(t)",
    body: "衡量视觉切点、动效峰值、音效瞬态与口播重音和配乐鼓点、留白真空窗的毫秒级咬合度。",
  },
] as const

const BUILTIN_ENGINES_EN = [
  {
    icon: Sparkles,
    title: "Director Affective Blueprint (D3)",
    body: "Inspect the film's planned Valence × Arousal trajectory, causal turns, 360° Film DNA ring, and 5 style frames inside the script proposal—then verify full 60fps cuts with HIVE blind audience causal checks and scene-cache reuse.",
  },
  {
    icon: Layers,
    title: "Studio WebGPU 3D & AE-Class Motion",
    body: "Native 60fps HTML/CDP engine with Three.js WebGPU + TSL shaders, dual-mode WebGPUPathTracer + built-in 1.8 MB Intel OIDN denoising (seamless WebGL2 fallback), zero-credit CC0 .glb 3D models, D3 charts, track mattes, and corner-pin tracking.",
  },
  {
    icon: Palette,
    title: "Perceptual OKLCH Film Color",
    body: "Replaces muddy sRGB blending with OKLCH Tinted Neutrals, lossless CuratedLook palettes, per-film cool/warm @theme slots, film halation, grain, and anti-slop color telemetry.",
  },
  {
    icon: AudioLines,
    title: "AI-Native Four-Bus DAW Sound",
    body: "ACE-Step 1.5 with 0.35s 4-stem arrangement, Qwen3-TTS with 50ms forced word alignment, 0ms vacuum windows, equal-power crossfades, and four-bus mixing calibrated deterministically to -16.0 LUFS.",
  },
  {
    icon: Film,
    title: "60fps Web UI Capture",
    body: "Paste any product URL to capture clean 60fps UI scenes directly into the timeline—no manual screen-recorder juggling or blurry compression.",
  },
  {
    icon: Scan,
    title: "LiveBench v2 Dual-Plane Review",
    body: "Review real cuts with a word-synced transcript, interactive D3 affective blueprint, 16-LED 3-bus audio monitor, frame box-select pins, and Hold-B zero-unmount A/B comparison.",
  },
] as const

const BUILTIN_ENGINES_ZH = [
  {
    icon: Sparkles,
    title: "D3 编导情绪蓝图与 60fps 闭环审片",
    body: "开剪前直接在编导稿审阅 Valence×Arousal 情绪轨迹、因果跃迁与 5 帧风格帧；成片走全片 60fps 独立审片与观众因果盲测，并直复 scene-cache 导出 MP4。",
  },
  {
    icon: Layers,
    title: "Studio WebGPU 3D 与 AE 级动效",
    body: "60fps 原生引擎支持 Three.js WebGPU + TSL 着色器、内置 1.8 MB Intel OIDN 降噪的双模物理光追（无卡环境无缝回退 WebGL2）、零积分 CC0 .glb 三维库、D3 图表、分层遮罩与平面追踪。",
  },
  {
    icon: Palette,
    title: "OKLCH 感知均匀电影色彩管线",
    body: "以 OKLCH 微倾中性灰淘汰发脏的 sRGB 线性混色，全链路无损透传策展 Look 色板，派生本片专属冷暖双极色槽，并用色域体检拦住过饱和 AI 塑料感。",
  },
  {
    icon: AudioLines,
    title: "AI 原生四总线 DAW 混音与分轨配乐",
    body: "ACE-Step 1.5 原创配乐 + 0.35s 4-Stem 零积分重编、Qwen3-TTS 50ms 词轴对齐、0ms 听觉真空窗与等功率交叉淡化，稳定交付 -16.0 LUFS 广播级响度。",
  },
  {
    icon: Film,
    title: "60fps 产品官网原生采集",
    body: "贴上产品官网链接即可直接采集 60fps 清晰界面画面与矢量素材进入时间线，界面改版只需局部替换几秒。",
  },
  {
    icon: Scan,
    title: "LiveBench v2 双平面导演总谱审片台",
    body: "在同一监看台切换「文稿 | 情绪蓝图」与 16 段实时声场台，画面框选、划词或点击偏差矢量直发精准返修，按住 B 键零卸载对比上一版。",
  },
] as const

const ENGINE_FAQ_EN = [
  {
    q: "What is RAM-4 and why does it matter for AI video editing?",
    a: "RAM-4 (Rookie Affective Model 2+2) models every film along two continuous emotional axes—Arousal (tension) and Valence (cool/warm polarity)—plus two engine-measured invariants: Cognitive Rhythm R(t) and Cross-Modal Sync C(t). Instead of guessing pacing from a single prompt, Rookie plans the emotional trajectory upfront on a D3 blueprint and verifies the rendered pixels and audio against that plan.",
  },
  {
    q: "Does RAM-4 force calm documentaries or minimalist product films into artificial drama?",
    a: "No. While RAM-4 recognizes the six classic narrative arcs (Man in a Hole, Cinderella, Rags to Riches, Icarus, Tragedy, Oedipus), it includes an explicit steady-mode exemption for calm, meditative, or minimalist films—and all telemetry is strictly surfaced as soft upgrade advice, never a false blocker.",
  },
  {
    q: "How does Rookie prevent oversaturated 'AI slop' colors?",
    a: "Rookie derives palettes in the perceptually uniform OKLCH color space (tinted neutrals instead of muddy sRGB blending), preserves curated look palettes losslessly from style frames to final 60fps render, and isolates extreme fluorescent chroma in color_telemetry so neon pixels never inflate emotional scores.",
  },
  {
    q: "How fast is the structural stagnation sensor and does it spend extra credits?",
    a: "The 24×24 Self-Similarity Matrix and Foote Checkerboard Novelty sensor run deterministically in Python/NumPy in under 5 milliseconds with zero extra LLM calls and zero extra credits.",
  },
] as const

const ENGINE_FAQ_ZH = [
  {
    q: "什么是 RAM-4 情绪 × 故事引擎？它和普通提示词剪辑有什么区别？",
    a: "RAM-4（Rookie Affective Model 2+2）用连续的唤醒度 Arousal（张力）与效价 Valence（冷暖极性）配合引擎实测的认知节律 R(t) 与跨模态咬合度 C(t)，把导演意图与成片真实像素/音频闭环对照。开剪前你就能在 D3 蓝图上看到全片节奏与冷暖走向，而不是盲等成片开盲盒。",
  },
  {
    q: "静谧纪录片或极简产品片会被强行塞进戏剧反转吗？",
    a: "不会。虽然 RAM-4 内置六大经典叙事弧（先抑后扬、升落再升、持续攀升、先扬后抑、沉静下探、落升再落），但专门硬编码了 steady 静谧豁免态——对克制、低方差的静物与纪录片绝不报「弧线平淡」警告；而且所有结构与色彩体检只作为软建议，永不误拦导出。",
  },
  {
    q: "OKLCH 色彩管线怎么解决 AI 视频常见的「发脏、荧光塑料感」？",
    a: "Rookie 在感知均匀的 OKLCH 空间派生微倾中性灰（Tinted Neutrals）与本片专属冷暖双极色槽，保证风格帧到 60fps 正片色板零丢色；同时在 L1 色域体检中隔离极端过饱和荧光像素，杜绝模型靠刺眼霓虹拉高画面张力。",
  },
  {
    q: "24×24 SSM 结构听诊会拖慢渲染或消耗额外积分吗？",
    a: "不会。24×24 自相似矩阵与 Foote Checkerboard Novelty 卷积完全在确定性 L1 层运行，耗时低于 5 毫秒，零额外模型 Token，不消耗任何积分。",
  },
] as const

function buildEngineStructuredData(): string {
  const canonicalUrl = `${SITE_URL}${PAGE_PATH}`
  const graph = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "TechArticle",
        "@id": `${canonicalUrl}#article`,
        url: canonicalUrl,
        headline: PAGE_TITLE,
        description: PAGE_DESCRIPTION,
        inLanguage: "en-US",
        author: { "@id": `${SITE_URL}/#organization` },
        publisher: { "@id": `${SITE_URL}/#organization` },
        isPartOf: { "@id": `${SITE_URL}/#website` },
        about: [
          { "@type": "Thing", name: "Computational Filmmaking" },
          { "@type": "Thing", name: "Valence-Arousal Affective Model" },
          { "@type": "Thing", name: "OKLCH Color Space" },
          { "@type": "Thing", name: "AI-Native Video Editing Engine" },
        ],
      },
      {
        "@type": "FAQPage",
        "@id": `${canonicalUrl}#faq`,
        mainEntity: ENGINE_FAQ_EN.map((item) => ({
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
          { "@type": "ListItem", position: 2, name: "Emotion × Story Engine", item: canonicalUrl },
        ],
      },
    ],
  }
  return JSON.stringify(graph).replace(/</g, "\\u003c")
}

export const Route = createFileRoute("/engine")({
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
          children: buildEngineStructuredData(),
        },
      ],
    }
  },
  component: EnginePage,
})

function EnginePage() {
  const { t, i18n } = useTranslation()
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? "en").toLowerCase().startsWith("zh")
  const { isAuthenticated, setLoginOpen } = useAuth()
  const navigate = useNavigate()
  const [selectedArc, setSelectedArc] = useState<ArcId>("man_in_a_hole")

  const handleOpenStudio = () => {
    if (isAuthenticated) void navigate({ to: "/home" })
    else setLoginOpen(true)
  }

  const arcOptions = useMemo<SegmentOption<ArcId>[]>(
    () =>
      NARRATIVE_ARCS.map((arc) => ({
        value: arc.id,
        label: isZh ? arc.labelZh : arc.labelEn,
      })),
    [isZh],
  )

  const activeArc = useMemo(
    () => NARRATIVE_ARCS.find((arc) => arc.id === selectedArc) ?? NARRATIVE_ARCS[0],
    [selectedArc],
  )

  const chartSeries = useMemo<TrendSeries[]>(
    () => [
      {
        label: isZh ? "Valence（0 冷压 · 5 中性 · 10 暖燃）" : "Valence (0 cool · 5 neutral · 10 warm)",
        values: activeArc.valence.map((v) => +(v / 10).toFixed(1)),
        color: "var(--chart-3)",
      },
      {
        label: isZh ? "Arousal（0 静谧 · 10 高燃）" : "Arousal (0 calm · 10 intense)",
        values: activeArc.arousal.map((a) => +(a / 10).toFixed(1)),
        color: "var(--chart-1)",
        previous: true,
      },
    ],
    [activeArc, isZh],
  )

  const dimensions = isZh ? RAM4_DIMENSIONS_ZH : RAM4_DIMENSIONS_EN
  const engines = isZh ? BUILTIN_ENGINES_ZH : BUILTIN_ENGINES_EN
  const faqs = isZh ? ENGINE_FAQ_ZH : ENGINE_FAQ_EN

  return (
    <div className="min-h-svh bg-background text-foreground">
      <PublicSiteHeader currentPath="/engine" maxWidthClass="max-w-5xl" />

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
              { label: t("landing.footerItems.engine") },
            ]}
          />

          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="neutral" size="md">
              RAM-4 · 2+2 Affective Model
            </Badge>
            <Badge tone="neutral" size="md">
              {isZh ? "OKLCH 电影色彩管线" : "OKLCH Color Pipeline"}
            </Badge>
            <Badge tone="success" size="md">
              {isZh ? "<5ms 确定性结构听诊" : "<5ms Deterministic Sensor"}
            </Badge>
          </div>

          <h1 className="max-w-3xl text-3xl font-normal tracking-[-0.03em] sm:text-4xl">
            {isZh
              ? "RAM-4 情绪 × 故事引擎与 OKLCH 电影色彩管线"
              : "RAM-4 Emotion × Story Engine & Perceptual OKLCH Color"}
          </h1>

          <p className="max-w-2xl text-base leading-relaxed text-muted-foreground">
            {isZh
              ? "把计算电影学写进 AI 原生剪辑底层：开剪前先在 D3 蓝图上敲定连续情绪弧线，用 24×24 自相似传感器在 5 毫秒内揪出中段水时长，并用 OKLCH 色彩管线彻底告别发脏过饱和的 AI 塑料感。"
              : "Computational filmmaking built directly into Rookie's native editing engine. Shape the continuous Valence × Arousal trajectory on a pre-render D3 blueprint, catch mid-film stagnation in under 5ms, and grade in perceptual OKLCH to eliminate oversaturated AI slop."}
          </p>

          <div className="flex flex-wrap items-center gap-3">
            <Button variant="primary" onClick={handleOpenStudio}>
              {isZh ? "在 Studio 体验编导过稿" : "Try Director Blueprint in Studio"}
            </Button>
            <Link to="/gallery">
              <Button variant="secondary" iconRight={<ArrowUpRight className="size-3.5" />}>
                {isZh ? "看真实成片效果" : "Watch Real Films"}
              </Button>
            </Link>
          </div>

          {/* AffectUI NumberTicker Telemetry Strip */}
          <div className="grid grid-cols-2 gap-3 border-t border-subtle pt-6 sm:grid-cols-4">
            <div className="space-y-1">
              <div className="font-mono text-2xl font-normal tracking-tight text-foreground tabular-nums">
                &lt;<NumberTicker value={5} duration={700} />
                <span className="ml-1 text-sm text-muted-foreground">ms</span>
              </div>
              <div className="text-xs text-muted-foreground">
                {isZh ? "24×24 SSM 结构听诊" : "24×24 SSM structural check"}
              </div>
            </div>
            <div className="space-y-1">
              <div className="font-mono text-2xl font-normal tracking-tight text-foreground tabular-nums">
                <NumberTicker value={6} duration={700} delay={60} />
                <span className="ml-1 text-sm text-muted-foreground">+1</span>
              </div>
              <div className="text-xs text-muted-foreground">
                {isZh ? "经典叙事弧 + 静谧豁免" : "Narrative arcs + steady mode"}
              </div>
            </div>
            <div className="space-y-1">
              <div className="font-mono text-2xl font-normal tracking-tight text-foreground tabular-nums">
                <NumberTicker value={60} duration={800} delay={120} />
                <span className="ml-1 text-sm text-muted-foreground">fps</span>
              </div>
              <div className="text-xs text-muted-foreground">
                {isZh ? "OKLCH 原生渲染内核" : "Native OKLCH render engine"}
              </div>
            </div>
            <div className="space-y-1">
              <div className="font-mono text-2xl font-normal tracking-tight text-foreground tabular-nums">
                -<NumberTicker value={16} duration={850} delay={180} />
                <span className="ml-1 text-sm text-muted-foreground">LUFS</span>
              </div>
              <div className="text-xs text-muted-foreground">
                {isZh ? "四总线确定性广播响度" : "Deterministic four-bus mix"}
              </div>
            </div>
          </div>
        </section>

        {/* Interactive Narrative Arc Explorer — AffectUI SegmentedControl + TrendChart + BlurCrossfade */}
        <section aria-labelledby="engine-arcs-heading" className="space-y-5">
          <div className="space-y-1.5">
            <h2 id="engine-arcs-heading" className="text-xl font-normal tracking-[-0.02em] sm:text-2xl">
              {isZh
                ? "六大经典叙事弧 + 静谧片豁免（steady）"
                : "Six Classic Narrative Arcs + Steady Film Exemption"}
            </h2>
            <p className="max-w-2xl text-sm text-muted-foreground">
              {isZh
                ? "切换下方弧型，图表与解读会随 AffectUI 动效平滑过渡；悬停或使用方向键可在各幕间逐点查看 Valence 与 Arousal 坐标。"
                : "Switch arcs below to watch both Valence and Arousal trajectories glide into place—hover or use arrow keys across acts to inspect exact readings."}
            </p>
          </div>

          <div className="overflow-x-auto pb-1 thin-scroll">
            <SegmentedControl
              variant="tray"
              size="sm"
              aria-label={isZh ? "选择情绪叙事弧" : "Select narrative arc"}
              options={arcOptions}
              value={selectedArc}
              onChange={setSelectedArc}
            />
          </div>

          <Card>
            <CardContent className="grid grid-cols-1 gap-6 p-5 lg:grid-cols-[1.25fr_1fr] lg:items-center">
              <div className="space-y-3 rounded-lg border border-subtle bg-muted p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs text-muted-foreground">
                  <span>{isZh ? "RAM-4 情绪轨迹（悬停/方向键可探针）" : "RAM-4 AFFECTIVE TRAJECTORY (HOVER TO SCRUB)"}</span>
                  <div className="flex items-center gap-4">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="size-2 rounded-full bg-chart-3" />
                      <span>Valence</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="size-2 rounded-full bg-chart-1" />
                      <span>Arousal</span>
                    </span>
                  </div>
                </div>

                <TrendChart
                  labels={isZh ? ACT_LABELS_ZH : ACT_LABELS_EN}
                  series={chartSeries}
                  variant="line"
                  height={176}
                  zero={false}
                  format={(n) => `${n.toFixed(1)} / 10`}
                  axisFormat={(n) => n.toFixed(0)}
                  label={isZh ? `${activeArc.labelZh} 情绪弧线` : `${activeArc.labelEn} affective curve`}
                />
              </div>

              <BlurCrossfade id={`${activeArc.id}-${isZh ? "zh" : "en"}`} duration={360} blur={8}>
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-lg font-medium tracking-tight">
                      {isZh ? `${activeArc.labelZh}（${activeArc.labelEn}）` : activeArc.labelEn}
                    </h3>
                    {activeArc.id === "steady" && (
                      <Badge tone="success" size="sm">
                        {isZh ? "免警告豁免" : "Exempt"}
                      </Badge>
                    )}
                  </div>
                  <p className="text-sm font-medium text-foreground">
                    {isZh ? activeArc.shapeZh : activeArc.shapeEn}
                  </p>
                  <p className="text-sm leading-relaxed text-muted-foreground">
                    {isZh ? activeArc.noteZh : activeArc.noteEn}
                  </p>
                  <div className="rounded-md bg-muted px-3 py-2.5 text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">
                      {isZh ? "典型适用题材：" : "Best suited for: "}
                    </span>
                    {isZh ? activeArc.bestForZh : activeArc.bestForEn}
                  </div>
                </div>
              </BlurCrossfade>
            </CardContent>
          </Card>
        </section>

        {/* 2+2 Model & Structural Sensor */}
        <section aria-labelledby="ram4-grid-heading" className="space-y-5">
          <div className="space-y-1.5">
            <h2 id="ram4-grid-heading" className="text-xl font-normal tracking-[-0.02em] sm:text-2xl">
              {isZh ? "2+2 正交情绪坐标与 <5ms 结构听诊" : "2+2 Orthogonal Model & <5ms Structural Sensor"}
            </h2>
            <p className="max-w-2xl text-sm text-muted-foreground">
              {isZh
                ? "规划态（编导意图）与实测态（60 帧真实 OKLab 画面 + 4-Stem 音频能量）严格物理分轨，杜绝自欺欺人的模型自评。"
                : "Planned director intent and measured audiovisual telemetry stay physically separated—eliminating circular self-scoring."}
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {dimensions.map((item) => (
              <Card key={item.name}>
                <CardHeader titleAs="h3" title={item.name} description={item.tag} />
                <CardContent>
                  <p className="text-sm leading-relaxed text-muted-foreground">{item.body}</p>
                </CardContent>
              </Card>
            ))}
          </div>

          <Card>
            <CardHeader
              titleAs="h3"
              title={
                isZh
                  ? "24×24 自相似矩阵（SSM）+ 四条防误判护栏"
                  : "24×24 Self-Similarity Matrix (SSM) & Four Guardrails"
              }
              description={
                isZh
                  ? "Foote Checkerboard Novelty · 零额外 Token · 实测 <5ms"
                  : "Foote Checkerboard Novelty · Zero extra LLM tokens · <5ms deterministic run"
              }
            />
            <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {(isZh
                ? [
                    "仅作软建议（upgrade），绝不因为情绪曲线误拦正式导出。",
                    "按本片自身中位明度与色温中心化，暗调黑曜石与暖白片平等标尺。",
                    "黑白或低彩度胶片自动降权彩度通道，改由光影反差与声学动态主导。",
                    "过饱和荧光色被强制隔离进色彩告警，绝不线性拉高情绪张力分。",
                  ]
                : [
                    "Strictly soft upgrade advice—never triggers false export blocks or Goodhart score gaming.",
                    "Centered relative to each film's own median OKLab look so obsidian-dark and warm-paper cuts share a fair scale.",
                    "Monochrome or low-chroma films automatically down-weight chroma in favor of luminance contrast and audio dynamics.",
                    "Extreme fluorescent chroma is isolated into oversaturation telemetry and never inflates Arousal or Valence.",
                  ]
              ).map((point) => (
                <div
                  key={point}
                  className="flex items-start gap-2.5 rounded-lg bg-muted p-3 text-sm text-muted-foreground"
                >
                  <Check className="mt-0.5 size-4 shrink-0 text-success" />
                  <span>{point}</span>
                </div>
              ))}
            </CardContent>
          </Card>
        </section>

        {/* Built-in Six-Engine Stack */}
        <section aria-labelledby="builtin-engines-heading" className="space-y-5">
          <div className="space-y-1.5">
            <h2 id="builtin-engines-heading" className="text-xl font-normal tracking-[-0.02em] sm:text-2xl">
              {isZh
                ? "不止懂情绪：六大专业后期引擎原生内置"
                : "Six Built-In Production Engines — Zero External Editor Glue"}
            </h2>
            <p className="max-w-2xl text-sm text-muted-foreground">
              {isZh
                ? "无需在本地安装 AE、Premiere、达芬奇或剪映，也无需外接脆弱的桌面软件插件。"
                : "No local After Effects, Premiere, DaVinci Resolve, or CapCut installs—and no brittle desktop plugin bridges."}
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {engines.map((item) => {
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

        {/* Smooth AffectUI FAQ */}
        <section aria-labelledby="engine-faq-heading" className="space-y-4 border-t border-subtle pt-10">
          <h2 id="engine-faq-heading" className="text-xl font-normal tracking-[-0.02em] sm:text-2xl">
            {isZh ? "引擎常见问题" : "Engine FAQ"}
          </h2>
          <PublicFaqAccordion items={faqs} />
        </section>

        {/* Cross-links */}
        <section className="flex flex-col items-start justify-between gap-4 rounded-xl border border-subtle bg-card p-6 sm:flex-row sm:items-center">
          <div className="space-y-1">
            <h2 className="text-base font-medium">
              {isZh
                ? "想看这套原生引擎和 AE / PR / 剪映外挂插件的逐项对比？"
                : "Compare Rookie's built-in engine against external-editor MCP plugins"}
            </h2>
            <p className="text-sm text-muted-foreground">
              {isZh
                ? "逐维对照可靠性、动效合成、OKLCH 调色、四轨混音与情绪结构听诊。"
                : "Side-by-side breakdown across reliability, motion graphics, color grading, audio mixing, and visual QA."}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link to="/compare/ai-native-vs-editor-plugins">
              <Button variant="secondary" iconRight={<ArrowUpRight className="size-3.5" />}>
                {t("landing.footerItems.compare")}
              </Button>
            </Link>
            <Link to="/desktop">
              <Button variant="ghost">{t("landing.footerItems.desktop")}</Button>
            </Link>
          </div>
        </section>
      </main>

      <PublicSiteFooter maxWidthClass="max-w-5xl" />
    </div>
  )
}
