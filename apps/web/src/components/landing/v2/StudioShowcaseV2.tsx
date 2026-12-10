import { motion } from "motion/react"
import { useEffect, useRef, useState } from "react"

import { LogoMark } from "@/components/LogoMark"
import {
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  FileText,
  Film,
  Image as ImageIcon,
  PanelLeft,
  PanelRight,
  Pause,
  Play,
  Plus,
  Sparkles,
  Volume2,
  VolumeX,
  X,
} from "@/components/ui/icons"
import { cn } from "@/lib/utils"
import { LANDING_GALLERY, type LandingGalleryItem } from "../content"
import { useReducedMotion } from "../motion"
import { useLandingCreate } from "../useLandingCreate"
import { useLandingV2Copy } from "./copy"
import { HeroOpticsCanvas } from "./HeroOpticsCanvas"
import { EDITORIAL_EASE } from "./scroll-motion"

interface Attachment {
  name: string
  kind: "video" | "doc" | "image"
}

interface ToolStep {
  label: string
  meta: string
}

interface SceneBeat {
  id: string
  label: string
  note: string
  startSec: number
  durationText: string
  revised?: boolean
  revisedNote?: string
}

interface Scenario {
  id: LandingGalleryItem["id"]
  demoSlug: string
  tabLabel: string
  projectName: string
  aspect: "16:9" | "9:16"
  aspectLabel: string
  videoUrl: string
  posterUrl: string
  v2SeekSec: number
  durationLabel: string
  selectionBoxLabel: string
  attachments: Attachment[]
  userPrompt: string
  v1ReceiptSummary: string
  v1ReceiptElapsed: string
  v1Tools: ToolStep[]
  v1Reply: string
  v1TabTitle: string
  v2TabTitle: string
  revisionPrompt: string
  revisionChip: string
  revisionWorking: string
  v2ReceiptSummary: string
  v2ReceiptElapsed: string
  v2Tools: ToolStep[]
  v2Reply: string
  v2Badge: string
  scenes: SceneBeat[]
  v2Scenes: SceneBeat[]
}

type RightTabKey = "v1" | "v2" | "storyboard"

const DEMO_BASE = "https://repurposer.tos-ap-southeast-1.volces.com/demo/outputs"
const STRIPE_DEMO_URL = `${DEMO_BASE}/product-promo-stripe-demo-65b14620.mp4`
const STRIPE_DEMO_POSTER = `${DEMO_BASE}/product-promo-stripe-demo-poster-a9296064.webp`
const FORTITUDE_URL = `${DEMO_BASE}/ads-creator-fortitude-talking-head-8a7ef2e2.mp4`
const FORTITUDE_POSTER = `${DEMO_BASE}/ads-creator-fortitude-talking-head-poster-688cd343.webp`
const TYPE_3D_URL = `${DEMO_BASE}/visual-craft-3d-type-sculpture-5f00a224.mp4`
const TYPE_3D_POSTER = `${DEMO_BASE}/visual-craft-3d-type-sculpture-poster-5d515b94.webp`
const UK_MONTAGE_URL = `${DEMO_BASE}/vlog-discover-uk-montage-a03fdd9f.mp4`
const UK_MONTAGE_POSTER = `${DEMO_BASE}/vlog-discover-uk-montage-poster-2b24c640.webp`

