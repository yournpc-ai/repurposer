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
  tabLabel: string
  projectName: string
  aspect: "16:9" | "9:16"
  aspectLabel: string
  videoUrl: string
  posterUrl: string
  v2SeekSec: number
  durationLabel: string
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

const LEGITEVI_PROMO_URL =
  "https://repurposer.tos-ap-southeast-1.volces.com/demo/outputs/product-promo-legitevi-49082075.mp4"
const SOJOURN_JAPAN_URL =
  "https://repurposer.tos-ap-southeast-1.volces.com/demo/outputs/vlog-sojourn-japan-61b2f97d.mp4"
const SOJOURN_JAPAN_POSTER =
  "https://repurposer.tos-ap-southeast-1.volces.com/demo/outputs/vlog-sojourn-japan-poster-603d7b8a.webp"

const SCENARIOS_ZH: Scenario[] = [
  {
    id: "product-promo",
    tabLabel: "产品与演示",
    projectName: "LegitEvi 品牌宣传片",
    aspect: "16:9",
    aspectLabel: "16:9 · 1080p",
    videoUrl: LEGITEVI_PROMO_URL,
    posterUrl: "/gallery/showcase/product-promo.webp",
    v2SeekSec: 12.0,
    durationLabel: "1:35",
    attachments: [
      { name: "legitevi.com/en", kind: "doc" },
      { name: "legitevi.com/about-us", kind: "doc" },
    ],
    userPrompt: "给 https://www.legitevi.com/en 做一部宣传片。",
    v1ReceiptSummary: "已完成品牌分析与 11 幕剪辑 · v1 已保存",
    v1ReceiptElapsed: "1m 23s",
    v1Tools: [
      { label: "采集官网三页正文与品牌色（#DC0000）", meta: "品牌档案" },
      { label: "旁白驱动主时钟编排 11 幕分镜与对比分栏", meta: "分镜" },
      { label: "混入器乐配乐与多轨转场音效", meta: "-16 LUFS" },
    ],
    v1Reply: "第一版做好了：前 20 秒立住“短视频缺少引用来源”的冲突并左右对照，中段切入官网实测画面与逐句标注，结尾定格品牌宣言。",
    v1TabTitle: "初剪 · v1",
    v2TabTitle: "精修 · v2",
    revisionPrompt: "白底官网那幕字幕加深色胶囊托底，再把 About 页三处标注和旁白逐句对齐。",
    revisionChip: "「白底加字幕胶囊，标注逐句对齐」",
    revisionWorking: "正在局部微调字幕对比度与第 3 幕标注切点…",
    v2ReceiptSummary: "抽检通过并精修字幕与标注 · v2 已保存",
    v2ReceiptElapsed: "3.4s",
    v2Tools: [
      { label: "官网白底页字幕叠加深色胶囊托底", meta: "对比度校准" },
      { label: "About 页三处标注对齐英文旁白词轨", meta: "精准卡点" },
    ],
    v2Reply: "已生成 v2：官网白底页字幕已加深色胶囊托底、三处标注与旁白逐句对上，混音稳定在 -16 LUFS，v1 保留在右侧随时对比。",
    v2Badge: "v2 · 字幕与标注精修",
    scenes: [
      { id: "s1", label: "01 冲突宣言", note: "暗黑发布会质感开场：数十亿人看短视频，却几乎没有来源", startSec: 0, durationText: "7.1s" },
      { id: "s2", label: "02 左右对照", note: "普通短视频 vs 循证媒体，一次讲清产品分野", startSec: 7.1, durationText: "12.9s" },
      { id: "s3", label: "03 官网实测", note: "切入 legitevi.com 真实页面，动态高亮核心流程", startSec: 20.0, durationText: "18.5s" },
    ],
    v2Scenes: [
      { id: "s1", label: "01 冲突宣言", note: "暗黑发布会质感开场：数十亿人看短视频，却几乎没有来源", startSec: 0, durationText: "7.1s" },
      { id: "s2", label: "02 左右对照", note: "普通短视频 vs 循证媒体，一次讲清产品分野", startSec: 7.1, durationText: "12.9s" },
      {
        id: "s3",
        label: "03 官网实测",
        note: "白底字幕加深色胶囊托底，三处标注与旁白逐句对齐",
        startSec: 20.0,
        durationText: "18.5s",
        revised: true,
        revisedNote: "胶囊字幕 · 对齐",
      },
    ],
  },
  {
    id: "talking-head",
    tabLabel: "胶片旅拍",
    projectName: "Sojourn in Japan",
    aspect: "16:9",
    aspectLabel: "16:9 · 富士胶片",
    videoUrl: SOJOURN_JAPAN_URL,
    posterUrl: SOJOURN_JAPAN_POSTER,
    v2SeekSec: 4.0,
    durationLabel: "0:28",
    attachments: [
      { name: "kyoto-bridge.mp4", kind: "video" },
      { name: "street-train.mp4", kind: "video" },
    ],
    userPrompt: "把实拍素材剪成一支胶片旅拍 Vlog：开场三连快切、局部慢放、居中竖屏画中画，再配富士胶片调色。",
    v1ReceiptSummary: "已完成快切、画中画与胶片调色 · v1 已保存",
    v1ReceiptElapsed: "18.4s",
    v1Tools: [
      { label: "按鼓点编排开场三连快切与桥面慢放曲线", meta: "关键帧" },
      { label: "中段叠加居中竖屏画中画与胶片暗角蒙版", meta: "画中画" },
      { label: "套用富士冷绿胶片调色并混入城市流行配乐", meta: "-16 LUFS" },
    ],
    v1Reply: "第一版做好了：开场三连快切接渡月桥慢放定场，中段切入居中竖屏画中画对比，全片已套富士胶片调色并踩准鼓点。",
    v1TabTitle: "初剪 · v1",
    v2TabTitle: "精修 · v2",
    revisionPrompt: "渡月桥那镜慢放再多留 1.5 秒，标题居中淡入，把街头原声保留 30% 混在配乐下面。",
    revisionChip: "「渡月桥慢放延长 1.5 秒，保留 30% 街头原声」",
    revisionWorking: "正在微调慢放曲线与人声/环境拟音混比…",
    v2ReceiptSummary: "已延长慢放并混入环境原声 · v2 已保存",
    v2ReceiptElapsed: "2.4s",
    v2Tools: [
      { label: "渡月桥主镜延长 1.5s 并柔化缓动入点", meta: "关键帧" },
      { label: "环境拟音轨提升至 -18 dB 融入配乐底层", meta: "四轨混音" },
    ],
    v2Reply: "已生成 v2：渡月桥慢放延长 1.5 秒、标题居中柔和淡入，街头流水与脚步原声已按 30% 混入配乐下层。",
    v2Badge: "v2 · 慢放与原声精修",
    scenes: [
      { id: "s1", label: "01 三连快切", note: "电车、街角与树影踩鼓点快切入场", startSec: 0, durationText: "3.2s" },
      { id: "s2", label: "02 渡月桥定场", note: "局部慢放配合 SOJOURN IN JAPAN 居中大字", startSec: 3.2, durationText: "5.4s" },
      { id: "s3", label: "03 竖屏画中画", note: "宽幅远景底片叠居中竖屏特写与胶片颗粒", startSec: 8.6, durationText: "6.8s" },
    ],
    v2Scenes: [
      { id: "s1", label: "01 三连快切", note: "电车、街角与树影踩鼓点快切入场", startSec: 0, durationText: "3.2s" },
      {
        id: "s2",
        label: "02 渡月桥定场",
        note: "慢放延长 1.5s，标题居中淡入并保留 30% 街头原声",
        startSec: 3.2,
        durationText: "6.9s",
        revised: true,
        revisedNote: "+1.5s · 环境原声",
      },
      { id: "s3", label: "03 竖屏画中画", note: "宽幅远景底片叠居中竖屏特写与胶片颗粒", startSec: 10.1, durationText: "6.8s" },
    ],
  },
  {
    id: "text-animation",
    tabLabel: "创意合成",
    projectName: "Light in Motion",
    aspect: "16:9",
    aspectLabel: "16:9 · 60fps",
    videoUrl: "/gallery/showcase/text-animation.mp4",
    posterUrl: "/gallery/showcase/text-animation.webp",
    v2SeekSec: 1.8,
    durationLabel: "0:10",
    attachments: [{ name: "brand-copy.txt", kind: "doc" }],
    userPrompt: "在霓虹背景上做「Light in motion」文字动画，文案一字不改。",
    v1ReceiptSummary: "已完成 3 项动效编排 · v1 已保存",
    v1ReceiptElapsed: "3.1s",
    v1Tools: [
      { label: "按语义拆分 3 组文字节拍", meta: "动态文字块" },
      { label: "匹配高对比光影背景与字重动效", meta: "字体预设" },
      { label: "卡点合成预览画面", meta: "60fps" },
    ],
    v1Reply: "文案完全保留，已按语义安排文字节拍与重点动效。指定任何一句都能单独改速度或换配色。",
    v1TabTitle: "初剪 · v1",
    v2TabTitle: "精修 · v2",
    revisionPrompt: "中段「in motion」切入拉紧一点，加一个低频重击音效。",
    revisionChip: "「拉紧中段切入，加重击音效」",
    revisionWorking: "正在调整中段缓动曲线与低频音效…",
    v2ReceiptSummary: "已更新中段节拍与重音 · v2 已保存",
    v2ReceiptElapsed: "1.6s",
    v2Tools: [
      { label: "收紧中段入场缓动至 180ms", meta: "动效参数" },
      { label: "切入帧挂载 Impact 低频重击", meta: "Sound Lab" },
    ],
    v2Reply: "已生成 v2：中段切入拉紧并对齐低频重击，开场和落版保持原样。",
    v2Badge: "v2 · 中段节拍拉紧",
    scenes: [
      { id: "s1", label: "01 Light 开场", note: "高对比光影渐变铺底，大字渐显", startSec: 0, durationText: "1.8s" },
      { id: "s2", label: "02 in motion", note: "动态字重切换，推进核心短语", startSec: 1.8, durationText: "2.6s" },
      { id: "s3", label: "03 落版定格", note: "微光回落收束，留出记忆停顿", startSec: 4.4, durationText: "2.6s" },
    ],
    v2Scenes: [
      { id: "s1", label: "01 Light 开场", note: "高对比光影渐变铺底，大字渐显", startSec: 0, durationText: "1.8s" },
      {
        id: "s2",
        label: "02 in motion",
        note: "缓动收紧至 180ms，切入帧对齐 Impact 重击音效",
        startSec: 1.8,
        durationText: "2.2s",
        revised: true,
        revisedNote: "紧节拍 · Impact",
      },
      { id: "s3", label: "03 落版定格", note: "微光回落收束，留出记忆停顿", startSec: 4.0, durationText: "2.6s" },
    ],
  },
  {
    id: "knowledge-explainer",
    tabLabel: "观点与讲解 · 图解",
    projectName: "月相为什么变化",
    aspect: "16:9",
    aspectLabel: "16:9 · 1080p",
    videoUrl: "/gallery/showcase/knowledge-explainer.mp4",
    posterUrl: "/gallery/showcase/knowledge-explainer.webp",
    v2SeekSec: 2.0,
    durationLabel: "0:14",
    attachments: [
      { name: "moon-footage.mp4", kind: "video" },
      { name: "script-notes.md", kind: "doc" },
    ],
    userPrompt: "用月球实拍配简短屏幕文字，讲清楚月相为什么会变化。",
    v1ReceiptSummary: "已完成 3 项编排 · v1 已保存",
    v1ReceiptElapsed: "3.9s",
    v1Tools: [
      { label: "拆解 3 步讲解逻辑与屏幕要点", meta: "分幕结构" },
      { label: "左画右文排版并与月球实拍同步", meta: "讲解版式" },
      { label: "输出讲解预览成片", meta: "1080p" },
    ],
    v1Reply: "月球实拍和右侧要点已经对齐，把视角变化拆成了三句易懂的屏幕注释。",
    v1TabTitle: "初剪 · v1",
    v2TabTitle: "精修 · v2",
    revisionPrompt: "第二句注释精简一半，留白多一点让观众看清月面细节。",
    revisionChip: "「精简第二句注释，拉开留白」",
    revisionWorking: "正在更新第 2 幕文案与画面比例…",
    v2ReceiptSummary: "已精简第 2 幕注释 · v2 已保存",
    v2ReceiptElapsed: "1.9s",
    v2Tools: [
      { label: "精简第 2 幕屏幕注释为单行短句", meta: "文案微调" },
      { label: "扩大月球实拍画幅占比至 62%", meta: "版面留白" },
    ],
    v2Reply: "已生成 v2：第二句注释精简为单行，同时把月球实拍的画面留白拉开了。",
    v2Badge: "v2 · 留白更舒展",
    scenes: [
      { id: "s1", label: "01 提出问题", note: "月球实拍引入，抛出核心问题", startSec: 0, durationText: "2.0s" },
      { id: "s2", label: "02 视角原理", note: "右侧屏幕要点同步解释地球视角", startSec: 2.0, durationText: "3.0s" },
      { id: "s3", label: "03 总结收束", note: "三步回顾收尾，清晰好懂", startSec: 5.0, durationText: "3.0s" },
    ],
    v2Scenes: [
      { id: "s1", label: "01 提出问题", note: "月球实拍引入，抛出核心问题", startSec: 0, durationText: "2.0s" },
      {
        id: "s2",
        label: "02 视角原理",
        note: "注释精简为单行短句，月球实拍画幅扩至 62%",
        startSec: 2.0,
        durationText: "3.0s",
        revised: true,
        revisedNote: "精简文案 · 62% 画幅",
      },
      { id: "s3", label: "03 总结收束", note: "三步回顾收尾，清晰好懂", startSec: 5.0, durationText: "3.0s" },
    ],
  },
]

