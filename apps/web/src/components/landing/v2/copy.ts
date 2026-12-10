import { useTranslation } from "react-i18next"

import type { LandingGalleryItem } from "../content"

export type Locale = "zh" | "en"

export interface ShowcaseFilm {
  id: string
  slug: string
  category: string
  title: string
  prompt: string
  aspect: "16:9" | "9:16" | "1:1" | "4:5"
  videoUrl: string
  posterUrl?: string
  galleryItemId: LandingGalleryItem["id"]
  isTemplate?: boolean
}

export type CrewIconId =
  | "director"
  | "keyframes"
  | "compositor"
  | "typography"
  | "sound"
  | "qa"

export interface CrewRole {
  id: CrewIconId
  title: string
  description: string
}

export type BentoCardId =
  | "compositing"
  | "audio-mix"
  | "qa-review"
  | "revision"
  | "mentions-cloud"

export interface BentoCard {
  id: BentoCardId
  title: string
  description: string
}

export type WorkflowStepId = "ingest" | "compose" | "refine" | "deliver"

export interface WorkflowStep {
  id: WorkflowStepId
  numeral: string
  title: string
  description: string
  linkLabel: string
}

export interface LandingKeptCopy {
  nav: {
    showcase: string
    films: string
    crew: string
    capabilities: string
    workflow: string
    mcp: string
    faq: string
    login: string
    cta: string
    menu: string
    closeMenu: string
  }
  hero: {
    title: string
    subtitle: string
    primaryCta: string
    secondaryCta: string
    promoTag: string
    promoTitle: string
    promoSubtitle: string
    promoVideoUrl: string
    promoPosterUrl: string
    promoClose: string
  }
  films: {
    eyebrow: string
    title: string
    subtitle: string
    pauseMarquee: string
    playMarquee: string
    watchFilm: string
    makeSimilar: string
    useTemplate: string
    promptLabel: string
    closeLightbox: string
    items: ShowcaseFilm[]
  }
  crew: {
    titleLead: string
    titleMuted: string
    primaryCta: string
    secondaryCta: string
    roles: CrewRole[]
  }
  bento: {
    title: string
    cards: BentoCard[]
  }
  workflow: {
    titleLead: string
    titleMuted: string
    steps: WorkflowStep[]
  }
  faq: {
    eyebrow: string
    title: string
    subtitle: string
    items: {
      id: string
      question: string
      answer: string
    }[]
  }
  closing: {
    lineMuted: string
    lineStrong: string
    primaryCta: string
    secondaryCta: string
  }
}

const DEMO_BASE = "https://repurposer.tos-ap-southeast-1.volces.com/demo/outputs"