const SCENARIOS_ZH: Scenario[] = [
  {
    id: "product-promo",
    demoSlug: "product-promo-stripe-demo",
    tabLabel: "官网与产品演示",
    projectName: "Stripe 金融交互演示",
    aspect: "16:9",
    aspectLabel: "16:9 · 高帧率实时预览",
    videoUrl: STRIPE_DEMO_URL,
    posterUrl: STRIPE_DEMO_POSTER,
    v2SeekSec: 9.0,
    durationLabel: "0:30",
    selectionBoxLabel: "已框选 · 第 2 幕数据曲线区",
    attachments: [
      { name: "stripe.com", kind: "doc" },
      { name: "分幕方案 ✓ 已拍板", kind: "doc" },
    ],
    userPrompt: "给 https://stripe.com 做一支 30 秒高精交互界面与数据演示片，告别呆板 PPT 感。",
    v1ReceiptSummary: "分镜已确认 → 高帧率界面动画与分轨混音 · v1 已保存",
    v1ReceiptElapsed: "42s",
    v1Tools: [
      { label: "采集官网品牌色与核心流程，呈交 5 幕编排表获批", meta: "先对分镜" },
      { label: "以高帧率动画呈现结账交互、营收曲线与跨境资金流", meta: "一体视觉" },
      { label: "配英文旁白、清脆 UI 拟音与逐帧质检", meta: "-16 LUFS" },
    ],
    v1Reply: "第一版已通过逐帧质检。结账交互、营收曲线和多币种切换均已重绘为高帧率动画，混音已完成响度标准化。",
    v1TabTitle: "初剪 · v1",
    v2TabTitle: "精修 · v2",
    revisionPrompt: "把框选的营收曲线区域放大一点，高光加一层克制辉光，只重算第 2 幕。",
    revisionChip: "「框选营收曲线放大 + 微辉光，只改第 2 幕」",
    revisionWorking: "正在按幕增量重算第 2 幕，其余镜头与音轨复用缓存…",
    v2ReceiptSummary: "单幕增量热改完成 · 其余 4 幕零重渲 · v2 已保存",
    v2ReceiptElapsed: "2.4s",
    v2Tools: [
      { label: "通过画面框选精准锁定第 2 幕数据大盘对象", meta: "框选定位" },
      { label: "按幕增量重算画面并直接复用已混音轨", meta: "2.4s 热改" },
    ],
    v2Reply: "已生成 v2：只放大了第 2 幕营收曲线并叠加细腻高光，其余 4 幕与整片音轨纹丝不动，v1 完整留档随时对比。",
    v2Badge: "v2 · 单幕热改 2.4s",
    scenes: [
      { id: "s1", label: "01 实时结账钩子", note: "原生重绘结账点击交互，0.4 秒内直入产品价值", startSec: 0, durationText: "6.0s" },
      { id: "s2", label: "02 营收大盘曲线", note: "高帧率数据动画与多币种切换，配清脆 UI 拟音", startSec: 6.0, durationText: "9.0s" },
      { id: "s3", label: "03 跨境流与落版", note: "全球资金流弧线 + 99.999% 稳定率刻度定格收尾", startSec: 15.0, durationText: "15.0s" },
    ],
    v2Scenes: [
      { id: "s1", label: "01 实时结账钩子", note: "原生重绘结账点击交互，0.4 秒内直入产品价值", startSec: 0, durationText: "6.0s" },
      {
        id: "s2",
        label: "02 营收大盘曲线",
        note: "框选放大曲线区并叠加克制高光，按幕热改耗时 2.4s",
        startSec: 6.0,
        durationText: "9.0s",
        revised: true,
        revisedNote: "框选热改 · 2.4s",
      },
      { id: "s3", label: "03 跨境流与落版", note: "全球资金流弧线 + 99.999% 稳定率刻度定格收尾", startSec: 15.0, durationText: "15.0s" },
    ],
  },
  {
    id: "talking-head",
    demoSlug: "ads-creator-fortitude-talking-head",
    tabLabel: "9:16 抠像口播",
    projectName: "破框抠像视觉口播",
    aspect: "9:16",
    aspectLabel: "9:16 · 智能抠像",
    videoUrl: FORTITUDE_URL,
    posterUrl: FORTITUDE_POSTER,
    v2SeekSec: 6.5,
    durationLabel: "0:34",
    selectionBoxLabel: "已框选 · 破框人物前景与数据字",
    attachments: [
      { name: "raw-talking-head.mp4", kind: "video" },
      { name: "分幕方案 ✓ 已拍板", kind: "doc" },
    ],
    userPrompt: "把这段竖屏口播精剪成杂志感高完播短视频：删掉气口，关键观点做人物抠像破框加全屏代码隐喻画面。",
    v1ReceiptSummary: "去气口、本地智能抠像与 3 段代码画面合成 · v1 已保存",
    v1ReceiptElapsed: "31s",
    v1Tools: [
      { label: "自动测算逐词时间轴与停顿气口，收紧口播节奏", meta: "词轴踩拍" },
      { label: "本地零额外扣费提取透明人像前景，破框叠加滚动数字", meta: "智能抠像" },
      { label: "竖屏平台安全区与字幕对比度逐帧核验通过", meta: "质检通过" },
    ],
    v1Reply: "初剪已出：多余气口已剪净，3 处核心观点切入全屏动态隐喻画面与破框人像抠像，结尾切回纯真人裸镜收口，竖屏安全区全部避让。",
    v1TabTitle: "初剪 · v1",
    v2TabTitle: "精修 · v2",
    revisionPrompt: "把框选的滚动数字字号放大一档，背景虚化再柔和一点，保留原人声节奏。",
    revisionChip: "「框选数字放大一档，背景虚化更柔和」",
    revisionWorking: "正在局部更新破框幕数字字号与背景虚化…",
    v2ReceiptSummary: "局部更新破框幕视觉 · 人声零重混 · v2 已保存",
    v2ReceiptElapsed: "2.1s",
    v2Tools: [
      { label: "框选定位第 2 幕滚动数字与底图层", meta: "框选定位" },
      { label: "单幕热改完成并直接复用原人声音轨", meta: "2.1s 热改" },
    ],
    v2Reply: "已生成 v2：破框幕的滚动数字已放大一档且背景更柔和，其余镜头与人声节奏完全未受影响。",
    v2Badge: "v2 · 抠像幕精修",
    scenes: [
      { id: "s1", label: "01 零缓冲开场", note: "直切核心金句，纯人声配轻拟音建立信任感", startSec: 0, durationText: "6.5s" },
      { id: "s2", label: "02 破框抠像实证", note: "智能抠出人物前景叠滚动数据与全屏动态视觉", startSec: 6.5, durationText: "14.0s" },
      { id: "s3", label: "03 真人裸镜收口", note: "克制情绪留白收尾，守住竖屏点赞评论安全区", startSec: 20.5, durationText: "13.5s" },
    ],
    v2Scenes: [
      { id: "s1", label: "01 零缓冲开场", note: "直切核心金句，纯人声配轻拟音建立信任感", startSec: 0, durationText: "6.5s" },
      {
        id: "s2",
        label: "02 破框抠像实证",
        note: "框选放大数字字号并加深背景虚化，单幕热改 2.1s",
        startSec: 6.5,
        durationText: "14.0s",
        revised: true,
        revisedNote: "字号 + 虚化",
      },
      { id: "s3", label: "03 真人裸镜收口", note: "克制情绪留白收尾，守住竖屏点赞评论安全区", startSec: 20.5, durationText: "13.5s" },
    ],
  },
  {
    id: "text-animation",
    demoSlug: "visual-craft-3d-type-sculpture",
    tabLabel: "3D 动态视觉",
    projectName: "3D 字体空间雕塑",
    aspect: "16:9",
    aspectLabel: "16:9 · 高帧率 3D",
    videoUrl: TYPE_3D_URL,
    posterUrl: TYPE_3D_POSTER,
    v2SeekSec: 5.2,
    durationLabel: "0:16",
    selectionBoxLabel: "已框选 · 穿字母隧道转场帧",
    attachments: [{ name: "manifesto-copy.txt", kind: "doc" }],
    userPrompt: "做一支 16 秒的高帧率 3D 文字动画，从旋转的立体字柱推进到字母隧道。",
    v1ReceiptSummary: "高帧率 3D 空间排版与重拍拟音合成 · v1 已保存",
    v1ReceiptElapsed: "19s",
    v1Tools: [
      { label: "纯 HTML + WebGL 帧确定性渲染 4K 锐度立体字圆柱", meta: "高帧率 3D" },
      { label: "以毫秒级精度对齐鼓点、90° 翻转和镜头推进", meta: "节拍同步" },
      { label: "预览与离线导出同核校验，零跳帧零模糊", meta: "同核渲染" },
    ],
    v1Reply: "第一版已完成。高帧率 3D 排版动画包含旋转字柱、90° 丝带翻转和穿越字母的推进镜头，结尾定格在品牌画面。",
    v1TabTitle: "初剪 · v1",
    v2TabTitle: "精修 · v2",
    revisionPrompt: "中段穿字母转场收紧 0.2 秒，并叠加一个低频重击音效压在重拍上。",
    revisionChip: "「收紧穿字母转场 + 重拍低频重击」",
    revisionWorking: "正在微调第 2 幕穿镜缓动曲线与拟音踩点…",
    v2ReceiptSummary: "中段节拍与重音精修完成 · v2 已保存",
    v2ReceiptElapsed: "1.8s",
    v2Tools: [
      { label: "收紧穿字母推进曲线至 180ms 惯性急刹", meta: "变速曲线" },
      { label: "在重拍帧挂载定制低频重击拟音", meta: "四轨混音" },
    ],
    v2Reply: "已生成 v2：穿字母转场更利落并精准压在低频重击上，开头圆柱与落版定格保持原样。",
    v2Badge: "v2 · 穿镜节奏拉紧",
    scenes: [
      { id: "s1", label: "01 3D 立体字圆柱", note: "印刷级高反差大字包裹旋转圆柱，瞬间建立空间感", startSec: 0, durationText: "5.2s" },
      { id: "s2", label: "02 穿字母四壁隧道", note: "镜头直穿巨型字母孔洞切入透视字墙", startSec: 5.2, durationText: "5.8s" },
      { id: "s3", label: "03 钴蓝透视落版", note: "高速冲刺急刹落定，留出干净海报级停顿", startSec: 11.0, durationText: "5.0s" },
    ],
    v2Scenes: [
      { id: "s1", label: "01 3D 立体字圆柱", note: "印刷级高反差大字包裹旋转圆柱，瞬间建立空间感", startSec: 0, durationText: "5.2s" },
      {
        id: "s2",
        label: "02 穿字母四壁隧道",
        note: "推进缓动收紧至 180ms 并对齐低频重击拟音",
        startSec: 5.2,
        durationText: "5.6s",
        revised: true,
        revisedNote: "急刹 · 重击拟音",
      },
      { id: "s3", label: "03 钴蓝透视落版", note: "高速冲刺急刹落定，留出干净海报级停顿", startSec: 10.8, durationText: "5.0s" },
    ],
  },
  {
    id: "knowledge-explainer",
    demoSlug: "vlog-discover-uk-montage",
    tabLabel: "高能旅拍蒙太奇",
    projectName: "发现英国 · 踩点蒙太奇",
    aspect: "16:9",
    aspectLabel: "16:9 · 毫秒级节拍同步",
    videoUrl: UK_MONTAGE_URL,
    posterUrl: UK_MONTAGE_POSTER,
    v2SeekSec: 7.4,
    durationLabel: "0:18",
    selectionBoxLabel: "已框选 · 对角分屏与物体抠像",
    attachments: [
      { name: "uk-trip-photos (14)", kind: "image" },
      { name: "upbeat-track.mp3", kind: "doc" },
    ],
    userPrompt: "把这 14 张英国旅行照片剪成 18 秒高能踩点蒙太奇，配对角斜切分屏和主体抠像落版。",
    v1ReceiptSummary: "毫秒级节拍分析、节奏快剪与主体定格 · v1 已保存",
    v1ReceiptElapsed: "24s",
    v1Tools: [
      { label: "以毫秒级精度定位重拍，按节奏编排快速切镜", meta: "毫秒级节拍同步" },
      { label: "组合对角斜切分屏、清爽交替地标标签与胶片调色", meta: "空间合成" },
      { label: "智能抠出主角建筑/人物前景完成纯黑落版定格", meta: "物体抠像" },
    ],
    v1Reply: "已生成 18 秒高能旅拍蒙太奇：第 0 帧直接拉镜起势，中段踩准重拍连闪并穿插对角分屏，结尾用主体抠像定格收束。",
    v1TabTitle: "初剪 · v1",
    v2TabTitle: "精修 · v2",
    revisionPrompt: "把中段对角分屏多留半秒给大本钟特写，高光加一点暖胶片光晕。",
    revisionChip: "「延长大本钟分屏 + 暖胶片光晕」",
    revisionWorking: "正在微调对角分屏时长与电影光学光晕…",
    v2ReceiptSummary: "已更新分屏停留与胶片光晕 · v2 已保存",
    v2ReceiptElapsed: "2.2s",
    v2Tools: [
      { label: "微调中段斜切分屏与大本钟特写停留 +0.5s", meta: "节奏微调" },
      { label: "叠加克制暖色高光光晕与银盐颗粒", meta: "电影光学" },
    ],
    v2Reply: "已生成 v2：大本钟对角分屏多留了半秒呼吸感并叠上暖胶片光晕，其余卡点节奏与落版抠像原封未动。",
    v2Badge: "v2 · 光学与呼吸感",
    scenes: [
      { id: "s1", label: "01 第 0 帧拉镜钩子", note: "主角画面直接推拉起势，零拖沓进入鼓点", startSec: 0, durationText: "4.5s" },
      { id: "s2", label: "02 重拍连闪与斜切", note: "以毫秒级精度同步节拍与切点，衔接对角分屏和地标字幕", startSec: 4.5, durationText: "8.5s" },
      { id: "s3", label: "03 主体抠像落版", note: "智能抠出主体轮廓叠纯黑定格收尾", startSec: 13.0, durationText: "5.0s" },
    ],
    v2Scenes: [
      { id: "s1", label: "01 第 0 帧拉镜钩子", note: "主角画面直接推拉起势，零拖沓进入鼓点", startSec: 0, durationText: "4.5s" },
      {
        id: "s2",
        label: "02 重拍连闪与斜切",
        note: "大本钟斜切分屏延长 0.5s 并叠加暖胶片光晕",
        startSec: 4.5,
        durationText: "9.0s",
        revised: true,
        revisedNote: "+0.5s · 胶片光晕",
      },
      { id: "s3", label: "03 主体抠像落版", note: "智能抠出主体轮廓叠纯黑定格收尾", startSec: 13.5, durationText: "5.0s" },
    ],
  },
]

