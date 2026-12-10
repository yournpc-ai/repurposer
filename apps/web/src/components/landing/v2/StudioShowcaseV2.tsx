import "@/studio.css"

import { motion } from "motion/react"
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { ComposerFrame } from "@/components/composer/ComposerFrame"
import { ComposerIconButton } from "@/components/composer/ComposerIconButton"
import { ComposerModelPicker } from "@/components/composer/ComposerModelPicker"
import { ComposerSendButton } from "@/components/composer/ComposerSendButton"
import { ContextRing } from "@/components/composer/ContextRing"
import { Card, CardHeader } from "@/components/ui/card-clean"
import { ToolCallGroup } from "@/components/ui/tool-call-group-clean"
import { useComposerModels } from "@/lib/composerModels"
import { DEFAULT_REASONING_EFFORT, type ReasoningEffort } from "@/lib/reasoningEffort"
import { IconButton } from "@/components/ui/icon-button-clean"

import { LogoMark } from "@/components/LogoMark"
import {
  ArrowRight,
  Home,
  Library,
  SlidersHorizontal,
  User,
  FileText,
  Film,
  Image as ImageIcon,
  PanelLeft,
  Pause,
  Play,
  Plus,
  Volume2,
  VolumeX,
  X,
} from "@/components/ui/icons"
import { cn } from "@/lib/utils"
import { LANDING_GALLERY, type LandingGalleryItem } from "../content"
import { useReducedMotion } from "../motion"
import { useLandingCreate } from "../useLandingCreate"
import { usePreviewVideo } from "./usePreviewVideo"
import { useLandingV2Copy } from "./copy"
import { EDITORIAL_EASE } from "./scroll-motion"
import { HeroOpticsCanvas } from "./HeroOpticsCanvas"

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

function Prompt({ text, attachments }: { text: string; attachments?: Attachment[] }) {
  return (
    <div className="ui-th-user">
      <p className="ui-th-user__bubble" dir="auto">{text}</p>
      {attachments && (
        <ul className="ui-th-user__files">
          {attachments.map((file) => {
            const Icon = file.kind === "video" ? Film : file.kind === "image" ? ImageIcon : FileText
            return (
              <Card as="li" key={file.name}>
                <CardHeader titleAs="p" title={file.name} icon={<Icon />} />
              </Card>
            )
          })}
        </ul>
      )}
    </div>
  )
}

function ActivityReceipt({
  summary, elapsed, tools, expanded, onToggle,
}: {
  summary: string
  elapsed: string
  tools: ToolStep[]
  expanded: boolean
  onToggle: (open: boolean) => void
}) {
  const { t } = useTranslation()
  return (
    <ToolCallGroup
      label={t("chat.activityFold.worked", { elapsed })}
      open={expanded}
      onOpenChange={onToggle}
    >
      <div className="space-y-2 pb-2 text-xs text-muted-foreground">
        <p className="font-medium text-foreground">{summary}</p>
        {tools.map((tool) => (
          <div key={tool.label} className="flex justify-between gap-2">
            <span>{tool.label}</span>
            <span className="shrink-0 text-meta-foreground">{tool.meta}</span>
          </div>
        ))}
      </div>
    </ToolCallGroup>
  )
}