const ZH_COPY: LandingKeptCopy = {
  nav: {
    showcase: "对话演示",
    films: "成片",
    crew: "幕后班底",
    capabilities: "核心能力",
    workflow: "创作流程",
    mcp: "MCP 接入",
    faq: "常见问题",
    login: "登录",
    cta: "开始创作",
    menu: "打开导航菜单",
    closeMenu: "关闭导航菜单",
  },
  hero: {
    title: "认识 Rookie，你的全自动 AI 视频剪辑师",
    subtitle:
      "没有复杂时间线，无需任何手动剪辑操作。底层由专为 AI 设计的专业剪辑与合成引擎驱动，在幕后自动融合 60 帧电影级动态图形、人物与物体智能抠像、运动跟踪 3D 贴屏、大字镂空与踩点蒙太奇、电影胶片光学及 10 毫秒级广电混音；支持画面框选按幕热改、同款模板一键换料，并通过 MCP 让其他智能体同样获得这套专业引擎能力。",
    primaryCta: "开始创作",
    secondaryCta: "看真实成片",
    promoTag: "产品演示 · 60fps",
    promoTitle: "一分钟认识 Rookie",
    promoSubtitle: "专业 AI 视频剪辑师 · 全品类真实成片直出",
    promoVideoUrl: `${DEMO_BASE}/product-promo-shaders-launch-91511e9c.mp4`,
    promoPosterUrl: `${DEMO_BASE}/product-promo-shaders-launch-poster-021b009f.webp`,
    promoClose: "关闭视频预览",
  },
  films: {
    eyebrow: "真实成片 · 与 Discover 实时同步",
    title: "看看 Rookie 剪出来的片子。",
    subtitle:
      "覆盖商业发布、官网演示、9:16 破框抠像口播、3D 字体视觉、高能旅拍与节日画册模板。点开听原声，喜欢哪支可以直接拍同款或一键换料复刻。",
    pauseMarquee: "暂停滚动",
    playMarquee: "继续滚动",
    watchFilm: "播放成片",
    makeSimilar: "拍同款",
    useTemplate: "一键用模板",
    promptLabel: "创作方向",
    closeLightbox: "关闭预览",
    items: [
      {
        id: "product-promo-starbucks-holiday",
        slug: "product-promo-starbucks-holiday",
        category: "品牌形象大片",
        title: "星巴克 · 节日品牌形象大片",
        prompt:
          "为品牌官网做一支 30 秒电影感品牌形象大片，温暖实拍空镜、品牌色分屏单品与慢动作主角收尾。",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-starbucks-holiday-fdb8bb7c.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-starbucks-holiday-poster-c6d3ddc4.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "ads-creator-kova-one-ad",
        slug: "ads-creator-kova-one-ad",
        category: "9:16 信息流广告",
        title: "KOVA ONE · 极简降噪耳机信息流广告",
        prompt:
          "用实拍素材剪一支 25 秒 9:16 信息流转化广告：痛点反差钩子与环境音错切、全屏代码参数实证画面、口语配音与高转化落版。",
        aspect: "9:16",
        videoUrl: `${DEMO_BASE}/ads-creator-kova-one-ad-96341262.mp4`,
        posterUrl: `${DEMO_BASE}/ads-creator-kova-one-ad-poster-58fa4dbb.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "product-promo-nothing-brand",
        slug: "product-promo-nothing-brand",
        category: "硬件工业大片",
        title: "Nothing · 硬件与点阵工业大片",
        prompt:
          "为硬件品牌做一支 30 秒黑棚工业质感品牌大片：官网硬件特写、程序化点阵粒子文字与工业微音效。",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-nothing-brand-21d50af8.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-nothing-brand-poster-8c8028a3.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "product-promo-polymarket-walkthrough",
        slug: "product-promo-polymarket-walkthrough",
        category: "实时数据平台",
        title: "Polymarket · 实时数据平台宣传片",
        prompt:
          "做一支 30 秒实录界面与数据可视化宣传片：真实网页录屏、瑞士动态文字墙、100 刻度机械表盘与清脆 UI 音效。",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-polymarket-walkthrough-5923e40c.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-polymarket-walkthrough-poster-18d2ec16.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "visual-craft-3d-type-sculpture",
        slug: "visual-craft-3d-type-sculpture",
        category: "3D 动态视觉",
        title: "3D 字体空间雕塑 Showreel",
        prompt:
          "做一支 16 秒 60 帧 3D 文字空间雕塑动效片：高对比立体字圆柱、90° 翻折丝带与穿字母隧道转场。",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/visual-craft-3d-type-sculpture-5f00a224.mp4`,
        posterUrl: `${DEMO_BASE}/visual-craft-3d-type-sculpture-poster-5d515b94.webp`,
        galleryItemId: "text-animation",
      },
      {
        id: "product-promo-stripe-demo",
        slug: "product-promo-stripe-demo",
        category: "交互界面演示",
        title: "Stripe · 交互界面与金融基础设施演示",
        prompt:
          "做一支 30 秒高精交互界面与数据演示片：原生重绘结账交互、营收大盘曲线、多币种切换与跨境资金流。",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-stripe-demo-65b14620.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-stripe-demo-poster-a9296064.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "product-promo-airbnb-brand",
        slug: "product-promo-airbnb-brand",
        category: "零素材动态大片",
        title: "Airbnb · 纯白极简品牌动态大片",
        prompt:
          "零外部实拍，纯白画布像素级重绘品牌界面、物理推门转场与 3D 点阵地球数字实证。",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-airbnb-brand-b9c5b0c8.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-airbnb-brand-poster-1406b6cd.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "ads-creator-fortitude-talking-head",
        slug: "ads-creator-fortitude-talking-head",
        category: "9:16 破框抠像口播",
        title: "心力比能力更重要 · 英文破框口播精剪",
        prompt:
          "把原始口播精剪成 9:16 杂志感视觉化口播：人物智能抠像破框、全屏代码隐喻切场与纯人声轻音效节奏。",
        aspect: "9:16",
        videoUrl: `${DEMO_BASE}/ads-creator-fortitude-talking-head-8a7ef2e2.mp4`,
        posterUrl: `${DEMO_BASE}/ads-creator-fortitude-talking-head-poster-688cd343.webp`,
        galleryItemId: "talking-head",
      },
      {
        id: "vlog-discover-uk-montage",
        slug: "vlog-discover-uk-montage",
        category: "高能旅拍蒙太奇",
        title: "发现英国 · 高能旅拍蒙太奇",
        prompt:
          "把旅行照片剪成 18 秒高能卡点蒙太奇：重拍高频连闪、对角斜切分屏与物体抠像落版。",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/vlog-discover-uk-montage-a03fdd9f.mp4`,
        posterUrl: `${DEMO_BASE}/vlog-discover-uk-montage-poster-2b24c640.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "product-promo-shaders-launch",
        slug: "product-promo-shaders-launch",
        category: "新品发布大片",
        title: "Shaders · 产品发布大片",
        prompt:
          "做一支 30 秒英文配音产品发布大片：代码粒子光球、真实桌面录屏、左图右码分屏与卡点微音效。",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-shaders-launch-91511e9c.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-shaders-launch-poster-021b009f.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "visual-craft-kinetic-type-showreel",
        slug: "visual-craft-kinetic-type-showreel",
        category: "纯文字动力学",
        title: "纯文字高能动力学 Showreel",
        prompt:
          "做一支 15 秒 60 帧纯文字动效 Showreel：鼓点换词、词际物理撞击、可变字重波浪与穿字母转场。",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/visual-craft-kinetic-type-showreel-3cbf60f2.mp4`,
        posterUrl: `${DEMO_BASE}/visual-craft-kinetic-type-showreel-poster-b0317406.webp`,
        galleryItemId: "text-animation",
      },
      {
        id: "holiday-2026-story-journal",
        slug: "holiday-2026-story-journal",
        category: "拼贴画册模板",
        title: "我们的 2026 圣诞画册 · 动态拼贴回忆录",
        prompt:
          "用上传照片制作 16:9 动态拼贴画册短片：暖棉纸封面、3D 斜卡照片展页、手写回忆卡与节日灯串落版。",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/holiday-2026-story-journal-2db871de.mp4`,
        posterUrl: `${DEMO_BASE}/holiday-2026-story-journal-poster-d982eda3.webp`,
        galleryItemId: "product-promo",
      },
    ],
  },
  crew: {
    titleLead: "认识 Rookie 幕后班底。",
    titleMuted: "从导演分镜、空间合成到电影调色与成片质检，由同一位 AI 剪辑师统筹完成。",
    primaryCta: "开始创作",
    secondaryCta: "看真实成片",
    roles: [
      {
        id: "director",
        title: "导演",
        description:
          "读清你的素材、文稿与官网链接，先呈交全片分幕方案和你拍板节奏与情绪，缺镜头直接在对话卡里补料。",
      },
      {
        id: "compositor",
        title: "空间合成与动态视觉师",
        description:
          "在幕后自动融合实拍、官网界面、人物与物体智能抠像、运动跟踪 3D 贴屏，以及 60 帧 3D 字体与动态数据视觉，无需手动叠层。",
      },
      {
        id: "keyframes",
        title: "节奏与蒙太奇剪辑师",
        description:
          "按 10 毫秒级音乐重拍与人声气口精准切镜，驾驭高频连闪蒙太奇、非线性变速倒放与丝滑甩镜转场。",
      },
      {
        id: "typography",
        title: "电影调色与排版师",
        description:
          "搭配胶片色彩分离、真实高光红橙光晕、纸面触感、局部聚光调整层与广电级清晰字幕，彻底告别 PPT 翻页感。",
      },
      {
        id: "sound",
        title: "声音与拟音设计师",
        description:
          "独立精混人声、配乐、定制微拟音与环境声，原生支持声画错切（J/L-Cut）与人声自动闪避，成片响度平稳饱满。",
      },
      {
        id: "qa",
        title: "成片质检师",
        description:
          "自动体检网页录屏破图，并在交付前逐帧复核抠像边缘、画面遮挡、字幕对比度、竖屏安全区与音量电平。",
      },
    ],
  },
  bento: {
    title: "没有剪辑工作台，无需手动操作——背后是专为 AI 设计的专业合成引擎",
    cards: [
      {
        id: "compositing",
        title: "五面一体自动合成 · 60 帧动态视觉、抠像与 3D 透视贴屏",
        description:
          "依托专为 AI 设计的专业合成引擎，实时预览与高清导出像素一致。幕后自动融合 60 帧电影级动态图形（3D 字体/数据可视化）、人物与物体零额外费用智能抠像、运动跟踪 3D 透视贴屏、大字镂空与踩点高频蒙太奇。",
      },
      {
        id: "audio-mix",
        title: "10 毫秒精准踩拍 · 广电级四声部精混",
        description:
          "自动测算音乐重拍、停顿气口与逐词时间轴；人声、配乐、定制拟音与环境声全自动精混，原生支持声画错切与人声自动闪避，导出即达播出级响度。",
      },
      {
        id: "qa-review",
        title: "先对分镜再开工，交付前逐帧自动质检",
        description:
          "开工前先呈交完整分幕方案由你拍板，缺素材在对话卡片里直接补传、配乐在线试听；出片前自动排查网页破图、遮挡穿帮、字幕清晰度与竖屏安全区。",
      },
      {
        id: "revision",
        title: "画面框选、指哪改哪 · 按幕增量热改并留存 v1/v2",
        description:
          "无需打开任何剪辑面板——在实时预览画面直接框选对象或指定秒数微调，系统按幕增量热改几秒刷新，改画面不重混声音，v1/v2 随时对照回退。",
      },
      {
        id: "mentions-cloud",
        title: "一键换料复刻模板 · 通过 MCP 把专业引擎赋能给其他智能体",
        description:
          "用 @ 跨项目调用个人永久素材库与品牌规范，满意作品一键沉淀为可换料模板；更通过 Remote MCP，让 WorkBuddy、Cursor、Claude 等其他智能体也能直接获得这套专为 AI 而生的专业视频引擎能力。",
      },
    ],
  },
  workflow: {
    titleLead: "没有时间线，无需任何剪辑操作，",
    titleMuted: "只用对话，Rookie 帮你把每一帧打磨到可直接发布。",
    steps: [
      {
        id: "ingest",
        numeral: "01",
        title: "读清素材与网址，先对分幕方案再开工",
        description:
          "上传实拍、照片、文稿或贴入官网链接，也可以直接挑一支同款模板起步。Rookie 先体检素材、抓取品牌色与音乐重拍，给出一份完整分幕表请你拍板——缺素材直接在对话卡里补传，配乐和音色在线试听。",
        linkLabel: "丢入素材试试",
      },
      {
        id: "compose",
        numeral: "02",
        title: "幕后全自动合成：实拍、抠像、动态视觉、光学与声音",
        description:
          "拍板后无需你碰任何剪辑面板——Rookie 在幕后一次性自动完成实拍剪接、官网界面、智能抠像、运动跟踪、60 帧动态视觉、电影胶片光学与广电级混音，兼顾电影动态势能与海报级锐度。",
        linkLabel: "开始对话创作",
      },
      {
        id: "refine",
        numeral: "03",
        title: "预览画面直接框选，按幕增量秒级热改",
        description:
          "直接在实时预览画面上框选要改的标题、人物或区间，说「这里加一点暖胶片光晕」或「慢放压在鼓点上」。Rookie 只重算那一幕、其余镜头和声音纹丝不动，v1 与 v2 随时对比回放。",
        linkLabel: "体验局部精修",
      },
      {
        id: "deliver",
        numeral: "04",
        title: "自动逐帧质检，高清成片、模板与 MCP 随时带走",
        description:
          "交付前自动核验破图、遮挡、竖屏安全区与广播级响度，一键下载 1080p MP4 直接发布，也能一键沉淀为同款换料模板，或通过 Remote MCP 让其他智能体调用这套能力。",
        linkLabel: "开始第一支片",
      },
    ],
  },
  faq: {
    eyebrow: "常见问题",
    title: "你可能还想知道。",
    subtitle: "几句实在话，讲清 Rookie 的底层优势、怎么用以及如何接入。",
    items: [
      {
        id: "vs-agents",
        question: "这和用通用 AI 写代码、给传统剪辑软件接插件，或者 AI 文生视频有什么区别？",
        answer:
          "今天的通用 AI 写脚本、调 FFmpeg 或连传统软件确实能出片，但在真实商业制作里容易撞上三道墙：① 异构脚本临时拼装难统一管理实拍、抠像、跟踪、3D 动效、电影光学与广播混音，而传统剪辑软件原本是为人手拖鼠标设计的 GUI 工具；② 靠文字反复改代码容易状态漂移且重算耗时；③ 本地环境门槛高、成片难复刻。Rookie 是一位手握「专为 AI 打造的云端合成引擎」的专业 AI 视频剪辑师——没有复杂剪辑工作台、无需任何手动剪辑操作，实时预览与导出像素一致，支持画面框选按幕热改与不可变版本 v1/v2，开箱即用且支持同款模板一键复刻。",
      },
      {
        id: "mcp",
        question: "能通过 MCP 或 API 接入我自己的 AI Agent（如 WorkBuddy、Cursor、Claude）吗？",
        answer:
          "支持。Rookie 既是零时间线、纯对话的专业 AI 视频剪辑师，更通过 Remote MCP 把这套「专为 AI 而生的专业视频引擎能力」开放给其他智能体。登录后在设置页生成 API Key，复制一段 Streamable HTTP MCP 配置，就能让 WorkBuddy、Cursor、Claude Desktop 等宿主直接获得空间合成、抠像跟踪、按幕热改与 1080p 成片交付能力。",
      },
      {
        id: "experience",
        question: "不懂剪辑、调色或动效软件，也能做出电影和发布会级效果吗？",
        answer:
          "可以。Rookie 根本没有让人头疼的轨道和剪辑工作台，全程只需发素材、用大白话说想法——比如「人物抠出来叠数据动画、0:08 慢放压在鼓点上，再给高光加一点暖胶片光晕」。开工前 Rookie 会先给完整分幕表请你确认，抠像、跟踪、动态视觉、胶片光学与混音全部在幕后自动完成。",
      },
      {
        id: "material",
        question: "手头只有链接、文字、零散照片，或者想直接套模板可以吗？",
        answer:
          "都可以。有实拍、录屏、图片或文稿可以直接上传，做产品片直接贴官网链接即可自动采集品牌色与界面；也可以在 Discover 里选中喜欢的模板，换上自己的照片和文案一键复刻，缺镜头时还能在对话卡片里随时补传或调用免版权实拍图库与原生代码视觉补齐。",
      },
      {
        id: "revision",
        question: "成片里只有一处不满意，改起来会不会把别的镜头搞乱？",
        answer:
          "不会。你可以在预览画面上直接框选目标区域或指出具体秒数，只调整那一幕的文字、抠像背景、光晕或节奏。底层采用画面按幕缓存与音频独立缓存，其余镜头与音轨保持原样，历史版本 v1 / v2 完整留档，随时可以对比或回退。",
      },
      {
        id: "pricing",
        question: "什么时候会消耗积分？怎么下载成片？",
        answer:
          "聊想法、对分幕方案和讨论修改意见都免费；实际生成媒体或执行渲染时才按用量消耗积分，动手前会明确展示预估。内测期间按需充值、无需订阅。质检通过后，在对话或右侧审片卡里一键即可下载 1080p MP4。",
      },
    ],
  },
  closing: {
    lineMuted: "别再耗在复杂时间轴里",
    lineStrong: "把剪辑全部交给 Rookie",
    primaryCta: "开始创作",
    secondaryCta: "看真实成片",
  },
}