const SCENARIOS_EN: Scenario[] = [
  {
    id: "product-promo",
    demoSlug: "product-promo-stripe-demo",
    tabLabel: "Product & UI Demo",
    projectName: "Stripe Interactive Demo",
    aspect: "16:9",
    aspectLabel: "16:9 · High frame rate",
    videoUrl: STRIPE_DEMO_URL,
    posterUrl: STRIPE_DEMO_POSTER,
    v2SeekSec: 9.0,
    durationLabel: "0:30",
    selectionBoxLabel: "Box-selected · Scene 2 revenue chart",
    attachments: [
      { name: "stripe.com", kind: "doc" },
      { name: "Storyboard ✓ Approved", kind: "doc" },
    ],
    userPrompt: "Make a 30-second interactive UI & data demo for https://stripe.com—zero stiff slide decks.",
    v1ReceiptSummary: "Storyboard approved → high-frame-rate UI animation & 4-bus mix · v1 saved",
    v1ReceiptElapsed: "42s",
    v1Tools: [
      { label: "Extracted brand palette & aligned 5-scene storyboard first", meta: "Plan first" },
      { label: "Rebuilt live checkout click, revenue chart & flow arcs at a high frame rate", meta: "Unified track" },
      { label: "Mixed narration, crisp UI SFX & passed frame-by-frame QA", meta: "-16 LUFS" },
    ],
    v1Reply: "The first cut passed frame review. Checkout interactions, revenue curves, and currency changes are animated at a high frame rate. Audio loudness has been normalized.",
    v1TabTitle: "First cut · v1",
    v2TabTitle: "Revised · v2",
    revisionPrompt: "Scale up the box-selected revenue chart slightly and add a subtle highlight glow—patch scene 2 only.",
    revisionChip: "“Scale boxed chart + subtle glow (scene 2 only)”",
    revisionWorking: "Hot-patching scene 2 via scene cache; other scenes & audio untouched…",
    v2ReceiptSummary: "Single-scene hot patch · 4 scenes cached · v2 saved",
    v2ReceiptElapsed: "2.4s",
    v2Tools: [
      { label: "Targeted Scene 2 dashboard object via on-screen box selection", meta: "Box select" },
      { label: "Incremental scene render reusing cached 4-bus audio mix", meta: "2.4s patch" },
    ],
    v2Reply: "Opened v2 — enlarged the Scene 2 revenue curve with subtle glow in 2.4s while every other scene, audio track, and v1 stay completely untouched.",
    v2Badge: "v2 · 2.4s scene patch",
    scenes: [
      { id: "s1", label: "01 Checkout Hook", note: "Pixel-sharp rebuilt checkout click enters value in under a second", startSec: 0, durationText: "6.0s" },
      { id: "s2", label: "02 Live Revenue Curve", note: "High-frame-rate chart animation & currency flips paired with crisp UI clicks", startSec: 6.0, durationText: "9.0s" },
      { id: "s3", label: "03 Global Flow Close", note: "Cross-border arcs & 99.999% uptime meter lock the final hold", startSec: 15.0, durationText: "15.0s" },
    ],
    v2Scenes: [
      { id: "s1", label: "01 Checkout Hook", note: "Pixel-sharp rebuilt checkout click enters value in under a second", startSec: 0, durationText: "6.0s" },
      {
        id: "s2",
        label: "02 Live Revenue Curve",
        note: "Box-selected chart scaled up with subtle glow via 2.4s scene cache",
        startSec: 6.0,
        durationText: "9.0s",
        revised: true,
        revisedNote: "Box patch · 2.4s",
      },
      { id: "s3", label: "03 Global Flow Close", note: "Cross-border arcs & 99.999% uptime meter lock the final hold", startSec: 15.0, durationText: "15.0s" },
    ],
  },
  {
    id: "talking-head",
    demoSlug: "ads-creator-fortitude-talking-head",
    tabLabel: "9:16 Cutout Talk",
    projectName: "Mental Fortitude Cut",
    aspect: "9:16",
    aspectLabel: "9:16 · Smart Matting",
    videoUrl: FORTITUDE_URL,
    posterUrl: FORTITUDE_POSTER,
    v2SeekSec: 6.5,
    durationLabel: "0:34",
    selectionBoxLabel: "Box-selected · Pop-out cutout & counter",
    attachments: [
      { name: "raw-talking-head.mp4", kind: "video" },
      { name: "Storyboard ✓ Approved", kind: "doc" },
    ],
    userPrompt: "Edit my vertical talking-head into a high-retention editorial cut: trim pauses, pop me out over live counters & full-screen code B-roll.",
    v1ReceiptSummary: "Pause cuts, zero-credit matting & 3 code cutaways · v1 saved",
    v1ReceiptElapsed: "31s",
    v1Tools: [
      { label: "Mapped word timestamps & vocal breaths to tighten delivery", meta: "Word ruler" },
      { label: "Extracted clean alpha subject cutout locally over live counters", meta: "Smart matte" },
      { label: "Verified 9:16 social safe margins & caption contrast", meta: "QA passed" },
    ],
    v1Reply: "First cut is ready — dead air removed, three key points illustrated with full-screen motion metaphors and a pop-out subject cutout, closing on clean bare camera.",
    v1TabTitle: "First cut · v1",
    v2TabTitle: "Revised · v2",
    revisionPrompt: "Bump up the box-selected counter size one step and soften the background blur—keep voice timing intact.",
    revisionChip: "“Larger boxed counter + softer backdrop blur”",
    revisionWorking: "Hot-patching pop-out scene typography and blur layer…",
    v2ReceiptSummary: "Patched cutout scene · voice track cached · v2 saved",
    v2ReceiptElapsed: "2.1s",
    v2Tools: [
      { label: "Locked Scene 2 rolling counter & backdrop via box selection", meta: "Box select" },
      { label: "Single-scene re-render with cached dialogue mix", meta: "2.1s patch" },
    ],
    v2Reply: "Opened v2 — larger counter typography and softer backdrop blur applied to Scene 2 only; dialogue timing and all other scenes remain untouched.",
    v2Badge: "v2 · Cutout scene",
    scenes: [
      { id: "s1", label: "01 Zero-Buffer Hook", note: "Opens immediately on the thesis with clean voice & subtle SFX", startSec: 0, durationText: "6.5s" },
      { id: "s2", label: "02 Pop-Out Proof", note: "Smart foreground cutout layered over rolling numbers & code visuals", startSec: 6.5, durationText: "14.0s" },
      { id: "s3", label: "03 Bare-Camera Close", note: "Uncluttered emotional close respecting 9:16 UI safe zones", startSec: 20.5, durationText: "13.5s" },
    ],
    v2Scenes: [
      { id: "s1", label: "01 Zero-Buffer Hook", note: "Opens immediately on the thesis with clean voice & subtle SFX", startSec: 0, durationText: "6.5s" },
      {
        id: "s2",
        label: "02 Pop-Out Proof",
        note: "Larger counter & softer backdrop blur patched in 2.1s",
        startSec: 6.5,
        durationText: "14.0s",
        revised: true,
        revisedNote: "Type + blur",
      },
      { id: "s3", label: "03 Bare-Camera Close", note: "Uncluttered emotional close respecting 9:16 UI safe zones", startSec: 20.5, durationText: "13.5s" },
    ],
  },
  {
    id: "text-animation",
    demoSlug: "visual-craft-3d-type-sculpture",
    tabLabel: "3D Motion Craft",
    projectName: "3D Type Sculpture",
    aspect: "16:9",
    aspectLabel: "16:9 · High-frame-rate 3D",
    videoUrl: TYPE_3D_URL,
    posterUrl: TYPE_3D_POSTER,
    v2SeekSec: 5.2,
    durationLabel: "0:16",
    selectionBoxLabel: "Box-selected · Zoom-through letter frame",
    attachments: [{ name: "manifesto-copy.txt", kind: "doc" }],
    userPrompt: "Make a 16-second high-frame-rate 3D kinetic typography showreel with a rotating type cylinder and zoom-through letter tunnel.",
    v1ReceiptSummary: "High-frame-rate 3D spatial typography & beat SFX · v1 saved",
    v1ReceiptElapsed: "19s",
    v1Tools: [
      { label: "Rendered 4K-sharp 3D type cylinder via HTML + WebGL runtime", meta: "High-frame-rate 3D" },
      { label: "Synced 90° ribbon flips & tunnel push to the beat with millisecond precision", meta: "Beat lock" },
      { label: "Verified live preview matches offline export frame-for-frame", meta: "Same engine" },
    ],
    v1Reply: "The first cut is ready. High-frame-rate 3D typography moves from a rotating type cylinder through a ribbon flip and a letter tunnel to a still end card.",
    v1TabTitle: "First cut · v1",
    v2TabTitle: "Revised · v2",
    revisionPrompt: "Tighten the zoom-through transition by 0.2s and layer a low impact hit right on the downbeat.",
    revisionChip: "“Tighter tunnel push + downbeat impact”",
    revisionWorking: "Refining Scene 2 speed curve and impact SFX timing…",
    v2ReceiptSummary: "Tightened transition & impact SFX · v2 saved",
    v2ReceiptElapsed: "1.8s",
    v2Tools: [
      { label: "Snapped tunnel deceleration curve to 180ms easing", meta: "Speed curve" },
      { label: "Placed custom low-end impact cue on downbeat frame", meta: "4-Bus Mix" },
    ],
    v2Reply: "Opened v2 — tunnel push lands tighter on the low-end hit while cylinder open and closing lockup remain untouched.",
    v2Badge: "v2 · Tighter push",
    scenes: [
      { id: "s1", label: "01 3D Type Cylinder", note: "Print-sharp high-contrast typography wrapped onto a rotating 3D cylinder", startSec: 0, durationText: "5.2s" },
      { id: "s2", label: "02 Letter Tunnel", note: "Camera pushes straight through giant type into a 4-wall tunnel", startSec: 5.2, durationText: "5.8s" },
      { id: "s3", label: "03 Cobalt Lockup", note: "High-speed brake into a crisp poster-grade hero hold", startSec: 11.0, durationText: "5.0s" },
    ],
    v2Scenes: [
      { id: "s1", label: "01 3D Type Cylinder", note: "Print-sharp high-contrast typography wrapped onto a rotating 3D cylinder", startSec: 0, durationText: "5.2s" },
      {
        id: "s2",
        label: "02 Letter Tunnel",
        note: "180ms snapped deceleration aligned to low-end impact SFX",
        startSec: 5.2,
        durationText: "5.6s",
        revised: true,
        revisedNote: "Snappy · Impact",
      },
      { id: "s3", label: "03 Cobalt Lockup", note: "High-speed brake into a crisp poster-grade hero hold", startSec: 10.8, durationText: "5.0s" },
    ],
  },
  {
    id: "knowledge-explainer",
    demoSlug: "vlog-discover-uk-montage",
    tabLabel: "Beat Montage",
    projectName: "Discover the UK",
    aspect: "16:9",
    aspectLabel: "16:9 · Millisecond beat sync",
    videoUrl: UK_MONTAGE_URL,
    posterUrl: UK_MONTAGE_POSTER,
    v2SeekSec: 7.4,
    durationLabel: "0:18",
    selectionBoxLabel: "Box-selected · Diagonal split & cutout",
    attachments: [
      { name: "uk-trip-photos (14)", kind: "image" },
      { name: "upbeat-track.mp3", kind: "doc" },
    ],
    userPrompt: "Turn these 14 UK travel photos into a punchy 18s beat-locked montage with diagonal split screens and a cutout end card.",
    v1ReceiptSummary: "Millisecond beat sync, rapid burst & subject cutout · v1 saved",
    v1ReceiptElapsed: "24s",
    v1Tools: [
      { label: "Timed quick cuts to the beat with millisecond precision", meta: "Millisecond sync" },
      { label: "Combined diagonal split screens, location tags & film grade", meta: "Compositing" },
      { label: "Extracted clean subject cutout locally for closing hero hold", meta: "Object matte" },
    ],
    v1Reply: "Your 18-second travel montage is ready — opens with frame-zero zoom momentum, locks rapid bursts and diagonal splits to the beat, and closes on a cutout hero card.",
    v1TabTitle: "First cut · v1",
    v2TabTitle: "Revised · v2",
    revisionPrompt: "Hold the Big Ben diagonal split 0.5s longer and add warm film halation on highlights.",
    revisionChip: "“Hold Big Ben split +0.5s & warm halation”",
    revisionWorking: "Refining Scene 2 split hold and film halation optics…",
    v2ReceiptSummary: "Extended split & added film glow · v2 saved",
    v2ReceiptElapsed: "2.2s",
    v2Tools: [
      { label: "Extended Big Ben diagonal split hold by +0.5s", meta: "Pacing" },
      { label: "Added subtle warm highlight halation & 35mm grain", meta: "Film optics" },
    ],
    v2Reply: "Opened v2 — Big Ben split holds half a second longer with warm film halation while the beat bursts and cutout finale stay intact.",
    v2Badge: "v2 · Optics & hold",
    scenes: [
      { id: "s1", label: "01 Frame-Zero Hook", note: "Hero zoom opens directly on the downbeat with zero dead air", startSec: 0, durationText: "4.5s" },
      { id: "s2", label: "02 Beat Bursts & Split", note: "Quick cuts sync to the beat with millisecond precision before the diagonal split screen", startSec: 4.5, durationText: "8.5s" },
      { id: "s3", label: "03 Cutout End Card", note: "Smart object cutout locks cleanly onto a crisp dark hero hold", startSec: 13.0, durationText: "5.0s" },
    ],
    v2Scenes: [
      { id: "s1", label: "01 Frame-Zero Hook", note: "Hero zoom opens directly on the downbeat with zero dead air", startSec: 0, durationText: "4.5s" },
      {
        id: "s2",
        label: "02 Beat Bursts & Split",
        note: "Big Ben diagonal split held +0.5s with warm film halation",
        startSec: 4.5,
        durationText: "9.0s",
        revised: true,
        revisedNote: "+0.5s · Halation",
      },
      { id: "s3", label: "03 Cutout End Card", note: "Smart object cutout locks cleanly onto a crisp dark hero hold", startSec: 13.5, durationText: "5.0s" },
    ],
  },
]

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00"
  const mins = Math.floor(seconds / 60)
  const secs = Math.floor(seconds % 60)
  return `${mins}:${secs.toString().padStart(2, "0")}`
}