const SCENARIOS_EN: Scenario[] = [
  {
    id: "product-promo",
    tabLabel: "Product & Demo",
    projectName: "LegitEvi Brand Film",
    aspect: "16:9",
    aspectLabel: "16:9 · 1080p",
    videoUrl: LEGITEVI_PROMO_URL,
    posterUrl: "/gallery/showcase/product-promo.webp",
    v2SeekSec: 12.0,
    durationLabel: "1:35",
    attachments: [
      { name: "legitevi.com/en", kind: "doc" },
      { name: "legitevi.com/about-us", kind: "doc" },
    ],
    userPrompt: "Make a brand promo film for https://www.legitevi.com/en.",
    v1ReceiptSummary: "Brand research & 11-scene cut · v1 saved",
    v1ReceiptElapsed: "1m 23s",
    v1Tools: [
      { label: "Captured 3 site pages & measured accent (#DC0000)", meta: "Brand profile" },
      { label: "Arranged 11 voice-clocked scenes & split contrast", meta: "Storyboard" },
      { label: "Mixed instrumental score & transition cues", meta: "-16 LUFS" },
    ],
    v1Reply: "First cut is ready — opens with the short-video credibility hook and split contrast, then moves into annotated captures of legitevi.com before closing on the manifesto.",
    v1TabTitle: "First cut · v1",
    v2TabTitle: "Revised · v2",
    revisionPrompt: "Add dark pill backing to captions over white site pages and sync the three About-page callouts to narration.",
    revisionChip: "“Add dark caption pills & sync callouts”",
    revisionWorking: "Polishing caption contrast and scene 3 callout timing…",
    v2ReceiptSummary: "QC passed · captions & callouts refined · v2 saved",
    v2ReceiptElapsed: "3.4s",
    v2Tools: [
      { label: "Added dark pill backing on light website captures", meta: "Contrast pass" },
      { label: "Aligned 3 About-page callouts to word timestamps", meta: "Frame sync" },
    ],
    v2Reply: "Opened v2 — white site pages now carry dark pill captions, all three callouts lock to narration, and mix sits cleanly at -16 LUFS while v1 stays open for comparison.",
    v2Badge: "v2 · Captions & callouts",
    scenes: [
      { id: "s1", label: "01 Statement Hook", note: "Dark keynote open: billions learn from short video with no sources", startSec: 0, durationText: "7.1s" },
      { id: "s2", label: "02 Split Contrast", note: "Standard short-form feeds vs evidence-backed media side by side", startSec: 7.1, durationText: "12.9s" },
      { id: "s3", label: "03 Live Site Proof", note: "Real legitevi.com captures with highlighted workflow callouts", startSec: 20.0, durationText: "18.5s" },
    ],
    v2Scenes: [
      { id: "s1", label: "01 Statement Hook", note: "Dark keynote open: billions learn from short video with no sources", startSec: 0, durationText: "7.1s" },
      { id: "s2", label: "02 Split Contrast", note: "Standard short-form feeds vs evidence-backed media side by side", startSec: 7.1, durationText: "12.9s" },
      {
        id: "s3",
        label: "03 Live Site Proof",
        note: "Dark pill captions over light pages & 3 callouts synced to voiceover",
        startSec: 20.0,
        durationText: "18.5s",
        revised: true,
        revisedNote: "Pill captions · Sync",
      },
    ],
  },
  {
    id: "talking-head",
    tabLabel: "Travel Film",
    projectName: "Sojourn in Japan",
    aspect: "16:9",
    aspectLabel: "16:9 · Fuji Grade",
    videoUrl: SOJOURN_JAPAN_URL,
    posterUrl: SOJOURN_JAPAN_POSTER,
    v2SeekSec: 4.0,
    durationLabel: "0:28",
    attachments: [
      { name: "kyoto-bridge.mp4", kind: "video" },
      { name: "street-train.mp4", kind: "video" },
    ],
    userPrompt: "Cut my travel clips into a film vlog with fast opening cuts, slow-mo bridge shot, centered vertical PiP, and Fuji film grade.",
    v1ReceiptSummary: "Fast cuts, PiP & Fuji grade · v1 saved",
    v1ReceiptElapsed: "18.4s",
    v1Tools: [
      { label: "Beat-locked 3 opening cuts into slow-mo bridge curve", meta: "Keyframes" },
      { label: "Composited centered vertical PiP inset & vignette mask", meta: "PiP & Mask" },
      { label: "Applied Fuji film grade & mixed city-pop score", meta: "-16 LUFS" },
    ],
    v1Reply: "First cut is ready — opens with three quick beat cuts into the slow-mo Kyoto bridge title shot, followed by a centered vertical PiP inset in Fuji film color.",
    v1TabTitle: "First cut · v1",
    v2TabTitle: "Revised · v2",
    revisionPrompt: "Hold the bridge slow-mo 1.5s longer, fade the title softly at center, and keep 30% street foley under the music.",
    revisionChip: "“Extend slow-mo +1.5s & blend 30% street foley”",
    revisionWorking: "Adjusting slow-mo curve and foley bus level…",
    v2ReceiptSummary: "Extended slow-mo & blended foley · v2 saved",
    v2ReceiptElapsed: "2.4s",
    v2Tools: [
      { label: "Extended bridge slow-mo +1.5s with softer ease-in", meta: "Keyframes" },
      { label: "Lifted street foley bus to -18 dB under score", meta: "4-Track Mix" },
    ],
    v2Reply: "Opened v2 — bridge slow-mo now holds 1.5s longer with a softer title fade and 30% natural river & street ambiance blended under the score.",
    v2Badge: "v2 · Slow-mo & foley",
    scenes: [
      { id: "s1", label: "01 Opening Cuts", note: "Three rapid beat-synced street cuts establish motion", startSec: 0, durationText: "3.2s" },
      { id: "s2", label: "02 Kyoto Bridge", note: "Slow-mo river bridge with centered SOJOURN IN JAPAN title", startSec: 3.2, durationText: "5.4s" },
      { id: "s3", label: "03 Vertical PiP", note: "Widescreen backdrop layered with centered vertical inset", startSec: 8.6, durationText: "6.8s" },
    ],
    v2Scenes: [
      { id: "s1", label: "01 Opening Cuts", note: "Three rapid beat-synced street cuts establish motion", startSec: 0, durationText: "3.2s" },
      {
        id: "s2",
        label: "02 Kyoto Bridge",
        note: "Extended +1.5s slow-mo with softer title fade & 30% street foley",
        startSec: 3.2,
        durationText: "6.9s",
        revised: true,
        revisedNote: "+1.5s · Foley mix",
      },
      { id: "s3", label: "03 Vertical PiP", note: "Widescreen backdrop layered with centered vertical inset", startSec: 10.1, durationText: "6.8s" },
    ],
  },
  {
    id: "text-animation",
    tabLabel: "Visual Craft",
    projectName: "Light in Motion",
    aspect: "16:9",
    aspectLabel: "16:9 · 60fps",
    videoUrl: "/gallery/showcase/text-animation.mp4",
    posterUrl: "/gallery/showcase/text-animation.webp",
    v2SeekSec: 1.8,
    durationLabel: "0:10",
    attachments: [{ name: "brand-copy.txt", kind: "doc" }],
    userPrompt: "Animate “Light in motion” over a neon backdrop. Keep every word exact.",
    v1ReceiptSummary: "3 motion steps completed · v1 saved",
    v1ReceiptElapsed: "3.1s",
    v1Tools: [
      { label: "Split copy into 3 semantic type beats", meta: "Typography" },
      { label: "Styled high-contrast glow & weight motion", meta: "Typography" },
      { label: "Synced accents to audio pulse", meta: "60fps" },
    ],
    v1Reply: "Your wording is unchanged, with beats timed to the copy. Pick any line to change speed or colors.",
    v1TabTitle: "First cut · v1",
    v2TabTitle: "Revised · v2",
    revisionPrompt: "Tighten the middle “in motion” entrance and layer a low impact hit on the cut.",
    revisionChip: "“Tighter middle beat + low impact”",
    revisionWorking: "Refining beat 2 easing curve and impact SFX…",
    v2ReceiptSummary: "Tightened beat 2 + SFX · v2 saved",
    v2ReceiptElapsed: "1.6s",
    v2Tools: [
      { label: "Tightened beat 2 easing to 180ms", meta: "Motion timing" },
      { label: "Added Impact low hit on transition frame", meta: "Sound Lab" },
    ],
    v2Reply: "Opened v2 — beat 2 snaps in tighter on the low impact hit while intro and end card stay untouched.",
    v2Badge: "v2 · Tighter beat 2",
    scenes: [
      { id: "s1", label: "01 Light intro", note: "High-contrast glow wash with crisp display reveal", startSec: 0, durationText: "1.8s" },
      { id: "s2", label: "02 in motion", note: "Kinetic weight contrast carries the middle beat", startSec: 1.8, durationText: "2.6s" },
      { id: "s3", label: "03 End lockup", note: "Clean hold on final composition", startSec: 4.4, durationText: "2.6s" },
    ],
    v2Scenes: [
      { id: "s1", label: "01 Light intro", note: "High-contrast glow wash with crisp display reveal", startSec: 0, durationText: "1.8s" },
      {
        id: "s2",
        label: "02 in motion",
        note: "Easing tightened to 180ms synced with Impact low hit",
        startSec: 1.8,
        durationText: "2.2s",
        revised: true,
        revisedNote: "Snappy · Impact",
      },
      { id: "s3", label: "03 End lockup", note: "Clean hold on final composition", startSec: 4.0, durationText: "2.6s" },
    ],
  },
  {
    id: "knowledge-explainer",
    tabLabel: "Explainers · Concepts",
    projectName: "Why the Moon Changes",
    aspect: "16:9",
    aspectLabel: "16:9 · 1080p",
    videoUrl: "/gallery/showcase/knowledge-explainer.mp4",
    posterUrl: "/gallery/showcase/knowledge-explainer.webp",
    v2SeekSec: 2.0,
    durationLabel: "0:14",
    attachments: [
      { name: "moon-footage.mp4", kind: "video" },
      { name: "script-notes.md", kind: "doc" },
    ],
    userPrompt: "Explain why the Moon changes shape using this Moon shot and short on-screen notes.",
    v1ReceiptSummary: "3 layout steps completed · v1 saved",
    v1ReceiptElapsed: "3.9s",
    v1Tools: [
      { label: "Structured 3-beat visual explanation", meta: "Storyboard" },
      { label: "Balanced split layout beside Moon footage", meta: "Layout preset" },
      { label: "Rendered explainer preview", meta: "1080p" },
    ],
    v1Reply: "The Moon footage sits beside three concise notes explaining our viewing angle from Earth.",
    v1TabTitle: "First cut · v1",
    v2TabTitle: "Revised · v2",
    revisionPrompt: "Trim the second note in half and give the Moon shot more breathing room.",
    revisionChip: "“Trim note 2 & widen Moon frame”",
    revisionWorking: "Refining scene 2 copy and frame balance…",
    v2ReceiptSummary: "Trimmed note 2 & layout · v2 saved",
    v2ReceiptElapsed: "1.9s",
    v2Tools: [
      { label: "Shortened scene 2 note to one crisp line", meta: "Copy edit" },
      { label: "Expanded Moon footage column to 62%", meta: "Framing" },
    ],
    v2Reply: "Opened v2 — trimmed the second note to a single line and opened up the Moon framing.",
    v2Badge: "v2 · Cleaner framing",
    scenes: [
      { id: "s1", label: "01 The question", note: "Moon footage opens beside the framing prompt", startSec: 0, durationText: "2.0s" },
      { id: "s2", label: "02 Viewing angle", note: "Right column breaks down Earth's perspective", startSec: 2.0, durationText: "3.0s" },
      { id: "s3", label: "03 Takeaway", note: "Clean three-beat summary to close", startSec: 5.0, durationText: "3.0s" },
    ],
    v2Scenes: [
      { id: "s1", label: "01 The question", note: "Moon footage opens beside the framing prompt", startSec: 0, durationText: "2.0s" },
      {
        id: "s2",
        label: "02 Viewing angle",
        note: "Single-line note with Moon footage widened to 62%",
        startSec: 2.0,
        durationText: "3.0s",
        revised: true,
        revisedNote: "Shorter · 62% frame",
      },
      { id: "s3", label: "03 Takeaway", note: "Clean three-beat summary to close", startSec: 5.0, durationText: "3.0s" },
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
          { name: "导演 · 节奏与错切", status: "11 幕结构与 J/L-Cut 已锁定", dot: "bg-foreground/65" },
          { name: "动态视觉 · 光学合成", status: "代码动效、遮罩与胶片调色就绪", dot: "bg-foreground/45" },
          { name: "混音 · 四轨响度", status: "人声避让与 -16 LUFS 达标", dot: "bg-emerald-500" },
        ]
      : [
          { name: "Director · Pacing", status: "11 scenes & J/L-cuts locked", dot: "bg-foreground/65" },
          { name: "Motion · Optics", status: "Code visuals, matte & grade synced", dot: "bg-foreground/45" },
          { name: "Mixer · 4-Bus Audio", status: "Ducking & -16 LUFS verified", dot: "bg-emerald-500" },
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
                  onClick={() => create(galleryItem)}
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