const EN_COPY: LandingKeptCopy = {
  nav: {
    showcase: "Demo",
    films: "Films",
    crew: "Crew",
    capabilities: "Capabilities",
    workflow: "Workflow",
    mcp: "MCP",
    faq: "FAQ",
    login: "Log in",
    cta: "Get started",
    menu: "Open navigation menu",
    closeMenu: "Close navigation menu",
  },
  hero: {
    title: "Meet Rookie, your autonomous AI video editor",
    subtitle:
      "No timelines, no editing workbench, zero manual cuts. Powered under the hood by a professional compositing engine built natively for AI—automatically uniting 60fps cinema motion graphics, zero-credit subject & object matting, 3D motion-tracked corner-pinning, kinetic track mattes & beat montages, film optics, and 10ms broadcast sound; with box-select scene hot-patching, 1-click template remixes, and Remote MCP to bring this engine to every other AI agent.",
    primaryCta: "Get started",
    secondaryCta: "Watch films",
    promoTag: "Product Film · 60fps",
    promoTitle: "Meet Rookie in 60s",
    promoSubtitle: "Autonomous AI video editor across every format",
    promoVideoUrl: `${DEMO_BASE}/product-promo-shaders-launch-91511e9c.mp4`,
    promoPosterUrl: `${DEMO_BASE}/product-promo-shaders-launch-poster-021b009f.webp`,
    promoClose: "Close video preview",
  },
  films: {
    eyebrow: "Made with Rookie · Synced live with Discover",
    title: "Real cuts, directed in chat.",
    subtitle:
      "Product launches, interactive site demos, 9:16 pop-out talking heads, 3D typography, beat-locked travel montages, and remixable templates. Click any film to watch with sound.",
    pauseMarquee: "Pause reel",
    playMarquee: "Resume reel",
    watchFilm: "Watch film",
    makeSimilar: "Use prompt",
    useTemplate: "Use template",
    promptLabel: "Starting direction",
    closeLightbox: "Close preview",
    items: [
      {
        id: "product-promo-starbucks-holiday",
        slug: "product-promo-starbucks-holiday",
        category: "Brand Film",
        title: "Starbucks — Holiday Brand Film",
        prompt:
          "Make a 30-second cinematic brand film with seasonal atmosphere shots, brand-color split cards, and a slow-motion closing hero shot.",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-starbucks-holiday-fdb8bb7c.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-starbucks-holiday-poster-c6d3ddc4.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "ads-creator-kova-one-ad",
        slug: "ads-creator-kova-one-ad",
        category: "9:16 Performance Ad",
        title: "KOVA ONE — Minimalist ANC Headphones Ad",
        prompt:
          "Cut product clips into a 25-second 9:16 performance ad with an ambient L-cut hook, full-screen code spec proof, commercial VO, and clear CTA.",
        aspect: "9:16",
        videoUrl: `${DEMO_BASE}/ads-creator-kova-one-ad-96341262.mp4`,
        posterUrl: `${DEMO_BASE}/ads-creator-kova-one-ad-poster-58fa4dbb.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "product-promo-nothing-brand",
        slug: "product-promo-nothing-brand",
        category: "Hardware Brand Film",
        title: "Nothing — Remember When Tech Was Fun?",
        prompt:
          "Make a 30-second black-studio hardware film combining real product plates, procedural dot-matrix typography, and crisp industrial SFX.",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-nothing-brand-21d50af8.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-nothing-brand-poster-8c8028a3.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "product-promo-polymarket-walkthrough",
        slug: "product-promo-polymarket-walkthrough",
        category: "Live Data Platform",
        title: "Polymarket — Every Future Has a Price",
        prompt:
          "Make a 30-second live data & UI showcase film interleaving website captures with Swiss kinetic type walls, animated probability dials, and UI clicks.",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-polymarket-walkthrough-5923e40c.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-polymarket-walkthrough-poster-18d2ec16.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "visual-craft-3d-type-sculpture",
        slug: "visual-craft-3d-type-sculpture",
        category: "3D Motion Design",
        title: "3D Kinetic Typography — Spatial Sculpture",
        prompt:
          "Make a 16-second 60fps 3D kinetic typography showreel with rotating cylinders, polarity-inverting ribbons, and a zoom-through letter tunnel.",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/visual-craft-3d-type-sculpture-5f00a224.mp4`,
        posterUrl: `${DEMO_BASE}/visual-craft-3d-type-sculpture-poster-5d515b94.webp`,
        galleryItemId: "text-animation",
      },
      {
        id: "product-promo-stripe-demo",
        slug: "product-promo-stripe-demo",
        category: "Interactive UI Demo",
        title: "Stripe — Financial Infrastructure Demo",
        prompt:
          "Make a 30-second interactive UI & data demo featuring pixel-sharp rebuilt checkout flows, live revenue charts, and cross-border flow arcs.",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-stripe-demo-65b14620.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-stripe-demo-poster-a9296064.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "product-promo-airbnb-brand",
        slug: "product-promo-airbnb-brand",
        category: "Zero-Footage Motion",
        title: "Airbnb — For Every Kind of Trip",
        prompt:
          "Make a 30-second pure-motion brand film with zero stock footage, pixel-sharp UI rebuilds, door-split transitions, and a 3D dot globe.",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-airbnb-brand-b9c5b0c8.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-airbnb-brand-poster-1406b6cd.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "ads-creator-fortitude-talking-head",
        slug: "ads-creator-fortitude-talking-head",
        category: "9:16 Cutout Talking-Head",
        title: "Mental Fortitude — Visual Talking-Head",
        prompt:
          "Edit raw talking-head video into a 9:16 editorial cut with smart pop-out subject cutout, full-screen code B-roll cutaways, and crisp voice pacing.",
        aspect: "9:16",
        videoUrl: `${DEMO_BASE}/ads-creator-fortitude-talking-head-8a7ef2e2.mp4`,
        posterUrl: `${DEMO_BASE}/ads-creator-fortitude-talking-head-poster-688cd343.webp`,
        galleryItemId: "talking-head",
      },
      {
        id: "vlog-discover-uk-montage",
        slug: "vlog-discover-uk-montage",
        category: "Travel Montage",
        title: "Discover the United Kingdom — Travel Montage",
        prompt:
          "Turn travel photos into an 18-second high-energy beat montage with rapid beat bursts, diagonal split screens, and a cutout subject end card.",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/vlog-discover-uk-montage-a03fdd9f.mp4`,
        posterUrl: `${DEMO_BASE}/vlog-discover-uk-montage-poster-2b24c640.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "product-promo-shaders-launch",
        slug: "product-promo-shaders-launch",
        category: "Product Launch",
        title: "Shaders — Where Agents Ship Magic",
        prompt:
          "Make a 30-second product launch film combining procedural particle shader art, real desktop captures, split-screen code, and beat-synced SFX.",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-shaders-launch-91511e9c.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-shaders-launch-poster-021b009f.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "visual-craft-kinetic-type-showreel",
        slug: "visual-craft-kinetic-type-showreel",
        category: "Kinetic Type",
        title: "Pure Kinetic Typography — Showreel",
        prompt:
          "Make a 15-second 60fps pure kinetic typography showreel with beat-locked word swaps, rigid-body collisions, and zoom-through letter cuts.",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/visual-craft-kinetic-type-showreel-3cbf60f2.mp4`,
        posterUrl: `${DEMO_BASE}/visual-craft-kinetic-type-showreel-poster-b0317406.webp`,
        galleryItemId: "text-animation",
      },
      {
        id: "holiday-2026-story-journal",
        slug: "holiday-2026-story-journal",
        category: "Collage Template",
        title: "Our 2026 Holiday Zine — Tactile Collage",
        prompt:
          "Turn your 2026 photos into a 16:9 tactile collage zine with warm archival paper, 3D angled photo spreads, handwritten notes, and a glowing finale.",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/holiday-2026-story-journal-2db871de.mp4`,
        posterUrl: `${DEMO_BASE}/holiday-2026-story-journal-poster-d982eda3.webp`,
        galleryItemId: "product-promo",
      },
    ],
  },
  crew: {
    titleLead: "Meet Rookie’s crew.",
    titleMuted: "Directing, spatial compositing, film grading, mixing, and QA—orchestrated in one chat.",
    primaryCta: "Get started",
    secondaryCta: "Watch films",
    roles: [
      {
        id: "director",
        title: "Director",
        description:
          "Reads your footage, docs, and links, then presents a clear scene-by-scene blueprint for approval before cutting a single frame.",
      },
      {
        id: "compositor",
        title: "Spatial & Motion Compositor",
        description:
          "Automatically fuses live footage, website captures, zero-credit subject & object matting, 3D corner-pin tracking, and 60fps 3D/data visuals behind the scenes.",
      },
      {
        id: "keyframes",
        title: "Rhythm & Montage Editor",
        description:
          "Locks cuts to 10ms music onsets and vocal breaths—driving rapid burst montages, custom speed ramps, reverse curves, and directional whip pans.",
      },
      {
        id: "typography",
        title: "Colorist & Typographer",
        description:
          "Pairs film split-toning, true highlight halation, tactile paper grain, and localized light masks with kinetic type and legible captions—never stiff slides.",
      },
      {
        id: "sound",
        title: "Sound & Foley Designer",
        description:
          "Balances voice, music, custom-synthesized SFX, and ambient foley on 4 buses with natural J/L-cut overlaps and automatic music ducking.",
      },
      {
        id: "qa",
        title: "QA Reviewer",
        description:
          "Flags broken web captures automatically and inspects rendered frames for matte edges, occlusions, caption contrast, vertical safe zones, and loudness.",
      },
    ],
  },
  bento: {
    title: "Zero timeline, zero manual editing—powered by a compositing engine built for AI",
    cards: [
      {
        id: "compositing",
        title: "Unified auto-compositing: 60fps visuals, matting & 3D tracking",
        description:
          "Powered under the hood by a frame-deterministic compositing engine where live preview matches export pixel-for-pixel—automatically fusing footage, smart subject/object cutouts, 3D corner-pin tracking, track mattes, and 3D/data graphics.",
      },
      {
        id: "audio-mix",
        title: "10ms beat & word precision, automatic broadcast sound mix",
        description:
          "Measures music onsets, pauses, and word timestamps automatically—balancing voice, music, custom SFX, and ambient foley with J/L-cuts and auto-ducking to broadcast loudness.",
      },
      {
        id: "qa-review",
        title: "Approve the storyboard first, verify every frame before export",
        description:
          "Confirm the scene plan upfront, drop missing clips inline, and audition music or voices before rendering. Pre-export QA catches broken captures, contrast issues, and vertical safe-zone collisions.",
      },
      {
        id: "revision",
        title: "Box-select on screen, hot-patch one scene & keep v1 / v2",
        description:
          "No editing panels required—draw a box directly on the live preview to target an object or call out a timestamp. Scene-level caching updates only that scene in seconds while other cuts, audio, and earlier versions stay pinned.",
      },
      {
        id: "mentions-cloud",
        title: "1-click templates & Remote MCP to power every other AI agent",
        description:
          "Pull saved library assets and brand kits across projects with @ mentions, turn favorite cuts into swap-and-ship templates, and expose this AI-native video engine via Remote MCP so WorkBuddy, Cursor, and Claude gain pro editing capabilities too.",
      },
    ],
  },
  workflow: {
    titleLead: "No timelines, no manual cuts—",
    titleMuted: "just conversation while Rookie handles the craft.",
    steps: [
      {
        id: "ingest",
        numeral: "01",
        title: "Understand your material & approve the storyboard first",
        description:
          "Drop in footage, photos, docs, or a website URL—or start from a remixable template. Rookie inspects quality, extracts brand colors and music onsets, and aligns on a full scene plan with inline uploads and audio auditions before building.",
        linkLabel: "Start with your material",
      },
      {
        id: "compose",
        numeral: "02",
        title: "Automatic compositing: footage, matting, 60fps visuals, optics & sound",
        description:
          "Once approved, you never touch a single track—Rookie automatically orchestrates live captures, smart cutouts, motion tracking, 60fps visuals, film optics, and broadcast audio behind the scenes for real cinematic momentum.",
        linkLabel: "Start a chat",
      },
      {
        id: "refine",
        numeral: "03",
        title: "Box-select on screen and hot-patch a single scene in seconds",
        description:
          "Highlight any title, subject, or timestamp directly on the live preview and describe the tweak. Scene-level incremental caching re-renders only that moment while leaving other scenes, audio, and v1 intact.",
        linkLabel: "Try targeted revision",
      },
      {
        id: "deliver",
        numeral: "04",
        title: "Pass frame-by-frame QA—ship MP4, templates, or via MCP",
        description:
          "Automated review checks broken frames, safe margins, caption readability, and loudness before exporting a crisp 1080p MP4—ready to publish, reuse as a template, or power external agents via Remote MCP.",
        linkLabel: "Create your first cut",
      },
    ],
  },
  faq: {
    eyebrow: "FAQ",
    title: "Short answers.",
    subtitle: "How Rookie works, why its underlying engine matters, and how to connect.",
    items: [
      {
        id: "vs-agents",
        question:
          "How is Rookie different from coding video with a general AI agent, NLE plugins, or text-to-video?",
        answer:
          "General agents writing scripts or driving traditional editors via plugins can already produce impressive clips—yet real commercial editing hits three bottlenecks: stitching disparate scripts breaks down when footage, matting, 3D tracking, code graphics, film optics, and broadcast sound must interact; traditional NLEs were built for human mice rather than headless cloud AI; and iterating by editing raw code drifts over long sessions and often forces full re-renders. Rookie is a zero-timeline AI video editing agent powered under the hood by a compositing engine engineered natively for AI—so live preview matches export pixel-for-pixel, you box-select objects on screen to hot-patch a single scene with immutable v1/v2 versions, and you never touch an editing workbench.",
      },
      {
        id: "mcp",
        question:
          "Can I connect Rookie to my own AI agent (WorkBuddy, Cursor, Claude) via MCP or API?",
        answer:
          "Yes. Rookie is both a zero-timeline conversational AI video editor and an open Remote MCP server—bringing the same AI-native professional video engine to every other agent. Generate an API key in Settings and paste the Streamable HTTP MCP config into WorkBuddy, Cursor, Claude Desktop, or any MCP host so your agent can edit, composite, review, and export 1080p films natively.",
      },
      {
        id: "experience",
        question: "Do I need to know editing, color grading, or motion software?",
        answer:
          "No. Rookie has no complex timeline or editing workbench to learn—just drop your footage into chat and describe the feel in plain language. Rookie aligns on the scene blueprint first, then handles matting, tracking, optics, motion, and sound automatically behind the scenes.",
      },
      {
        id: "material",
        question: "Can I start with just a link, photos, rough clips, or a template?",
        answer:
          "Yes. Upload footage, screen recordings, photos, or docs, or paste a website URL to capture brand colors and real UI. You can also start from any Discover template and swap in your own photos and copy in one pass—adding missing clips inline or letting Rookie fill gaps with licensed stock and 60fps code visuals.",
      },
      {
        id: "revision",
        question: "If I change just one moment, will it break the rest of the video?",
        answer:
          "No. Box-select a region on the live preview or call out a timestamp to adjust captions, matting backgrounds, film glow, or timing. Scene-level and audio-level caching re-renders only the affected scene in seconds while every other scene and earlier version (v1 / v2) remain untouched.",
      },
      {
        id: "pricing",
        question: "When do I use credits, and how do I download finished films?",
        answer:
          "Planning, reviewing storyboards, and discussing edits are free. Rendering or media generation uses credits with an upfront estimate before you run. During beta, top up pay-as-you-go with no subscription, and download verified 1080p MP4s straight from chat or the review pane.",
      },
    ],
  },
  closing: {
    lineMuted: "Stop wrestling with tracks.",
    lineStrong: "Cut it all with Rookie.",
    primaryCta: "Get started",
    secondaryCta: "Watch films",
  },
}

export function getLandingV2Copy(locale: Locale): LandingKeptCopy {
  return locale === "zh" ? ZH_COPY : EN_COPY
}

export function useLandingV2Copy(): { copy: LandingKeptCopy; locale: Locale } {
  const { i18n } = useTranslation()
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? "en").toLowerCase().startsWith("zh")
  return {
    copy: isZh ? ZH_COPY : EN_COPY,
    locale: isZh ? "zh" : "en",
  }
}