function PreviewModelPicker() {
  const selection = useComposerModels()
  // Keep walkthrough choices local. Exploring the demo must not change Studio defaults.
  const [model, selectModel] = useState<string>()
  const [effort, setEffort] = useState<ReasoningEffort>(DEFAULT_REASONING_EFFORT)
  return (
    <ComposerModelPicker
      selection={{ ...selection, model: model ?? selection.model, selectModel }}
      effort={effort}
      onEffortChange={setEffort}
      disabled={false}
      side="top"
    />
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
  const [v2Expanded, setV2Expanded] = useState(false)
  const [muted, setMuted] = useState(true)
  const [manualPlay, setManualPlay] = useState<boolean | null>(null)
  const playing = manualPlay ?? !reduce
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [hovered, setHovered] = useState(false)
  const [inView, setInView] = useState(false)

  const sectionRef = useRef<HTMLElement>(null)
  const switcherRef = useRef<HTMLDivElement>(null)
  const preview = usePreviewVideo(playing && activeTab !== "storyboard")
  const [expanded, setExpanded] = useState(false)
  const [focused, setFocused] = useState(false)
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
        readyStatus: "分镜已确认",
        checkPlan: "核对分镜",
        approve: "确认分镜，查看初剪",
        storyboardHint: "点击任意一幕跳回视频对应时间点",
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
        readyStatus: "Storyboard approved",
        checkPlan: "Review storyboard",
        approve: "Approve and view first cut",
        storyboardHint: "Click any scene to jump to that moment in video",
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

  // Keep the selected pill visible without scrolling the page to the demo.
  useEffect(() => {
    const bar = switcherRef.current
    const tab = bar?.querySelector<HTMLElement>('[aria-selected="true"]')
    if (!bar || !tab) return
    const reveal = () => {
      const bounds = bar.getBoundingClientRect()
      const item = tab.getBoundingClientRect()
      if (item.left < bounds.left || item.right > bounds.right) {
        bar.scrollLeft += item.left - bounds.left + (item.width - bounds.width) / 2
      }
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(bar)
    return () => observer.disconnect()
  }, [active, locale])

  // Auto-advance to the next scenario tab every 3s with smooth transition;
  // pauses politely on hover, active revision, unmuted playback, storyboard tab, or offscreen.
  useEffect(() => {
    if (
      reduce ||
      !inView ||
      hovered ||
      focused ||
      expanded ||
      v1Expanded ||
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
  }, [active, scenarios.length, reduce, inView, hovered, focused, expanded, v1Expanded, revising, hasRevised, activeTab, muted, playing])

  useEffect(() => {
    const el = chatScrollRef.current
    if (!el) return
    if (!revising && !hasRevised) {
      el.scrollTop = 0
      return
    }
    if (typeof el.scrollTo === "function") {
      el.scrollTo({ top: el.scrollHeight, behavior: reduce ? "instant" : "smooth" })
    } else {
      el.scrollTop = el.scrollHeight
    }
  }, [active, revising, hasRevised, reduce])

  function switchScenario(next: number) {
    if (revisionTimerRef.current) window.clearTimeout(revisionTimerRef.current)
    setExpanded(false)
    setActive(next)
    setActiveTab("v1")
    setRevising(false)
    setHasRevised(false)
    setV1Expanded(false)
    setV2Expanded(false)
    setCurrentTime(0)
    setDuration(0)
    setManualPlay(null)
  }

  function seekVideos(seconds: number) {
    const video = preview.element.current
    if (video) {
      video.currentTime = Number.isFinite(video.duration)
        ? Math.min(seconds, Math.max(0, video.duration - 0.1))
        : seconds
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
    seekVideos(startSec)
  }

  const progressPct =
    duration > 0 && Number.isFinite(duration)
      ? Math.min(100, (currentTime / duration) * 100)
      : 0

  const revisionAvailable = !revising && !hasRevised
  const openStudio = () => create(galleryItem)
  const send = revisionAvailable ? triggerRevision : openStudio

  return (
    <section
      ref={sectionRef}
      id="showcase"
      aria-label={ui.sectionLabel}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false)
      }}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      className="relative scroll-mt-20 overflow-hidden py-14 sm:py-20 lg:py-[84px]"
    >
      {/* Full-width living grainy fluid shader backdrop */}
      <HeroOpticsCanvas variant={active} />

      <div className="lv2-container relative z-10">
        <div className="lv2-inner">
          <div className="relative isolate [container-type:inline-size]">
            <div
              className="ui-as-app overflow-hidden lg:w-[77%] rounded-2xl font-sans text-sm shadow-[var(--lv2-window-shadow)]"
              style={{ height: "auto" }}
              data-workspace-header="true"
            >
              <aside className="ui-as-side lg:max-w-[21cqw]" data-expanded={expanded}>
                <button
                  type="button"
                  className="ui-as-side__item"
                  aria-label={ui.breadcrumbRoot}
                  aria-expanded={expanded}
                  onClick={() => setExpanded(!expanded)}
                >
                  <PanelLeft className="size-4" />
                  {expanded && <span>{ui.breadcrumbRoot}</span>}
                </button>
                <div className="flex flex-col gap-1">
                  {[
                    { Icon: Home, label: isZh ? "首页" : "Home" },
                    { Icon: Library, label: isZh ? "素材库" : "Library" },
                    { Icon: SlidersHorizontal, label: isZh ? "预设" : "Presets" },
                  ].map(({ Icon, label }) => (
                    <div key={label} className="ui-as-side__item" title={label}>
                      <Icon className="size-4" />
                      {expanded && <span>{label}</span>}
                    </div>
                  ))}
                </div>
                {expanded && (
                  <div className="space-y-1">
                    <p className="px-2 pb-1 text-xs text-muted-foreground">{ui.breadcrumbRoot}</p>
                    {scenarios.map((entry, index) => (
                      <button
                        key={entry.id}
                        type="button"
                        className="ui-as-side__item"
                        aria-current={active === index ? "page" : undefined}
                        onClick={() => switchScenario(index)}
                      >
                        <Film className="size-4" />
                        <span className="truncate">{entry.projectName}</span>
                      </button>
                    ))}
                  </div>
                )}
                <User aria-hidden="true" className="mt-auto mb-2 ml-2 size-4 text-muted-foreground" />
              </aside>
              <div className="min-w-0 flex-1 lg:flex lg:h-[584px] lg:flex-col">
                <div className="flex h-12 min-w-0 items-center gap-2 px-3 text-[13px]">
                  <LogoMark className="size-5 shrink-0" />
                  <span className="shrink-0 text-muted-foreground">{ui.breadcrumbRoot}</span>
                  <span className="text-meta-foreground">/</span>
                  <span className="truncate font-medium">{scenario.projectName}</span>
                </div>
                <div className="ui-as-main lg:pr-[18cqw]">
                  <div ref={chatScrollRef} className="thin-scroll min-h-0 overflow-y-auto px-4 pt-4 max-lg:h-[clamp(260px,40svh,360px)] lg:flex-1 lg:px-6 lg:pt-6">
                    <div
                      key={scenario.id}
                      className="space-y-3 pb-4 leading-relaxed motion-safe:animate-in motion-safe:fade-in motion-safe:duration-300"
                    >
                      <Prompt text={scenario.userPrompt} attachments={scenario.attachments} />
                      <ActivityReceipt
                        summary={scenario.v1ReceiptSummary}
                        elapsed={scenario.v1ReceiptElapsed}
                        tools={scenario.v1Tools}
                        expanded={v1Expanded}
                        onToggle={setV1Expanded}
                      />
                      <p>{scenario.v1Reply}</p>
                      <button
                        type="button"
                        onClick={() => { setActiveTab("v1"); seekVideos(0) }}
                        className="flex max-w-full items-center gap-2 rounded-panel border border-subtle bg-card p-1.5 pr-3 text-xs hover:bg-accent"
                      >
                        <img src={scenario.posterUrl} alt="" className="h-10 w-16 rounded-control object-cover" />
                        <span className="truncate font-medium">{scenario.v1TabTitle}</span>
                        <span className="tabular-nums text-muted-foreground">{scenario.durationLabel}</span>
                      </button>
                      {!revisionAvailable && <Prompt text={scenario.revisionPrompt} />}
                      {revising && <p role="status" className="text-muted-foreground">{scenario.revisionWorking}</p>}
                      {hasRevised && (
                        <>
                          <ActivityReceipt
                            summary={scenario.v2ReceiptSummary}
                            elapsed={scenario.v2ReceiptElapsed}
                            tools={scenario.v2Tools}
                            expanded={v2Expanded}
                            onToggle={setV2Expanded}
                          />
                          <p>{scenario.v2Reply}</p>
                          <button
                            type="button"
                            className="flex items-center gap-2 rounded-control border border-subtle px-3 py-2 text-xs hover:bg-accent"
                            onClick={() => { setActiveTab("v2"); seekVideos(scenario.v2SeekSec) }}
                          >
                            <Film className="size-4" />{scenario.v2TabTitle}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="shrink-0 px-3 pb-3 lg:px-5 lg:pb-5">
                    <ComposerFrame>
                      <button
                        type="button"
                        onClick={send}
                        disabled={revising}
                        className={cn("block min-h-7 w-full text-left text-sm", !revisionAvailable && "text-meta-foreground")}
                      >
                        {revisionAvailable ? scenario.revisionChip : ui.placeholder}
                      </button>
                      <div className="flex items-center">
                        <ComposerIconButton icon={Plus} label={ui.attach} onClick={openStudio} />
                        <span className="flex-1" />
                        <ContextRing conversationId={null} newConversation />
                        <PreviewModelPicker />
                        <ComposerSendButton
                          label={revisionAvailable ? ui.tryRevision : ui.send}
                          onClick={send}
                          disabled={revising}
                          generating={revising}
                        />
                      </div>
                    </ComposerFrame>
                  </div>
                </div>
              </div>
            </div>

            <div className="relative z-20 flex flex-col overflow-hidden rounded-2xl bg-[var(--lv2-card-bg)] shadow-[var(--lv2-float-shadow)] max-lg:mt-4 lg:absolute lg:top-1/2 lg:right-0 lg:w-[41%] lg:max-w-[492px] lg:-translate-y-1/2">
              {/* Top Status + Artifact Tabs */}
              <div className="flex items-center justify-between gap-2 border-b border-[var(--lv2-card-border)] px-4 py-2.5">
                <div className="hidden min-w-0 items-center gap-1.5 md:inline-flex text-[11.5px] font-medium whitespace-nowrap text-emerald-700 dark:text-emerald-400">
                  <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" />
                  <span className="truncate">{activeTab === "storyboard" ? ui.checkPlan : isV2Active ? scenario.v2Badge : ui.readyStatus}</span>
                </div>

                <div
                  role="tablist"
                  aria-label={isZh ? "工作台" : "Workbench"}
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
                            aria-label={isZh ? "关闭精修版本" : "Close revised cut"}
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
                initial={reduce ? false : { opacity: 0.35 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.38, ease: EDITORIAL_EASE }}
                className="hidden px-4 pt-3.5 pb-3 lg:block"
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

              <div className="mx-3 my-3 overflow-hidden rounded-xl border border-[var(--lv2-card-border)] bg-[var(--lv2-wash)] lg:mx-4 lg:mt-0">
                {activeTab !== "storyboard" && (
                  <div className="flex items-center gap-1.5 px-3 py-1.5 text-[11px] text-[var(--lv2-muted)]">
                    <Film className="size-3 shrink-0" />
                    <span className="truncate">
                      {isZh ? "实时审片预览" : "Live Studio preview"} · {scenario.aspectLabel}
                    </span>
                  </div>
                )}
                <div className="flex min-h-0 flex-1 flex-col">
                  <div className={cn(
                    "min-h-0 flex-1 items-center justify-center bg-black/95 p-2.5",
                    activeTab === "storyboard" ? "hidden" : "flex",
                  )}>
                    <div
                      className={cn(
                        "relative overflow-hidden rounded-panel bg-black",
                        scenario.aspect === "9:16"
                          ? "mx-auto aspect-[9/16] h-[min(345px,95vw)] lg:h-[272px]"
                          : "aspect-video w-full",
                      )}
                    >
                      <video
                        ref={preview.ref}
                        key={scenario.id}
                        src={scenario.videoUrl}
                        poster={scenario.posterUrl}
                        muted={muted}
                        loop
                        playsInline
                        preload="none"
                        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
                        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
                        onClick={() => setManualPlay(!playing)}
                        className="h-full w-full cursor-pointer object-cover"
                      />

                      {isV2Active && (
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute top-[18%] right-[14%] bottom-[22%] left-[14%] rounded-md border border-white/85 bg-white/[0.07] ring-1 ring-black/35"
                        >
                          <span className="absolute -top-5 left-0 inline-flex items-center gap-1 rounded bg-white px-1.5 py-0.5 font-mono text-[9.5px] font-medium whitespace-nowrap text-black shadow-sm">
                            {scenario.selectionBoxLabel}
                          </span>
                          <span className="absolute -top-1 -left-1 size-2 rounded-[1px] bg-white ring-1 ring-black/40" />
                          <span className="absolute -top-1 -right-1 size-2 rounded-[1px] bg-white ring-1 ring-black/40" />
                          <span className="absolute -bottom-1 -left-1 size-2 rounded-[1px] bg-white ring-1 ring-black/40" />
                          <span className="absolute -right-1 -bottom-1 size-2 rounded-[1px] bg-white ring-1 ring-black/40" />
                        </div>
                      )}

                    </div>
                  </div>
                  {activeTab === "storyboard" && (
                    <div className="thin-scroll max-h-[390px] lg:h-[clamp(260px,26cqw,335px)] space-y-2 overflow-y-auto p-4">
                      <p className="text-[11.5px] text-muted-foreground">{ui.storyboardHint}</p>
                      {activeScenes.map((scene) => (
                        <button
                          key={scene.id}
                          type="button"
                          onClick={() => jumpToScene(scene.startSec)}
                          className={cn(
                            "group flex w-full items-start justify-between gap-3 rounded-xl border p-3 text-left transition-colors",
                            scene.revised
                              ? "border-strong bg-muted"
                              : "border-subtle bg-muted/50 hover:border-strong",
                          )}
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-[12.5px] font-medium text-foreground">
                                {scene.label}
                              </span>
                              {scene.revised && scene.revisedNote && (
                                <span className="rounded-full bg-accent px-1.5 py-0.5 text-[10px] font-medium text-foreground">
                                  {scene.revisedNote}
                                </span>
                              )}
                            </div>
                            <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted-foreground">
                              {scene.note}
                            </p>
                          </div>
                          <span className="shrink-0 rounded-md border border-subtle bg-card px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground">
                            {scene.durationText}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                </div>
                {activeTab !== "storyboard" && (
                  <div className="flex items-center gap-2 px-2 py-1 text-xs tabular-nums text-muted-foreground">
                    <IconButton
                      label={playing ? ui.pause : ui.play}
                      icon={playing ? <Pause /> : <Play />}
                      onClick={() => setManualPlay(!playing)}
                    />
                    <span>{formatTime(currentTime)}</span>
                    <div className="h-1 flex-1 overflow-hidden rounded-full bg-foreground/10">
                      <div className="h-full origin-left bg-[var(--lv2-accent)]" style={{ transform: `scaleX(${progressPct / 100})` }} />
                    </div>
                    <span>{duration > 0 ? formatTime(duration) : scenario.durationLabel}</span>
                    <IconButton
                      label={muted ? ui.soundOn : ui.soundOff}
                      icon={muted ? <VolumeX /> : <Volume2 />}
                      onClick={() => setMuted(!muted)}
                    />
                  </div>
                )}
              </div>
              {/* Card Footer CTA */}
              <div className="flex items-center justify-between border-t border-[var(--lv2-card-border)] bg-[var(--lv2-wash)]/45 px-4 py-2.5 text-[12px]">
                <span className="min-w-0 truncate pr-2 font-mono text-[11px] text-[var(--lv2-muted)]">
                  {activeTab === "storyboard" ? scenario.projectName : "1080p MP4"}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    if (activeTab === "storyboard") {
                      setActiveTab("v1")
                      seekVideos(0)
                    } else {
                      create({ referenceDemoSlug: scenario.demoSlug })
                    }
                  }}
                  className="inline-flex shrink-0 items-center gap-1 font-medium text-foreground transition-opacity hover:opacity-75"
                >
                  <span>{activeTab === "storyboard" ? ui.approve : ui.remix}</span>
                  <ArrowRight className="size-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* Scenario Switcher Pill Bar */}
          <div className="mt-6 flex justify-center sm:mt-7">
            <div
              role="tablist"
              ref={switcherRef}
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
