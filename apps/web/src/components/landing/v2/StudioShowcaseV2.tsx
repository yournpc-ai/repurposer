import { useEffect, useRef, useState } from "react"

import { LogoMark } from "@/components/LogoMark"
import {
  ArrowRight,
  ArrowUp,
  AudioLines,
  CheckCircle2,
  ChevronDown,
  FileText,
  Film,
  Image as ImageIcon,
  Layers,
  PanelLeft,
  PanelRight,
  Pause,
  Play,
  Plus,
  Sparkles,
  Type,
  Volume2,
  VolumeX,
  X,
} from "@/components/ui/icons"
import { cn } from "@/lib/utils"
import { LANDING_GALLERY, type LandingGalleryItem } from "../content"
import { useReducedMotion } from "../motion"
import { useLandingCreate } from "../useLandingCreate"
import { useLandingV2Copy } from "./copy"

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

interface AppliedPreset {
  kind: "motion" | "type" | "sound"
  name: string
  detail: string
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
  presets: AppliedPreset[]
}

type RightTabKey = "v1" | "v2" | "storyboard" | "presets"

const LEGITEVI_PROMO_URL =
  "https://repurposer.tos-ap-southeast-1.volces.com/demo/outputs/product-promo-legitevi-49082075.mp4"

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
      { label: "旁白驱动主时钟编排 11 幕分镜与对比分栏", meta: "18 原生 Block" },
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
    presets: [
      { kind: "motion", name: "Statement Hook + 对比分栏", detail: "动态图形块 · 品牌红 #DC0000 点缀" },
      { kind: "type", name: "Institutional Dark 胶囊字幕", detail: "文字样式 · Inter + 深色对比托底" },
      { kind: "sound", name: "Sound Lab 音效 + -16 LUFS 混音", detail: "Sound Engine v3 · 人声清晰无遮蔽" },
    ],
  },
  {
    id: "talking-head",
    tabLabel: "观点与讲解 · 口播",
    projectName: "播客竖屏切片",
    aspect: "9:16",
    aspectLabel: "9:16 · 竖屏",
    videoUrl: "/gallery/showcase/talking-head.mp4",
    posterUrl: "/gallery/showcase/talking-head.webp",
    v2SeekSec: 1.5,
    durationLabel: "0:15",
    attachments: [{ name: "podcast-clip-04.mp4", kind: "video" }],
    userPrompt: "保留原片和原声，顶部加栏目标签，开头滑入本期主题标题。",
    v1ReceiptSummary: "已完成 3 项包装 · v1 已保存",
    v1ReceiptElapsed: "3.6s",
    v1Tools: [
      { label: "对齐词级原声时间戳与气口停顿", meta: "自动字幕" },
      { label: "叠加顶部栏目标签与滑入标题预设", meta: "标题样式" },
      { label: "无损保留人声并生成竖屏预览", meta: "9:16 输出" },
    ],
    v1Reply: "原片和原声完整保留，栏目标签固定在顶部安全区，主题标题在第 1.5 秒从下方滑入。",
    v1TabTitle: "初剪 · v1",
    v2TabTitle: "精修 · v2",
    revisionPrompt: "入场标题提前到第 1 秒，位置再上移一点避开肩膀。",
    revisionChip: "「标题提前 0.5 秒，上移避开人物」",
    revisionWorking: "正在微调标题入点与安全边距…",
    v2ReceiptSummary: "已更新标题入点与位置 · v2 已保存",
    v2ReceiptElapsed: "1.8s",
    v2Tools: [
      { label: "入点移至 00:01.0 并上移至安全区", meta: "仅改标题层" },
      { label: "局部刷新受影响片段预览", meta: "00:00 – 00:04" },
    ],
    v2Reply: "已生成 v2：入场标题提前到 00:01 并避开肩膀，原声和其余镜头保持不变。",
    v2Badge: "v2 · 标题上移",
    scenes: [
      { id: "s1", label: "01 栏目标签", note: "顶部安全区固定系列标识", startSec: 0, durationText: "1.5s" },
      { id: "s2", label: "02 主题入场", note: "00:01.5 下方滑入本期标题", startSec: 1.5, durationText: "3.0s" },
      { id: "s3", label: "03 原声金句", note: "原声无损直出，词级字幕跟随", startSec: 4.5, durationText: "4.5s" },
    ],
    v2Scenes: [
      { id: "s1", label: "01 栏目标签", note: "顶部安全区固定系列标识", startSec: 0, durationText: "1.0s" },
      {
        id: "s2",
        label: "02 主题入场",
        note: "入点提前至 00:01.0，上移 48px 避开人物肩线",
        startSec: 1.0,
        durationText: "3.2s",
        revised: true,
        revisedNote: "00:01 · 安全区",
      },
      { id: "s3", label: "03 原声金句", note: "原声无损直出，词级字幕跟随", startSec: 4.2, durationText: "4.8s" },
    ],
    presets: [
      { kind: "type", name: "Podcast Opener 标题", detail: "文字样式 · 底部轻滑入场" },
      { kind: "type", name: "词级同步字幕", detail: "自动识别气口与安全边距" },
      { kind: "sound", name: "原声无损直通", detail: "保留人物声线 · 零重采样" },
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
    presets: [
      { kind: "motion", name: "Kinetic Beat 动态字块", detail: "动态图形块 · 60fps 缓动" },
      { kind: "type", name: "High-Contrast Display", detail: "Top 10 字体 · 粗细对比" },
      { kind: "sound", name: "Low Impact 重音", detail: "Sound Lab · 物理合成" },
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
    presets: [
      { kind: "motion", name: "Split Explainer 分屏", detail: "动态图形块 · 图文留白比例" },
      { kind: "type", name: "Clean Note 屏幕注释", detail: "文字样式 · 高可读层级" },
      { kind: "sound", name: "Soft Transition 轻过渡", detail: "Sound Lab · 讲解氛围感" },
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
      { label: "Arranged 11 voice-clocked scenes & split contrast", meta: "18 Motion Blocks" },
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
    presets: [
      { kind: "motion", name: "Statement Hook + Split Contrast", detail: "Motion blocks · Brand red #DC0000 accent" },
      { kind: "type", name: "Institutional Dark Pill Captions", detail: "Typography · Inter + dark contrast pill" },
      { kind: "sound", name: "Sound Lab Cues + -16 LUFS Mix", detail: "Sound Engine v3 · Clean vocal ducking" },
    ],
  },
  {
    id: "talking-head",
    tabLabel: "Explainers · Talks",
    projectName: "Podcast Vertical Clip",
    aspect: "9:16",
    aspectLabel: "9:16 · Vertical",
    videoUrl: "/gallery/showcase/talking-head.mp4",
    posterUrl: "/gallery/showcase/talking-head.webp",
    v2SeekSec: 1.5,
    durationLabel: "0:15",
    attachments: [{ name: "podcast-clip-04.mp4", kind: "video" }],
    userPrompt: "Keep my footage and voice untouched. Add a top series label and slide in the episode title.",
    v1ReceiptSummary: "3 edits completed · v1 saved",
    v1ReceiptElapsed: "3.6s",
    v1Tools: [
      { label: "Aligned word-level voice timestamps", meta: "Captions" },
      { label: "Placed top series badge & sliding title preset", meta: "Title style" },
      { label: "Preserved lossless voice in 9:16 preview", meta: "Vertical" },
    ],
    v1Reply: "Your footage and voice stay intact. The series badge sits in the top safe zone and the title slides in at 0:01.5.",
    v1TabTitle: "First cut · v1",
    v2TabTitle: "Revised · v2",
    revisionPrompt: "Bring the title in 0.5s earlier and lift it slightly above the shoulder line.",
    revisionChip: "“Title 0.5s earlier & higher safe zone”",
    revisionWorking: "Updating title cue frame and safe margin…",
    v2ReceiptSummary: "Updated title timing & position · v2 saved",
    v2ReceiptElapsed: "1.8s",
    v2Tools: [
      { label: "Shifted title in-point to 00:01.0 (+48px up)", meta: "Title layer" },
      { label: "Refreshed affected range preview", meta: "00:00 – 00:04" },
    ],
    v2Reply: "Opened v2 — title now enters cleanly at 0:01 above the shoulder line while voice and captions stay untouched.",
    v2Badge: "v2 · Title lifted",
    scenes: [
      { id: "s1", label: "01 Series tag", note: "Top safe-zone badge establishes the show", startSec: 0, durationText: "1.5s" },
      { id: "s2", label: "02 Title slide", note: "Episode headline enters cleanly at 0:01.5", startSec: 1.5, durationText: "3.0s" },
      { id: "s3", label: "03 Key quote", note: "Original voice preserved with synced captions", startSec: 4.5, durationText: "4.5s" },
    ],
    v2Scenes: [
      { id: "s1", label: "01 Series tag", note: "Top safe-zone badge establishes the show", startSec: 0, durationText: "1.0s" },
      {
        id: "s2",
        label: "02 Title slide",
        note: "Moved to 0:01.0 and lifted +48px above shoulder line",
        startSec: 1.0,
        durationText: "3.2s",
        revised: true,
        revisedNote: "00:01 · Safe zone",
      },
      { id: "s3", label: "03 Key quote", note: "Original voice preserved with synced captions", startSec: 4.2, durationText: "4.8s" },
    ],
    presets: [
      { kind: "type", name: "Podcast Opener Title", detail: "Text style · Crisp bottom slide-in" },
      { kind: "type", name: "Word-synced Captions", detail: "Safe-area aware typography" },
      { kind: "sound", name: "Lossless Voice Pass-through", detail: "Original vocal clarity intact" },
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
      { label: "Split copy into 3 semantic type beats", meta: "Motion block" },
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
    presets: [
      { kind: "motion", name: "Kinetic Beat Block", detail: "Motion block · 60fps easing" },
      { kind: "type", name: "High-Contrast Display", detail: "Top 10 fonts · Weight rhythm" },
      { kind: "sound", name: "Low Impact Hit", detail: "Sound Lab · Synthesized cue" },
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
    presets: [
      { kind: "motion", name: "Split Explainer Layout", detail: "Motion block · Editorial balance" },
      { kind: "type", name: "Clean Note Captions", detail: "Text style · Readable hierarchy" },
      { kind: "sound", name: "Soft Transition Cues", detail: "Sound Lab · Quiet pacing" },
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
        presetsTab: "所用预设",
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
        presetsHint: "本支成片自动调用的影棚预设，对话里随时可换",
        v1Short: "v1 初剪",
        v2Short: "v2 精修",
      }
    : {
        sectionLabel: "Rookie Agent workspace preview",
        breadcrumbRoot: "My projects",
        storyboardTab: "Storyboard",
        presetsTab: "Presets",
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
        presetsHint: "Studio presets applied to this cut — swap any in chat",
        v1Short: "v1 First cut",
        v2Short: "v2 Revised",
      }

  const rightTabs: { key: RightTabKey; label: string; icon: "film" | "storyboard" | "presets" }[] = [
    ...(hasRevised
      ? [{ key: "v2" as const, label: scenario.v2TabTitle, icon: "film" as const }]
      : []),
    { key: "v1", label: scenario.v1TabTitle, icon: "film" },
    { key: "storyboard", label: ui.storyboardTab, icon: "storyboard" },
    { key: "presets", label: ui.presetsTab, icon: "presets" },
  ]

  useEffect(() => {
    return () => {
      if (revisionTimerRef.current) window.clearTimeout(revisionTimerRef.current)
    }
  }, [])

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

  return (
    <section
      id="showcase"
      aria-label={ui.sectionLabel}
      className={`landing-showcase scene-${active} relative scroll-mt-24 px-3 py-10 sm:px-8 sm:py-14 lg:py-16`}
    >
      <div aria-hidden="true" className="landing-scene-wash absolute inset-0" />

      <div className="relative mx-auto max-w-[1200px]">
        {/* ============================================================
            DESKTOP MODERN AGENT WORKSPACE (lg+)
            Matches actual ui-as-app + StudioHeader + right-aligned WorkbenchTabStrip
           ============================================================ */}
        <div className="hidden overflow-hidden rounded-[20px] border border-subtle bg-[#f4f4f3] shadow-[0_24px_64px_-24px_rgba(0,0,0,0.18)] dark:bg-[#0e0e10] lg:block">
          {/* Outer Agent Top Bar: Left breadcrumb over Chat | Right Artifact Tab Strip flush over Workbench */}
          <div className="grid h-11 grid-cols-[410px_1fr] items-center gap-2 px-2">
            {/* Left header segment */}
            <div className="flex min-w-0 items-center gap-2 px-2 text-[13px]">
              <PanelLeft className="size-4 shrink-0 text-meta-foreground" />
              <LogoMark className="size-4.5 shrink-0" />
              <span className="shrink-0 text-meta-foreground">{ui.breadcrumbRoot}</span>
              <span className="text-meta-foreground/45">/</span>
              <span className="truncate font-medium text-foreground">
                {scenario.projectName}
              </span>
            </div>

            {/* Right header segment — Real WorkbenchTabStrip flush over right panel */}
            <div className="flex min-w-0 items-center justify-between gap-2 pr-1">
              <div
                role="tablist"
                aria-label="Workbench artifacts"
                className="no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1"
              >
                {rightTabs.map((tab) => {
                  const selected = activeTab === tab.key
                  return (
                    <div
                      key={tab.key}
                      className={cn(
                        "group flex h-7 max-w-[180px] shrink-0 items-center gap-1.5 rounded-md border px-2 text-xs transition-colors",
                        selected
                          ? "border-border/70 bg-card font-medium text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.05)]"
                          : "border-transparent text-muted-foreground hover:bg-accent/70 hover:text-foreground",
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
                        className="flex min-w-0 items-center gap-1.5"
                      >
                        {tab.icon === "film" ? (
                          <Film className="size-3.5 shrink-0 opacity-75" />
                        ) : tab.icon === "storyboard" ? (
                          <FileText className="size-3.5 shrink-0 opacity-75" />
                        ) : (
                          <Sparkles className="size-3.5 shrink-0 opacity-75" />
                        )}
                        <span className="truncate">{tab.label}</span>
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
                          className="rounded-sm p-0.5 text-muted-foreground opacity-60 transition-opacity hover:bg-accent hover:text-foreground hover:opacity-100"
                        >
                          <X className="size-3" />
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>

              <span className="grid size-7 shrink-0 place-items-center rounded-md text-meta-foreground">
                <PanelRight className="size-4" />
              </span>
            </div>
          </div>

          {/* Inset Dual-Panel Body (8px frame gap matching studio.css) */}
          <div className="grid h-[575px] grid-cols-[410px_1fr] gap-2 px-2 pb-2">
            {/* LEFT PANEL: Clean Modern Agent Chat */}
            <div className="flex min-h-0 flex-col overflow-hidden rounded-[14px] border border-subtle bg-card">
              <div
                ref={chatScrollRef}
                className="thin-scroll flex-1 space-y-4 overflow-y-auto p-4"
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

                {/* Activity Receipt + Reply + Clickable Artifact Delivery Pill */}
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
                  <div className="rounded-2xl border border-dashed border-strong bg-muted/30 p-3">
                    <p className="mb-2 flex items-center gap-1.5 text-[11px] font-medium text-meta-foreground">
                      <Sparkles className="size-3" />
                      <span>{ui.tryRevision}</span>
                    </p>
                    <button
                      type="button"
                      onClick={triggerRevision}
                      className="group flex w-full items-center justify-between gap-2 rounded-xl border border-subtle bg-card px-3 py-2 text-left text-[13px] font-medium text-foreground transition-all hover:border-strong hover:shadow-xs"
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
              </div>

              {/* Minimal Modern Agent Composer */}
              <div className="border-t border-subtle p-3">
                <div className="rounded-2xl border border-subtle bg-background p-2.5">
                  <button
                    type="button"
                    onClick={() => create(galleryItem)}
                    className="block w-full px-1 text-left text-[13px] leading-5 text-meta-foreground transition-colors hover:text-foreground"
                  >
                    {ui.placeholder}
                  </button>
                  <div className="mt-3 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => create(galleryItem)}
                      aria-label={ui.attach}
                      className="grid size-7 place-items-center rounded-full border border-subtle bg-card text-muted-foreground transition-colors hover:text-foreground"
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

            {/* RIGHT PANEL: Clean Tab-Driven Artifact Surface */}
            <div className="flex min-h-0 flex-col overflow-hidden rounded-[14px] border border-subtle bg-card">
              {/* TAB VIEW 1 & 2: Clean Video Artifact (v1 or v2) */}
              {(activeTab === "v1" || activeTab === "v2") && (
                <>
                  <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-muted/35 p-6">
                    {activeTab === "v2" && (
                      <div className="pointer-events-none absolute top-4 left-4 z-10 inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-950/75 px-3 py-1 text-[11px] font-medium text-emerald-200 backdrop-blur-md">
                        <span className="size-1.5 rounded-full bg-emerald-400" />
                        <span>{scenario.v2Badge}</span>
                      </div>
                    )}

                    <div
                      className={cn(
                        "group relative overflow-hidden rounded-xl bg-black shadow-lg ring-1 ring-black/10 dark:ring-white/10",
                        scenario.aspect === "9:16"
                          ? "h-full max-h-[455px] aspect-[9/16]"
                          : "w-full max-w-[660px] aspect-video",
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

                      {/* Clean floating overlay controls directly on media */}
                      <span className="pointer-events-none absolute bottom-3 left-3 rounded-full bg-black/60 px-2.5 py-1 font-mono text-[11px] text-white/90 backdrop-blur-md">
                        {formatTime(currentTime)} / {duration > 0 ? formatTime(duration) : scenario.durationLabel}
                      </span>
                      <div className="absolute right-3 bottom-3 flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setPlaying((p) => !p)}
                          aria-label={playing ? ui.pause : ui.play}
                          className="grid size-8 place-items-center rounded-full bg-black/60 text-white backdrop-blur-md transition-colors hover:bg-black/80"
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
                          className="grid size-8 place-items-center rounded-full bg-black/60 text-white backdrop-blur-md transition-colors hover:bg-black/80"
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

                  {/* Quiet artifact meta footer */}
                  <div className="flex items-center justify-between gap-4 border-t border-subtle px-5 py-3 text-xs">
                    <div className="flex items-center gap-2 text-meta-foreground">
                      <span className="size-1.5 rounded-full bg-emerald-500" />
                      <span>{ui.readyStatus}</span>
                      <span>·</span>
                      <span className="font-mono">{scenario.aspectLabel}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => create(galleryItem)}
                      className="inline-flex items-center gap-1.5 font-medium text-foreground transition-opacity hover:opacity-75"
                    >
                      <span>{ui.remix}</span>
                      <ArrowRight className="size-3.5" />
                    </button>
                  </div>
                </>
              )}

              {/* TAB VIEW 3: Real Storyboard Artifact */}
              {activeTab === "storyboard" && (
                <div className="flex min-h-0 flex-1 flex-col">
                  <div className="thin-scroll flex-1 space-y-3 overflow-y-auto p-6">
                    <div className="mb-4">
                      <h3 className="text-base font-medium text-foreground">
                        {scenario.projectName} · {ui.storyboardTab}
                      </h3>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {ui.storyboardHint}
                      </p>
                    </div>
                    {activeScenes.map((scene) => (
                      <button
                        key={scene.id}
                        type="button"
                        onClick={() => jumpToScene(scene.startSec)}
                        className={cn(
                          "group flex w-full items-start justify-between gap-4 rounded-xl border p-4 text-left transition-colors",
                          scene.revised
                            ? "border-emerald-500/40 bg-emerald-500/[0.05] hover:border-emerald-500/60"
                            : "border-subtle bg-background hover:border-strong",
                        )}
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-medium text-foreground">
                              {scene.label}
                            </span>
                            {scene.revised && scene.revisedNote && (
                              <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                                {scene.revisedNote}
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                            {scene.note}
                          </p>
                        </div>
                        <span className="shrink-0 rounded-md border border-subtle bg-card px-2 py-1 font-mono text-[11px] text-meta-foreground group-hover:text-foreground">
                          {scene.durationText}
                        </span>
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center justify-end border-t border-subtle px-5 py-3 text-xs">
                    <button
                      type="button"
                      onClick={() => create(galleryItem)}
                      className="inline-flex items-center gap-1.5 font-medium text-foreground transition-opacity hover:opacity-75"
                    >
                      <span>{ui.remix}</span>
                      <ArrowRight className="size-3.5" />
                    </button>
                  </div>
                </div>
              )}

              {/* TAB VIEW 4: Real Applied Presets Artifact */}
              {activeTab === "presets" && (
                <div className="flex min-h-0 flex-1 flex-col">
                  <div className="thin-scroll flex-1 space-y-3 overflow-y-auto p-6">
                    <div className="mb-4">
                      <h3 className="text-base font-medium text-foreground">
                        {ui.presetsTab}
                      </h3>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {ui.presetsHint}
                      </p>
                    </div>
                    {scenario.presets.map((preset) => {
                      const Icon =
                        preset.kind === "motion"
                          ? Layers
                          : preset.kind === "type"
                            ? Type
                            : AudioLines
                      return (
                        <div
                          key={preset.name}
                          className="flex items-center gap-3.5 rounded-xl border border-subtle bg-background p-4"
                        >
                          <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-subtle bg-card text-foreground">
                            <Icon className="size-4" />
                          </span>
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-foreground">
                              {preset.name}
                            </p>
                            <p className="mt-0.5 text-xs text-muted-foreground">
                              {preset.detail}
                            </p>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                  <div className="flex items-center justify-end border-t border-subtle px-5 py-3 text-xs">
                    <button
                      type="button"
                      onClick={() => create(galleryItem)}
                      className="inline-flex items-center gap-1.5 font-medium text-foreground transition-opacity hover:opacity-75"
                    >
                      <span>{ui.remix}</span>
                      <ArrowRight className="size-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* ============================================================
            MOBILE REAL CHAT-FIRST ROOKIE WORKSPACE (< lg)
           ============================================================ */}
        <div className="mx-auto max-w-[460px] overflow-hidden rounded-[24px] border border-subtle bg-card shadow-[0_20px_50px_-20px_rgba(0,0,0,0.2)] lg:hidden">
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
        <div className="mt-5 flex justify-center sm:mt-6">
          <div
            role="tablist"
            aria-label={ui.sectionLabel}
            className="no-scrollbar inline-flex max-w-full gap-1 overflow-x-auto rounded-full bg-media-control p-1.5 text-media-control-foreground backdrop-blur-xl"
          >
            {scenarios.map((entry, index) => (
              <button
                key={entry.id}
                type="button"
                role="tab"
                aria-selected={active === index}
                onClick={() => switchScenario(index)}
                className={cn(
                  "shrink-0 rounded-full px-3.5 py-2 text-xs font-medium transition-colors sm:px-5 sm:text-sm",
                  active === index
                    ? "bg-card text-foreground shadow-xs"
                    : "text-media-control-foreground hover:bg-media-control-hover",
                )}
              >
                {entry.tabLabel}
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}