function AttachmentBadge({ item }: { item: Attachment }) {
  const Icon =
    item.kind === "video" ? Film : item.kind === "image" ? ImageIcon : FileText
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-subtle bg-card px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
      <Icon className="size-3.5 shrink-0 opacity-75" />
      <span className="truncate">{item.name}</span>
    </span>
  )
}

function ActivityReceipt({
  summary,
  elapsed,
  tools,
  expanded,
  onToggle,
  highlight = false,
}: {
  summary: string
  elapsed: string
  tools: ToolStep[]
  expanded: boolean
  onToggle: () => void
  highlight?: boolean
}) {
  return (
    <div
      className={cn(
        "rounded-xl border transition-colors",
        highlight
          ? "border-emerald-500/30 bg-emerald-500/[0.05] dark:border-emerald-400/25 dark:bg-emerald-400/[0.06]"
          : "border-subtle bg-muted/45",
      )}
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-muted-foreground transition-colors hover:text-foreground"
      >
        <CheckCircle2
          className={cn(
            "size-3.5 shrink-0",
            highlight ? "text-emerald-600 dark:text-emerald-400" : "text-meta-foreground",
          )}
        />
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">
          {summary}
        </span>
        <span className="shrink-0 font-mono text-[10px] text-meta-foreground">
          {elapsed}
        </span>
        <ChevronDown
          className={cn(
            "size-3.5 shrink-0 text-meta-foreground transition-transform duration-200",
            expanded && "rotate-180",
          )}
        />
      </button>
      {expanded && (
        <ul className="space-y-1.5 border-t border-subtle px-3 py-2.5">
          {tools.map((tool) => (
            <li
              key={tool.label}
              className="flex items-center justify-between gap-2 text-[11px] leading-4"
            >
              <span className="min-w-0 truncate text-muted-foreground">
                {tool.label}
              </span>
              <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-meta-foreground">
                {tool.meta}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function StudioShowcaseV2() {
  const { locale } = useLandingV2Copy()
  const isZh = locale === "zh"
  const reduce = useReducedMotion()
  const create = useLandingCreate()

  const scenarios = isZh ? SCENARIOS_ZH : SCENARIOS_EN
  const [active, setActive] = useState(0)
  const [activeTab, setActiveTab] = useState<RightTabKey>("v1")
  const [revising, setRevising] = useState(false)
  const [hasRevised, setHasRevised] = useState(false)
  const [v1Expanded, setV1Expanded] = useState(false)
  const [v2Expanded, setV2Expanded] = useState(true)
  const [muted, setMuted] = useState(true)
  const [playing, setPlaying] = useState(true)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [hovered, setHovered] = useState(false)
  const [inView, setInView] = useState(true)

  const sectionRef = useRef<HTMLElement>(null)
  const desktopVideoRef = useRef<HTMLVideoElement>(null)
  const mobileVideoRef = useRef<HTMLVideoElement>(null)
  const revisionTimerRef = useRef<number | null>(null)
  const chatScrollRef = useRef<HTMLDivElement>(null)

  const scenario = scenarios[active] ?? scenarios[0]
  const galleryItem =
    LANDING_GALLERY.find((entry) => entry.id === scenario.id) ?? LANDING_GALLERY[0]
  const isV2Active = activeTab === "v2" || (activeTab !== "v1" && hasRevised)
  const activeScenes = isV2Active ? scenario.v2Scenes : scenario.scenes

  const ui = isZh
    ? {
        sectionLabel: "Rookie Agent 工作区演示",
        breadcrumbRoot: "我的项目",
        storyboardTab: "分镜方案",
        tryRevision: "点一下试试局部精修",
        placeholder: "告诉 Rookie 想改哪一秒…",
        attach: "添加素材",
        send: "开始创作",
        remix: "使用提示词",
        play: "播放",
        pause: "暂停",
        soundOn: "开启声音",
        soundOff: "静音",
        readyStatus: "已交付预览",
        versionSaved: "版本已保存",
        storyboardHint: "点击任意一幕跳回视频对应时间点",
        v1Short: "v1 初剪",
        v2Short: "v2 精修",
      }
    : {
        sectionLabel: "Rookie Agent workspace preview",
        breadcrumbRoot: "My projects",
        storyboardTab: "Storyboard",
        tryRevision: "Try a targeted revision",
        placeholder: "Tell Rookie which second to adjust…",
        attach: "Add material",
        send: "Open Rookie Studio",
        remix: "Use prompt",
        play: "Play",
        pause: "Pause",
        soundOn: "Unmute",
        soundOff: "Mute",
        readyStatus: "Ready for review",
        versionSaved: "Version saved",
        storyboardHint: "Click any scene to jump to that moment in video",
        v1Short: "v1 First cut",
        v2Short: "v2 Revised",
      }

  const rightTabs: { key: RightTabKey; label: string; icon: "film" | "storyboard" }[] = [
    ...(hasRevised
      ? [{ key: "v2" as const, label: scenario.v2TabTitle, icon: "film" as const }]
      : []),
    { key: "v1", label: scenario.v1TabTitle, icon: "film" },
    { key: "storyboard", label: ui.storyboardTab, icon: "storyboard" },
  ]

  useEffect(() => {
    return () => {
      if (revisionTimerRef.current) window.clearTimeout(revisionTimerRef.current)
    }
  }, [])

  useEffect(() => {
    const el = sectionRef.current
    if (!el || typeof IntersectionObserver === "undefined") return
    const obs = new IntersectionObserver(
      ([entry]) => setInView(entry.isIntersecting),
      { threshold: 0.15 },
    )
    obs.observe(el)
    return () => obs.disconnect()
  }, [])

  // Auto-advance to the next scenario tab every 3s with smooth transition;
  // pauses politely on hover, active revision, unmuted playback, storyboard tab, or offscreen.
  useEffect(() => {
    if (
      reduce ||
      !inView ||
      hovered ||
      revising ||
      hasRevised ||
      activeTab !== "v1" ||
      !muted ||
      !playing
    ) {
      return
    }
    const timer = window.setTimeout(() => {
      if (typeof document !== "undefined" && document.hidden) return
      switchScenario((active + 1) % scenarios.length)
    }, 3000)
    return () => window.clearTimeout(timer)
  }, [active, scenarios.length, reduce, inView, hovered, revising, hasRevised, activeTab, muted, playing])

  useEffect(() => {
    const videos = [desktopVideoRef.current, mobileVideoRef.current].filter(
      (v): v is HTMLVideoElement => Boolean(v),
    )
    for (const video of videos) {
      video.muted = muted
      if (playing && !reduce) void video.play().catch(() => undefined)
      else video.pause()
    }
  }, [playing, muted, active, activeTab, reduce])

  useEffect(() => {
    const el = chatScrollRef.current
    if (!el || (!revising && !hasRevised)) return
    if (typeof el.scrollTo === "function") {
      el.scrollTo({ top: el.scrollHeight, behavior: reduce ? "instant" : "smooth" })
    } else {
      el.scrollTop = el.scrollHeight
    }
  }, [revising, hasRevised, reduce])

  function switchScenario(next: number) {
    if (revisionTimerRef.current) window.clearTimeout(revisionTimerRef.current)
    setActive(next)
    setActiveTab("v1")
    setRevising(false)
    setHasRevised(false)
    setV1Expanded(false)
    setV2Expanded(true)
    setCurrentTime(0)
    setDuration(0)
    setPlaying(true)
  }

  function seekVideos(seconds: number) {
    const videos = [desktopVideoRef.current, mobileVideoRef.current].filter(
      (v): v is HTMLVideoElement => Boolean(v),
    )
    for (const video of videos) {
      const target =
        video.duration && Number.isFinite(video.duration)
          ? Math.min(seconds, Math.max(0, video.duration - 0.1))
          : seconds
      video.currentTime = target
      if (playing) void video.play().catch(() => undefined)
    }
    setCurrentTime(seconds)
  }

  function triggerRevision() {
    if (revising) return
    if (hasRevised) {
      setActiveTab("v2")
      seekVideos(scenario.v2SeekSec)
      return
    }
    setRevising(true)
    revisionTimerRef.current = window.setTimeout(() => {
      setRevising(false)
      setHasRevised(true)
      setActiveTab("v2")
      seekVideos(scenario.v2SeekSec)
    }, reduce ? 0 : 580)
  }

  function jumpToScene(startSec: number) {
    setActiveTab(hasRevised ? "v2" : "v1")
    window.setTimeout(() => seekVideos(startSec), 30)
  }

  const progressPct =
    duration > 0 && Number.isFinite(duration)
      ? Math.min(100, Math.max(4, (currentTime / duration) * 100))
      : 34

  const sidebarCrew =
    locale === "zh"
      ? [
          { name: "导演 · 先对分幕", status: "编排方案已拍板再开工", dot: "bg-foreground/65" },
          { name: "合成 · 抠像与动态视觉", status: "幕后自动合成 · 框选按幕热改", dot: "bg-foreground/45" },
          { name: "混音 · 质检把关", status: "毫秒级节拍同步 · -16 LUFS 达标", dot: "bg-emerald-500" },
        ]
      : [
          { name: "Director · Blueprint", status: "Storyboard approved upfront", dot: "bg-foreground/65" },
          { name: "Compositor · High frame rate", status: "Matting, 3D & scene cache", dot: "bg-foreground/45" },
          { name: "Mix · Frame QA", status: "Millisecond sync · -16 LUFS ready", dot: "bg-emerald-500" },
        ]

  return (
    <section
      ref={sectionRef}
      id="showcase"
      aria-label={ui.sectionLabel}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      className="relative scroll-mt-20 overflow-hidden py-14 sm:py-20 lg:py-[84px]"
    >
      {/* Full-width living grainy fluid shader backdrop */}
      <HeroOpticsCanvas variant={active} />

      <div className="lv2-container relative z-10">
        <div className="lv2-inner">
          {/* ============================================================
              DESKTOP DEVIN-STYLE STACKED WORKSPACE (lg+)
              Back window: Studio Sidebar + Live Rookie Chat
              Foreground card: Overlapping Cut Delivery & Live Video Preview
             ============================================================ */}
          <div className="relative hidden min-h-[600px] pb-4 lg:block">
            {/* BACK LAYER: Primary Studio Window (~77% width, left-anchored) */}
            <div className="flex h-[584px] w-[77%] flex-col overflow-hidden rounded-[16px] bg-[var(--lv2-card-bg)] shadow-[var(--lv2-window-shadow)]">
              {/* macOS Window Chrome + Breadcrumb */}
              <div className="flex h-11 shrink-0 items-center justify-between border-b border-[var(--lv2-card-border)] px-4">
                <div className="flex min-w-0 items-center gap-3">
                  <div aria-hidden="true" className="flex items-center gap-1.5">
                    <span className="size-2.5 rounded-full bg-[#ff5f57]/85" />
                    <span className="size-2.5 rounded-full bg-[#febc2e]/85" />
                    <span className="size-2.5 rounded-full bg-[#28c840]/85" />
                  </div>
                  <span className="h-3.5 w-px bg-[var(--lv2-card-border)]" />
                  <div className="flex min-w-0 items-center gap-2 text-[12px]">
                    <PanelLeft className="size-3.5 shrink-0 text-[var(--lv2-subtle)]" />
                    <LogoMark className="size-4 shrink-0" />
                    <span className="shrink-0 text-[var(--lv2-muted)]">{ui.breadcrumbRoot}</span>
                    <span className="text-[var(--lv2-subtle)]">/</span>
                    <span className="truncate font-medium text-foreground">
                      {scenario.projectName}
                    </span>
                  </div>
                </div>
                <span className="hidden font-mono text-[11px] text-[var(--lv2-subtle)] xl:inline">
                  {scenario.aspectLabel}
                </span>
              </div>

              {/* Studio Body: Left Crew/Sessions Rail + Center Chat Stream */}
              <div className="grid min-h-0 flex-1 grid-cols-[204px_minmax(0,1fr)]">
                {/* Left Sidebar: Active Crew + Switchable Project Sessions */}
                <aside className="flex min-h-0 flex-col border-r border-[var(--lv2-card-border)] bg-[var(--lv2-wash)]/55 p-3">
                  <p className="px-2 text-[11px] font-medium text-[var(--lv2-subtle)]">
                    {locale === "zh" ? "幕后工种" : "Active Crew"}
                  </p>
                  <div className="mt-1.5 space-y-1">
                    {sidebarCrew.map((member) => (
                      <div
                        key={member.name}
                        className="rounded-lg px-2 py-1.5 transition-colors hover:bg-accent/60"
                      >
                        <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-foreground">
                          <span className={cn("size-1.5 shrink-0 rounded-full", member.dot)} />
                          <span className="truncate">{member.name}</span>
                        </div>
                        <p className="mt-0.5 truncate pl-3 text-[10.5px] text-[var(--lv2-muted)]">
                          {member.status}
                        </p>
                      </div>
                    ))}
                  </div>

                  <p className="mt-4 px-2 text-[11px] font-medium text-[var(--lv2-subtle)]">
                    {locale === "zh" ? "剪辑工程" : "Sessions"}
                  </p>
                  <div className="mt-1.5 space-y-0.5">
                    {scenarios.map((entry, idx) => {
                      const isCurrent = active === idx
                      return (
                        <button
                          key={entry.id}
                          type="button"
                          onClick={() => switchScenario(idx)}
                          className={cn(
                            "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] transition-colors",
                            isCurrent
                              ? "bg-[var(--lv2-card-bg)] font-medium text-foreground shadow-xs"
                              : "text-[var(--lv2-muted)] hover:bg-accent/60 hover:text-foreground",
                          )}
                        >
                          <Film className="size-3.5 shrink-0 opacity-70" />
                          <span className="truncate">{entry.projectName}</span>
                        </button>
                      )
                    })}
                  </div>
                </aside>

                {/* Center Conversation Column (leaves breathing room on right for overlapping card) */}
                <div className="flex min-h-0 flex-col bg-[var(--lv2-card-bg)]">
                  <div
                    ref={chatScrollRef}
                    className="thin-scroll flex-1 overflow-y-auto py-5 pr-[210px] pl-6 xl:pr-[240px]"
                  >
                    <motion.div
                      key={scenario.id}
                      initial={reduce ? undefined : { opacity: 0.35, y: 4 }}
                      animate={reduce ? undefined : { opacity: 1, y: 0 }}
                      transition={{ duration: 0.38, ease: EDITORIAL_EASE }}
                      className="space-y-4"
                    >
                    {/* User Turn 1 */}
                    <div className="ml-auto flex max-w-[92%] flex-col items-end gap-1.5">
                      <div className="flex flex-wrap justify-end gap-1.5">
                        {scenario.attachments.map((att) => (
                          <AttachmentBadge key={att.name} item={att} />
                        ))}
                      </div>
                      <p className="rounded-2xl rounded-tr-sm bg-muted px-3.5 py-2.5 text-[13px] leading-[1.55] text-foreground">
                        {scenario.userPrompt}
                      </p>
                    </div>

                    {/* Activity Receipt + Reply + Clickable Delivery Card */}
                    <div className="space-y-2.5">
                      <ActivityReceipt
                        summary={scenario.v1ReceiptSummary}
                        elapsed={scenario.v1ReceiptElapsed}
                        tools={scenario.v1Tools}
                        expanded={v1Expanded}
                        onToggle={() => setV1Expanded((v) => !v)}
                      />
                      <div className="flex items-start gap-2.5">
                        <LogoMark className="mt-0.5 size-5 shrink-0" />
                        <div className="min-w-0 flex-1 space-y-2">
                          <p className="text-[13px] leading-[1.6] text-foreground">
                            {scenario.v1Reply}
                          </p>
                          <button
                            type="button"
                            onClick={() => {
                              setActiveTab("v1")
                              seekVideos(0)
                            }}
                            className={cn(
                              "inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition-colors",
                              activeTab === "v1"
                                ? "border-strong bg-muted/70 font-medium text-foreground"
                                : "border-subtle bg-background text-muted-foreground hover:border-strong hover:text-foreground",
                            )}
                          >
                            <Film className="size-3.5 opacity-75" />
                            <span>{scenario.v1TabTitle}</span>
                            <span className="font-mono text-[10px] text-meta-foreground">
                              {scenario.durationLabel}
                            </span>
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* 1-Click Interactive Revision */}
                    {!hasRevised && !revising && (
                      <div className="rounded-xl border border-dashed border-strong bg-muted/30 p-3">
                        <p className="mb-2 flex items-center gap-1.5 text-[11px] font-medium text-meta-foreground">
                          <Sparkles className="size-3" />
                          <span>{ui.tryRevision}</span>
                        </p>
                        <button
                          type="button"
                          onClick={triggerRevision}
                          className="group flex w-full items-center justify-between gap-2 rounded-lg border border-subtle bg-card px-3 py-2 text-left text-[13px] font-medium text-foreground transition-all hover:border-strong hover:shadow-xs"
                        >
                          <span className="truncate">{scenario.revisionChip}</span>
                          <span className="grid size-6 shrink-0 place-items-center rounded-full bg-foreground text-background transition-transform group-hover:scale-105">
                            <ArrowUp className="size-3.5" />
                          </span>
                        </button>
                      </div>
                    )}

                    {(revising || hasRevised) && (
                      <div className="space-y-3 pt-1">
                        <div className="ml-auto max-w-[90%]">
                          <p className="rounded-2xl rounded-tr-sm bg-muted px-3.5 py-2.5 text-[13px] leading-[1.55] text-foreground">
                            {scenario.revisionPrompt}
                          </p>
                        </div>
                        {revising ? (
                          <div className="flex items-center gap-2 rounded-xl border border-subtle bg-muted/45 px-3 py-2.5 text-xs text-muted-foreground">
                            <LogoMark className="size-4 shrink-0" />
                            <span className="shimmer font-medium">
                              {scenario.revisionWorking}
                            </span>
                          </div>
                        ) : (
                          <div className="space-y-2.5">
                            <ActivityReceipt
                              summary={scenario.v2ReceiptSummary}
                              elapsed={scenario.v2ReceiptElapsed}
                              tools={scenario.v2Tools}
                              expanded={v2Expanded}
                              onToggle={() => setV2Expanded((v) => !v)}
                              highlight
                            />
                            <div className="flex items-start gap-2.5">
                              <LogoMark className="mt-0.5 size-5 shrink-0" />
                              <div className="min-w-0 flex-1 space-y-2">
                                <p className="text-[13px] leading-[1.6] text-foreground">
                                  {scenario.v2Reply}
                                </p>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setActiveTab("v2")
                                    seekVideos(scenario.v2SeekSec)
                                  }}
                                  className={cn(
                                    "inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition-colors",
                                    activeTab === "v2"
                                      ? "border-emerald-500/45 bg-emerald-500/[0.07] font-medium text-foreground"
                                      : "border-subtle bg-background text-muted-foreground hover:border-strong hover:text-foreground",
                                  )}
                                >
                                  <Film className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                                  <span>{scenario.v2TabTitle}</span>
                                  <span className="font-mono text-[10px] text-emerald-700 dark:text-emerald-300">
                                    {scenario.v2Badge}
                                  </span>
                                </button>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                    </motion.div>
                  </div>

                  {/* Minimal Studio Composer Bar */}
                  <div className="border-t border-[var(--lv2-card-border)] py-3 pr-[210px] pl-6 xl:pr-[240px]">
                    <div className="rounded-xl border border-[var(--lv2-card-border)] bg-[var(--lv2-wash)]/55 p-2.5">
                      <button
                        type="button"
                        onClick={() => create(galleryItem)}
                        className="block w-full px-1 text-left text-[13px] leading-5 text-[var(--lv2-muted)] transition-colors hover:text-foreground"
                      >
                        {ui.placeholder}
                      </button>
                      <div className="mt-2.5 flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => create(galleryItem)}
                          aria-label={ui.attach}
                          className="grid size-7 place-items-center rounded-full border border-[var(--lv2-card-border)] bg-[var(--lv2-card-bg)] text-[var(--lv2-muted)] transition-colors hover:text-foreground"
                        >
                          <Plus className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => create(galleryItem)}
                          aria-label={ui.send}
                          className="grid size-7 place-items-center rounded-full bg-foreground text-background transition-opacity hover:opacity-85"
                        >
                          <ArrowUp className="size-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* FOREGROUND OVERLAPPING LAYER: Cut Delivery & Live Review Card (mirrors Devin PR Open card) */}
            <div className="absolute top-[52px] right-0 z-20 flex w-[41%] max-w-[492px] flex-col overflow-hidden rounded-[16px] bg-[var(--lv2-card-bg)] shadow-[var(--lv2-float-shadow)]">
              {/* Top Status + Artifact Tabs */}
              <div className="flex items-center justify-between gap-2 border-b border-[var(--lv2-card-border)] px-4 py-2.5">
                <div className="inline-flex min-w-0 items-center gap-1.5 text-[11.5px] font-medium whitespace-nowrap text-emerald-700 dark:text-emerald-400">
                  <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" />
                  <span className="truncate">{isV2Active ? scenario.v2Badge : ui.readyStatus}</span>
                </div>

                <div
                  role="tablist"
                  aria-label="Workbench artifacts"
                  className="no-scrollbar flex items-center gap-1 overflow-x-auto"
                >
                  {rightTabs.map((tab) => {
                    const selected = activeTab === tab.key
                    return (
                      <div
                        key={tab.key}
                        className={cn(
                          "flex h-6 shrink-0 items-center gap-1 rounded-md border px-2 text-[11px] transition-colors",
                          selected
                            ? "border-[var(--lv2-card-border)] bg-[var(--lv2-wash)] font-medium text-foreground"
                            : "border-transparent text-[var(--lv2-muted)] hover:text-foreground",
                        )}
                      >
                        <button
                          type="button"
                          role="tab"
                          aria-selected={selected}
                          onClick={() => {
                            setActiveTab(tab.key)
                            if (tab.key === "v1") seekVideos(0)
                            if (tab.key === "v2") seekVideos(scenario.v2SeekSec)
                          }}
                          className="flex items-center gap-1"
                        >
                          {tab.icon === "film" ? (
                            <Film className="size-3 shrink-0 opacity-75" />
                          ) : (
                            <FileText className="size-3 shrink-0 opacity-75" />
                          )}
                          <span>{tab.label}</span>
                        </button>
                        {tab.key === "v2" && (
                          <button
                            type="button"
                            aria-label="Close tab"
                            onClick={(e) => {
                              e.stopPropagation()
                              setHasRevised(false)
                              setActiveTab("v1")
                              seekVideos(0)
                            }}
                            className="rounded-sm p-0.5 text-[var(--lv2-muted)] hover:text-foreground"
                          >
                            <X className="size-2.5" />
                          </button>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>

              {/* Delivery Title & Summary */}
              <motion.div
                key={scenario.id}
                initial={reduce ? undefined : { opacity: 0.35 }}
                animate={reduce ? undefined : { opacity: 1 }}
                transition={{ duration: 0.38, ease: EDITORIAL_EASE }}
                className="px-4 pt-3.5 pb-3"
              >
                <div className="flex items-baseline justify-between gap-3">
                  <h3 className="truncate text-[16px] leading-[1.3] font-medium tracking-[-0.01em] text-foreground">
                    {scenario.projectName}
                  </h3>
                  <span className="shrink-0 font-mono text-[11px] text-[var(--lv2-subtle)]">
                    {scenario.durationLabel} · -16 LUFS
                  </span>
                </div>
                <p className="mt-1.5 line-clamp-2 text-[12.5px] leading-[1.5] text-[var(--lv2-muted)]">
                  {isV2Active ? scenario.v2Reply : scenario.v1Reply}
                </p>
              </motion.div>

              {/* Embedded Live Video Stage or Storyboard View */}
              {(activeTab === "v1" || activeTab === "v2") && (
                <div className="px-4 pb-3.5">
                  <div className="overflow-hidden rounded-[12px] border border-[var(--lv2-card-border)] bg-[var(--lv2-wash)]">
                    <div className="flex items-center justify-between border-b border-[var(--lv2-card-border)] px-3 py-1.5 text-[11px] text-[var(--lv2-muted)]">
                      <span className="inline-flex items-center gap-1.5 truncate">
                        <PanelRight className="size-3 shrink-0 opacity-70" />
                        <span className="truncate">
                          {locale === "zh" ? "实时审片预览" : "Live Studio preview"} ·{" "}
                          {scenario.aspectLabel}
                        </span>
                      </span>
                      <span className="shrink-0 font-mono text-[10.5px]">
                        {formatTime(currentTime)} /{" "}
                        {duration > 0 ? formatTime(duration) : scenario.durationLabel}
                      </span>
                    </div>

                    <div className="flex items-center justify-center bg-black/95 p-2.5">
                      <div
                        className={cn(
                          "relative overflow-hidden rounded-[8px] bg-black",
                          scenario.aspect === "9:16"
                            ? "mx-auto aspect-[9/16] h-[272px]"
                            : "aspect-video w-full",
                        )}
                      >
                        <video
                          ref={desktopVideoRef}
                          key={scenario.id}
                          src={scenario.videoUrl}
                          poster={scenario.posterUrl}
                          autoPlay={!reduce}
                          muted={muted}
                          loop
                          playsInline
                          preload="metadata"
                          onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
                          onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
                          onClick={() => setPlaying((p) => !p)}
                          className="h-full w-full cursor-pointer object-cover"
                        />

                        {isV2Active && (
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute top-[18%] right-[14%] bottom-[22%] left-[14%] rounded-md border border-white/85 bg-white/[0.07] shadow-[0_0_0_1px_rgba(0,0,0,0.35)]"
                          >
                            <span className="absolute -top-5 left-0 inline-flex items-center gap-1 rounded bg-white px-1.5 py-0.5 font-mono text-[9.5px] font-medium whitespace-nowrap text-[#111113] shadow-sm">
                              {scenario.selectionBoxLabel}
                            </span>
                            <span className="absolute -top-1 -left-1 size-2 rounded-[1px] bg-white ring-1 ring-black/40" />
                            <span className="absolute -top-1 -right-1 size-2 rounded-[1px] bg-white ring-1 ring-black/40" />
                            <span className="absolute -bottom-1 -left-1 size-2 rounded-[1px] bg-white ring-1 ring-black/40" />
                            <span className="absolute -right-1 -bottom-1 size-2 rounded-[1px] bg-white ring-1 ring-black/40" />
                          </div>
                        )}

                        <div className="absolute right-2.5 bottom-2.5 flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setPlaying((p) => !p)}
                            aria-label={playing ? ui.pause : ui.play}
                            className="grid size-7 place-items-center rounded-full bg-black/65 text-white backdrop-blur-md transition-colors hover:bg-black/85"
                          >
                            {playing ? (
                              <Pause className="size-3" />
                            ) : (
                              <Play className="ml-0.5 size-3 fill-current" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => setMuted((m) => !m)}
                            aria-label={muted ? ui.soundOn : ui.soundOff}
                            className="grid size-7 place-items-center rounded-full bg-black/65 text-white backdrop-blur-md transition-colors hover:bg-black/85"
                          >
                            {muted ? (
                              <VolumeX className="size-3" />
                            ) : (
                              <Volume2 className="size-3" />
                            )}
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Timeline Scrubber Bar */}
                    <div className="px-3 py-2">
                      <div className="h-1 w-full overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
                        <div
                          className="h-full rounded-full bg-[var(--lv2-accent)] transition-[width] duration-150"
                          style={{ width: `${progressPct}%` }}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {activeTab === "storyboard" && (
                <div className="thin-scroll max-h-[324px] space-y-2 overflow-y-auto px-4 pb-3.5">
                  <p className="text-[11.5px] text-[var(--lv2-muted)]">{ui.storyboardHint}</p>
                  {activeScenes.map((scene) => (
                    <button
                      key={scene.id}
                      type="button"
                      onClick={() => jumpToScene(scene.startSec)}
                      className={cn(
                        "group flex w-full items-start justify-between gap-3 rounded-xl border p-3 text-left transition-colors",
                        scene.revised
                          ? "border-emerald-500/40 bg-emerald-500/[0.06]"
                          : "border-[var(--lv2-card-border)] bg-[var(--lv2-wash)]/55 hover:border-strong",
                      )}
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[12.5px] font-medium text-foreground">
                            {scene.label}
                          </span>
                          {scene.revised && scene.revisedNote && (
                            <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                              {scene.revisedNote}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-[11.5px] leading-relaxed text-[var(--lv2-muted)]">
                          {scene.note}
                        </p>
                      </div>
                      <span className="shrink-0 rounded-md border border-[var(--lv2-card-border)] bg-[var(--lv2-card-bg)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--lv2-muted)]">
                        {scene.durationText}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {/* Card Footer CTA */}
              <div className="flex items-center justify-between border-t border-[var(--lv2-card-border)] bg-[var(--lv2-wash)]/45 px-4 py-2.5 text-[12px]">
                <span className="font-mono text-[11px] text-[var(--lv2-muted)]">
                  QA 6/6 · 1080p MP4
                </span>
                <button
                  type="button"
                  onClick={() => create({ referenceDemoSlug: scenario.demoSlug })}
                  className="inline-flex items-center gap-1 font-medium text-foreground transition-opacity hover:opacity-75"
                >
                  <span>{ui.remix}</span>
                  <ArrowRight className="size-3.5" />
                </button>
              </div>
            </div>
          </div>

        {/* ============================================================
            MOBILE REAL CHAT-FIRST ROOKIE WORKSPACE (< lg)
           ============================================================ */}
        <div className="relative z-10 mx-auto max-w-[460px] overflow-hidden rounded-[20px] border border-subtle bg-card shadow-[var(--lv2-window-shadow)] lg:hidden">
          <div className="flex items-center justify-between gap-2 border-b border-subtle bg-background/85 px-3.5 py-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <LogoMark className="size-5 shrink-0" />
              <span className="truncate text-[13px] font-semibold text-foreground">
                {scenario.projectName}
              </span>
            </div>
            <div className="inline-flex shrink-0 items-center rounded-full border border-subtle bg-card p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => {
                  setActiveTab("v1")
                  seekVideos(0)
                }}
                className={cn(
                  "rounded-full px-2 py-0.5 font-medium transition-colors",
                  !isV2Active
                    ? "bg-foreground text-background"
                    : "text-muted-foreground",
                )}
              >
                v1
              </button>
              <button
                type="button"
                onClick={triggerRevision}
                className={cn(
                  "rounded-full px-2 py-0.5 font-medium transition-colors",
                  isV2Active
                    ? "bg-foreground text-background"
                    : "text-muted-foreground",
                )}
              >
                v2
              </button>
            </div>
          </div>

          {isV2Active && (
            <div className="flex items-center justify-between gap-2 border-b border-emerald-500/20 bg-emerald-500/[0.08] px-3.5 py-2 text-[11px] font-medium text-emerald-800 dark:text-emerald-300">
              <span className="inline-flex items-center gap-1.5">
                <span className="size-1.5 rounded-full bg-emerald-500" />
                {scenario.v2Badge}
              </span>
              <span className="font-mono text-[10px] opacity-80">{ui.versionSaved}</span>
            </div>
          )}

          <div className="space-y-3.5 p-3.5">
            <div className="ml-auto flex max-w-[90%] flex-col items-end gap-1.5">
              <div className="flex flex-wrap justify-end gap-1">
                {scenario.attachments.map((att) => (
                  <AttachmentBadge key={att.name} item={att} />
                ))}
              </div>
              <p className="rounded-2xl rounded-tr-sm bg-muted px-3.5 py-2.5 text-[13px] leading-[1.55] text-foreground">
                {scenario.userPrompt}
              </p>
            </div>

            <ActivityReceipt
              summary={scenario.v1ReceiptSummary}
              elapsed={scenario.v1ReceiptElapsed}
              tools={scenario.v1Tools}
              expanded={v1Expanded}
              onToggle={() => setV1Expanded((v) => !v)}
            />

            <div className="space-y-2.5">
              <div className="flex items-start gap-2">
                <LogoMark className="mt-0.5 size-5 shrink-0" />
                <p className="text-[13px] leading-[1.55] text-foreground">
                  {scenario.v1Reply}
                </p>
              </div>

              <div className="overflow-hidden rounded-2xl border border-subtle bg-muted">
                <div
                  className={cn(
                    "relative mx-auto overflow-hidden bg-black",
                    scenario.aspect === "9:16"
                      ? "max-w-[230px] aspect-[9/16]"
                      : "w-full aspect-video",
                  )}
                >
                  <video
                    ref={mobileVideoRef}
                    key={`mobile-${scenario.id}`}
                    src={scenario.videoUrl}
                    poster={scenario.posterUrl}
                    autoPlay={!reduce}
                    muted={muted}
                    loop
                    playsInline
                    preload="metadata"
                    onClick={() => setPlaying((p) => !p)}
                    className="h-full w-full object-cover"
                  />
                  <span className="pointer-events-none absolute bottom-2.5 left-2.5 rounded-full bg-black/60 px-2.5 py-1 font-mono text-[10px] text-white/90 backdrop-blur-md">
                    {isV2Active ? ui.v2Short : ui.v1Short} · {scenario.durationLabel}
                  </span>
                  <div className="absolute right-2.5 bottom-2.5 flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setPlaying((p) => !p)}
                      aria-label={playing ? ui.pause : ui.play}
                      className="grid size-8 place-items-center rounded-full bg-black/60 text-white backdrop-blur-md"
                    >
                      {playing ? (
                        <Pause className="size-3.5" />
                      ) : (
                        <Play className="ml-0.5 size-3.5 fill-current" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setMuted((m) => !m)}
                      aria-label={muted ? ui.soundOn : ui.soundOff}
                      className="grid size-8 place-items-center rounded-full bg-black/60 text-white backdrop-blur-md"
                    >
                      {muted ? (
                        <VolumeX className="size-3.5" />
                      ) : (
                        <Volume2 className="size-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {!hasRevised && !revising && (
              <button
                type="button"
                onClick={triggerRevision}
                className="flex w-full items-center justify-between gap-2 rounded-xl border border-dashed border-strong bg-muted/35 px-3 py-2.5 text-left transition-colors active:scale-[0.99]"
              >
                <div className="min-w-0">
                  <p className="flex items-center gap-1 text-[10px] font-medium text-meta-foreground">
                    <Sparkles className="size-3" />
                    {ui.tryRevision}
                  </p>
                  <p className="mt-0.5 truncate text-[13px] font-medium text-foreground">
                    {scenario.revisionChip}
                  </p>
                </div>
                <span className="grid size-7 shrink-0 place-items-center rounded-full bg-foreground text-background">
                  <ArrowUp className="size-3.5" />
                </span>
              </button>
            )}

            {(revising || hasRevised) && (
              <div className="space-y-2.5 border-t border-subtle pt-3">
                <div className="ml-auto max-w-[90%]">
                  <p className="rounded-2xl rounded-tr-sm bg-muted px-3.5 py-2 text-[13px] leading-[1.55] text-foreground">
                    {scenario.revisionPrompt}
                  </p>
                </div>
                {revising ? (
                  <div className="flex items-center gap-2 rounded-xl border border-subtle bg-muted/45 px-3 py-2 text-xs text-muted-foreground">
                    <LogoMark className="size-4 shrink-0" />
                    <span className="shimmer font-medium">{scenario.revisionWorking}</span>
                  </div>
                ) : (
                  <>
                    <ActivityReceipt
                      summary={scenario.v2ReceiptSummary}
                      elapsed={scenario.v2ReceiptElapsed}
                      tools={scenario.v2Tools}
                      expanded={v2Expanded}
                      onToggle={() => setV2Expanded((v) => !v)}
                      highlight
                    />
                    <div className="flex items-start gap-2">
                      <LogoMark className="mt-0.5 size-5 shrink-0" />
                      <p className="text-[13px] leading-[1.55] text-foreground">
                        {scenario.v2Reply}
                      </p>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="border-t border-subtle bg-background/85 p-3">
            <div className="flex items-center gap-2 rounded-full border border-subtle bg-card py-1.5 pr-1.5 pl-2.5">
              <button
                type="button"
                onClick={() => create(galleryItem)}
                aria-label={ui.attach}
                className="grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground"
              >
                <Plus className="size-4" />
              </button>
              <button
                type="button"
                onClick={() => create(galleryItem)}
                className="min-w-0 flex-1 truncate text-left text-[13px] text-meta-foreground"
              >
                {ui.placeholder}
              </button>
              <button
                type="button"
                onClick={() => create(galleryItem)}
                aria-label={ui.send}
                className="grid size-8 shrink-0 place-items-center rounded-full bg-foreground text-background"
              >
                <ArrowUp className="size-4" />
              </button>
            </div>
          </div>
        </div>

            {/* Scenario Switcher Pill Bar */}
            <div className="mt-6 flex justify-center sm:mt-7">
              <div
                role="tablist"
                aria-label={ui.sectionLabel}
                className="no-scrollbar inline-flex max-w-full gap-1 overflow-x-auto rounded-full border border-white/25 bg-[var(--lv2-card-bg)]/85 p-1 shadow-md backdrop-blur-xl dark:border-white/12"
              >
                {scenarios.map((entry, index) => (
                  <button
                    key={entry.id}
                    type="button"
                    role="tab"
                    aria-selected={active === index}
                    onClick={() => switchScenario(index)}
                    className={cn(
                      "relative shrink-0 rounded-full px-3.5 py-1.5 text-[13px] font-normal transition-colors duration-300 sm:px-4",
                      active === index
                        ? "text-background"
                        : "text-[var(--lv2-muted)] hover:text-foreground",
                    )}
                  >
                    {active === index && (
                      <motion.span
                        layoutId="lv2-showcase-tab-pill"
                        transition={
                          reduce
                            ? { duration: 0 }
                            : { duration: 0.42, ease: EDITORIAL_EASE }
                        }
                        className="absolute inset-0 rounded-full bg-foreground"
                      />
                    )}
                    <span className="relative z-10">{entry.tabLabel}</span>
                  </button>
                ))}
              </div>
            </div>
        </div>
      </div>
    </section>
  )
}
