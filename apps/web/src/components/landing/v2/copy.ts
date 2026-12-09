import { useTranslation } from "react-i18next"

import type { LandingGalleryItem } from "../content"

export type Locale = "zh" | "en"

export interface ShowcaseFilm {
  id: string
  category: string
  title: string
  prompt: string
  aspect: "16:9" | "9:16" | "1:1"
  videoUrl: string
  posterUrl?: string
  galleryItemId: LandingGalleryItem["id"]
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
  }
  films: {
    eyebrow: string
    title: string
    subtitle: string
    pauseMarquee: string
    playMarquee: string
    watchFilm: string
    makeSimilar: string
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
    showcase: "工作台",
    films: "成片",
    crew: "幕后班底",
    capabilities: "核心能力",
    workflow: "工作流",
    faq: "常见问题",
    login: "登录",
    cta: "开始创作",
    menu: "打开导航菜单",
    closeMenu: "关闭导航菜单",
  },
  hero: {
    title: "认识 Rookie，你的全自动 AI 视频剪辑师",
    subtitle:
      "电影胶片光学、大字镂空遮罩、代码级动态视觉、丝滑变速与四轨混音——集剪辑、调色与动态设计于一段对话，持续精修直到直接发布。",
    primaryCta: "开始创作",
    secondaryCta: "看真实成片",
    promoTag: "剪辑 · 光学 · 动态设计",
    promoTitle: "认识 Rookie 幕后班底",
    promoSubtitle: "导演、动态视觉、胶片调色、混音与审片协同出片",
  },
  films: {
    eyebrow: "真实成片",
    title: "看看 Rookie 剪出来的片子。",
    subtitle:
      "每一支都由对话完成分镜、合成动效与混音。点开听原声，喜欢哪支可以直接用同款提示词开剪。",
    pauseMarquee: "暂停滚动",
    playMarquee: "继续滚动",
    watchFilm: "播放成片",
    makeSimilar: "使用提示词",
    promptLabel: "示例创作方向",
    closeLightbox: "关闭预览",
    items: [
      {
        id: "pulseflow-launch",
        category: "极简 App 发布",
        title: "PulseFlow 极简 App 上线宣传片",
        prompt:
          "帮我做一支 20 秒的个人效率工具 App 上线宣传片，名字叫 PulseFlow，主打极速日程与深度专注，高级极简风格，直接帮我做完导出。",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-pulseflow-launch-76d890b3.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-pulseflow-launch-poster-cbda11db.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "shaders-launch",
        category: "节奏新品发布",
        title: "Shaders 节奏新品发布大片",
        prompt:
          "为产品官网做一支 30 秒高能节奏新品发布片：无旁白、真鼓电贝斯踩拍、官网实采与代码动效 B-roll 交替、蒙版画中画与甩镜转场、大字逐词弹跳。",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-shaders-launch-d6525251.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-shaders-launch-poster-d6475ac8.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "polymarket-walkthrough",
        category: "数据平台演示",
        title: "Polymarket 极简数据平台宣传片",
        prompt:
          "做一支 30 秒极简卡点产品亮点宣传片：极简科技律动与清脆 UI 音效、实时概率曲线与深度盘口代码动效、圆形聚光蒙版与利落大字卡点。",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-polymarket-walkthrough-4fbde4d9.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-polymarket-walkthrough-poster-2b3c6f62.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "sojourn-japan",
        category: "胶片旅拍",
        title: "日本胶片旅拍 · Sojourn in Japan",
        prompt:
          "把实拍素材剪成一支胶片旅拍 Vlog：开场三连快切叠片名、局部慢放、居中圆角竖屏画中画叠加行进画面，套用富士日系胶片调色与柔光收尾。",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/vlog-sojourn-japan-61b2f97d.mp4`,
        posterUrl: `${DEMO_BASE}/vlog-sojourn-japan-poster-603d7b8a.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "sky-blue-explainer",
        category: "手绘科普",
        title: "为什么天空是蓝色的？",
        prompt:
          "用暖白纸面连续手绘图解讲透一个科学原理，配手写标注、英文旁白与逐词高亮字幕，30 秒紧凑因果链。",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/explainers-sky-blue-7ef963ec.mp4`,
        posterUrl: `${DEMO_BASE}/explainers-sky-blue-poster-448ec718.webp`,
        galleryItemId: "knowledge-explainer",
      },
      {
        id: "swiss-dynamic-grid",
        category: "视觉设计",
        title: "瑞士动态网格",
        prompt:
          "用实拍镜头做暖白纸面 3×3 细线红点网格随鼓点呼吸缩放，中段切入模糊满屏底片叠中央清晰视口与磨砂条。",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/visual-craft-swiss-grid-f59bdd6e.mp4`,
        posterUrl: `${DEMO_BASE}/visual-craft-swiss-grid-poster-0e278bcd.webp`,
        galleryItemId: "text-animation",
      },
      {
        id: "kaggle-editorial",
        category: "暖纸社论",
        title: "方版社论风官网宣传",
        prompt:
          "用暖纸色 1:1 方幅与社论网格做一支官网宣传片，无旁白，让大标题与界面细节跟随鼓点切换。",
        aspect: "1:1",
        videoUrl: `${DEMO_BASE}/product-promo-kaggle-editorial-af15201f.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-kaggle-editorial-poster-557219ed.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "legitevi-brand-promo",
        category: "品牌宣传片",
        title: "LegitEvi 品牌宣传片",
        prompt: "给 https://www.legitevi.com/en 做一部暗黑发布会质感的品牌宣传片。",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-legitevi-49082075.mp4`,
        posterUrl: "/gallery/showcase/product-promo.webp",
        galleryItemId: "product-promo",
      },
      {
        id: "oxvalue-swiss",
        category: "瑞士极简演示",
        title: "OxValue 瑞士极简风产品演示",
        prompt:
          "用瑞士纸面极简排版与克制留白节奏，每一拍聚焦一个核心产品界面细节，做一支清晰有说服力的演示片。",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-oxvalue-swiss-f2bc2a31.mp4`,
        posterUrl: "/gallery/showcase/oxvalue-swiss.webp",
        galleryItemId: "product-promo",
      },
    ],
  },
  crew: {
    titleLead: "认识 Rookie 幕后班底。",
    titleMuted: "剪辑、动态视觉、电影调色与混音，全在一段对话里完成。",
    primaryCta: "开始创作",
    secondaryCta: "看真实成片",
    roles: [
      {
        id: "director",
        title: "导演",
        description:
          "读懂你的素材、文稿与官网链接，先把开场钩子、叙事结构与自然声画错切（J/L-Cut）的节奏定稳。",
      },
      {
        id: "compositor",
        title: "动态视觉与合成师",
        description:
          "把实拍素材与代码级动态图形、着色器视觉、跨层大字遮罩和画中画混编在同一条时间线上，直接做出发布会级画面。",
      },
      {
        id: "keyframes",
        title: "精剪与节奏师",
        description:
          "用非线性变速曲线、方向性动态模糊甩镜与丝滑关键帧驱动每一个切点，把动作高潮刚好压在鼓点上。",
      },
      {
        id: "typography",
        title: "胶片调色与排版师",
        description:
          "结合三段式电影色彩分离、红橙光晕、局部光影调整层与动态排版字幕，每一帧都有电影空气感且清晰好读。",
      },
      {
        id: "sound",
        title: "声音与混音师",
        description:
          "独立编排人声、配乐、踩点音效与环境拟音，配合平滑跨切淡变与人声自动闪避，成片响度平稳饱满。",
      },
      {
        id: "qa",
        title: "审片质检员",
        description:
          "自动体检网页录屏破图，并在交付前逐帧巡检遮罩边缘、字幕对比度、安全区与音量电平，先把穿帮修干净。",
      },
    ],
  },
  bento: {
    title: "剪辑、电影光学与动态设计，现在一句话就行",
    cards: [
      {
        id: "compositing",
        title: "代码级动态视觉、跨层遮罩与变速曲线",
        description:
          "实拍视频与代码生成的动态视觉、大字镂空遮罩、画中画及自定义缓动曲线同轨混编——把后期工作室的看家手法搬进对话。",
      },
      {
        id: "audio-mix",
        title: "四轨精混、声画错切与自动闪避",
        description:
          "人声、配乐、音效与拟音四条总线独立控制，原生支持 J/L-Cut 声画错切与鼓点踩点，导出即达播出级响度。",
      },
      {
        id: "qa-review",
        title: "素材自动体检，交付前逐帧审片",
        description:
          "采集网页自动排查破图与缺帧，导出前逐帧复核遮罩边缘、亮底字幕可读性与音画同步，把瑕疵拦在交付之前。",
      },
      {
        id: "revision",
        title: "指哪改哪，保留每一版不可变成片",
        description:
          "直接说出时间点或框选画面调整胶片光晕、变速曲线或遮罩细节，只重算指定一处，v1 与 v2 随时对照回放。",
      },
      {
        id: "mentions-cloud",
        title: "用 @ 调取素材、官网与品牌，后台出片",
        description:
          "在对话里用 @ 直接调用素材库、官网画面、专属字体与音色，多个剪辑任务云端并行渲染，关掉页面照常完成。",
      },
    ],
  },
  workflow: {
    titleLead: "从零散素材到电影级成片，",
    titleMuted: "Rookie 把剪辑、调色与动效一次接过去。",
    steps: [
      {
        id: "ingest",
        numeral: "01",
        title: "读懂素材、网页与节奏目标",
        description:
          "上传实拍、录屏、图片、文稿或贴入官网链接。Rookie 先做素材体检，提炼核心卖点、品牌配色与人声鼓点，把全片结构理顺。",
        linkLabel: "丢入素材试试",
      },
      {
        id: "compose",
        numeral: "02",
        title: "同轨编排实拍、代码视觉、光学与四轨声音",
        description:
          "跨层大字遮罩、代码级动效视觉、胶片光晕调整层、变速曲线与四轨混音一次排布到位，快速拿出高完成度初剪。",
        linkLabel: "进入工作台",
      },
      {
        id: "refine",
        numeral: "03",
        title: "在对话里逐帧精修",
        description:
          "看完初剪，直接说「0:08 叠一层暖胶片光晕」或「把这一段慢放刚好压在鼓点上」。Rookie 只改你指的那一处，旧版本完整留存。",
        linkLabel: "体验局部精修",
      },
      {
        id: "deliver",
        numeral: "04",
        title: "自动质检，高清 MP4 直接发布",
        description:
          "导出前自动复核画幅安全区、字幕清晰度与四轨响度，确认达标后一键下载 1080p MP4 带走发布。",
        linkLabel: "开始第一支片",
      },
    ],
  },
  faq: {
    eyebrow: "常见问题",
    title: "你可能还想知道。",
    subtitle: "几句实在话，说明 Rookie 现在能做什么、怎么用。",
    items: [
      {
        id: "experience",
        question: "不懂剪辑、调色或动效软件，也能做出电影和发布会级效果吗？",
        answer:
          "可以。把素材发到对话里，用大白话说想要的感觉——比如「大字镂空透出实拍画面、0:08 慢放压在鼓点上，再给高光加一点暖胶片光晕」。遮罩、动态视觉、胶片调色与四轨混音由 Rookie 自动编排。",
      },
      {
        id: "material",
        question: "手头只有链接、文字或零散片段，可以开始吗？",
        answer:
          "可以。有现成视频、录屏、图片或文稿可以直接上传，做产品片也可以直接贴官网链接；只有一个想法也没关系，Rookie 会先和你对齐结构，并用代码级动态视觉与画面设计补齐表现力。",
      },
      {
        id: "revision",
        question: "成片里只有一处不满意，可以单独改吗？",
        answer:
          "可以在同一段对话里指出具体时间点或框选画面，比如「第 5 秒加一点胶片光晕，白底字幕加深色托底」或「把这一段慢放推镜拉长一秒」。其他镜头节奏保持不动，旧版本也会完整保留。",
      },
      {
        id: "pricing",
        question: "什么时候会消耗积分？",
        answer:
          "聊想法、讨论分镜和修改意见都免费。生成视频或需要重新渲染的修改才会消耗积分，动手前能先看到费用预估。内测期间按需充值，无需订阅。",
      },
      {
        id: "download",
        question: "做好后，怎么下载成片？",
        answer:
          "在对话或右侧审片卡里预览通过后，点击下载即可保存为高清 1080p MP4 直接发布。",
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
    showcase: "Studio",
    films: "Films",
    crew: "Crew",
    capabilities: "Capabilities",
    workflow: "Workflow",
    faq: "FAQ",
    login: "Log in",
    cta: "Get started",
    menu: "Open navigation menu",
    closeMenu: "Close navigation menu",
  },
  hero: {
    title: "Meet Rookie, your autonomous AI video editor",
    subtitle:
      "Film-grade optics, layered track mattes, code-driven motion visuals, speed ramps, and 4-bus sound—Rookie unites editing, grading, and motion design in one chat until the cut is ready to ship.",
    primaryCta: "Get started",
    secondaryCta: "Watch films",
    promoTag: "Edit · Grade · Motion",
    promoTitle: "Meet Rookie’s crew",
    promoSubtitle: "Directing, motion visuals, film optics, sound & QA in one chat",
  },
  films: {
    eyebrow: "Made with Rookie",
    title: "Real cuts, directed in chat.",
    subtitle:
      "Click any film to watch with sound—and reuse its pacing with your own footage or script.",
    pauseMarquee: "Pause reel",
    playMarquee: "Resume reel",
    watchFilm: "Watch film",
    makeSimilar: "Use prompt",
    promptLabel: "Starting direction",
    closeLightbox: "Close preview",
    items: [
      {
        id: "pulseflow-launch",
        category: "Minimal App Launch",
        title: "PulseFlow — Minimal App Launch",
        prompt:
          "Make a 20-second launch promo film for a personal productivity app called PulseFlow, highlighting fast scheduling and deep focus in a sleek minimalist style—finish and export it directly.",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-pulseflow-launch-76d890b3.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-pulseflow-launch-poster-cbda11db.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "shaders-launch",
        category: "Beat-Driven Launch",
        title: "Shaders — Beat-Driven Launch",
        prompt:
          "Make a 30-second beat-driven product launch film with zero voiceover, live-band beat cuts, alternating live site captures and code-authored shader motion B-roll, masked PiP, whip-pan transitions, and kinetic type.",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-shaders-launch-d6525251.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-shaders-launch-poster-d6475ac8.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "polymarket-walkthrough",
        category: "Data Platform Promo",
        title: "Polymarket — Live Data Platform",
        prompt:
          "Make a 30-second sleek promo walkthrough cut to a minimal tech groove with crisp UI clicks, alternating animated probability curves, order-book ladders, circular spotlight masks, and sharp editorial typography.",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-polymarket-walkthrough-4fbde4d9.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-polymarket-walkthrough-poster-2b3c6f62.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "sojourn-japan",
        category: "Film Travel Vlog",
        title: "Sojourn in Japan",
        prompt:
          "Cut my travel clips into a film vlog with fast opening cuts, slow-mo scenic bridge, centered rounded vertical inset, and Fuji film grade with soft bloom.",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/vlog-sojourn-japan-61b2f97d.mp4`,
        posterUrl: `${DEMO_BASE}/vlog-sojourn-japan-poster-603d7b8a.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "sky-blue-explainer",
        category: "Hand-Drawn Science",
        title: "Why Is the Sky Blue?",
        prompt:
          "Walk through a single causal chain on warm paper—hand-drawn diagrams, handwritten labels, crisp voiceover, and word-by-word highlighted captions in a tight 30-second explainer.",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/explainers-sky-blue-7ef963ec.mp4`,
        posterUrl: `${DEMO_BASE}/explainers-sky-blue-poster-448ec718.webp`,
        galleryItemId: "knowledge-explainer",
      },
      {
        id: "swiss-dynamic-grid",
        category: "Visual Craft",
        title: "Swiss Dynamic Grid",
        prompt:
          "Frame my footage inside a warm paper 3x3 hairline grid with red accent dots that breathe on the beat, then cut to a blurred full-bleed backdrop with a crisp center viewport and frosted bar.",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/visual-craft-swiss-grid-f59bdd6e.mp4`,
        posterUrl: `${DEMO_BASE}/visual-craft-swiss-grid-poster-0e278bcd.webp`,
        galleryItemId: "text-animation",
      },
      {
        id: "kaggle-editorial",
        category: "Warm Editorial",
        title: "Square Editorial Website Promo",
        prompt:
          "Use warm paper, an editorial grid, and 1:1 square framing—cut bold headlines and site highlights directly to the music without narration.",
        aspect: "1:1",
        videoUrl: `${DEMO_BASE}/product-promo-kaggle-editorial-af15201f.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-kaggle-editorial-poster-557219ed.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "legitevi-brand-promo",
        category: "Brand Film",
        title: "LegitEvi Brand Promo",
        prompt: "Make a dark keynote-style brand promo film for https://www.legitevi.com/en.",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-legitevi-49082075.mp4`,
        posterUrl: "/gallery/showcase/product-promo.webp",
        galleryItemId: "product-promo",
      },
      {
        id: "oxvalue-swiss",
        category: "Swiss Walkthrough",
        title: "OxValue — Swiss Minimalist Walkthrough",
        prompt:
          "Use a Swiss grid, generous paper margins, and calm pacing—focusing on one product screen detail per beat.",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-oxvalue-swiss-f2bc2a31.mp4`,
        posterUrl: "/gallery/showcase/oxvalue-swiss.webp",
        galleryItemId: "product-promo",
      },
    ],
  },
  crew: {
    titleLead: "Meet Rookie’s crew.",
    titleMuted: "Edit, animate, grade, and mix in one chat.",
    primaryCta: "Get started",
    secondaryCta: "Watch films",
    roles: [
      {
        id: "director",
        title: "Director",
        description:
          "Turns raw footage, scripts, and product links into a sharp opening hook, scene arc, and natural J/L-cut pacing before cutting a frame.",
      },
      {
        id: "compositor",
        title: "Motion & Visual Coder",
        description:
          "Composites live footage with code-driven motion graphics, shaders, text-reveal track mattes, and picture-in-picture splits on the same timeline.",
      },
      {
        id: "keyframes",
        title: "Rhythm & Speed Editor",
        description:
          "Drives beat-locked cuts, custom speed ramps, directional motion-blur whip pans, and eased keyframe curves—delivering real editorial flow.",
      },
      {
        id: "typography",
        title: "Colorist & Typographer",
        description:
          "Pairs split-toned film grades, halation glow, and localized light masks with layered titles and crisp captions that stay legible on every frame.",
      },
      {
        id: "sound",
        title: "Sound & Mix Designer",
        description:
          "Mixes voice, music, beat-synced SFX, and ambient foley on 4 separate buses—with smooth audio overlaps and automatic ducking to broadcast loudness.",
      },
      {
        id: "qa",
        title: "QA Reviewer",
        description:
          "Flags broken web captures automatically and checks rendered frames for matte edges, caption contrast, safe margins, and loudness before delivery.",
      },
    ],
  },
  bento: {
    title: "Cinema editing, film optics, and motion design—without the timeline",
    cards: [
      {
        id: "compositing",
        title: "Code-driven visuals, track mattes & speed ramps",
        description:
          "Mix live footage with code-generated motion visuals, text-reveal track mattes, picture-in-picture splits, and custom eased curves—keynote-grade craft from chat.",
      },
      {
        id: "audio-mix",
        title: "4-bus sound, J/L-cuts & auto-ducking",
        description:
          "Four independent audio layers with natural J/L-cut overlaps, beat-synced hits, and automatic music ducking—balanced to broadcast loudness out of the box.",
      },
      {
        id: "qa-review",
        title: "Capture health checks & frame-by-frame QA",
        description:
          "Catches broken web captures automatically and inspects rendered frames for matte edges, bright-scene caption contrast, and audio sync before delivery.",
      },
      {
        id: "revision",
        title: "Point-and-revise with immutable v1 / v2 cuts",
        description:
          "Call out a timestamp or region to adjust film halation, speed curves, or matte details—only that moment updates while every earlier cut stays pinned.",
      },
      {
        id: "mentions-cloud",
        title: "@ your library, links & brand kit in the cloud",
        description:
          "Pull saved clips, live website captures, fonts, and voices with @ mentions while cloud renders finish in the background.",
      },
    ],
  },
  workflow: {
    titleLead: "From raw clips to cinema-grade cut,",
    titleMuted: "Rookie handles the edit, grade, and motion.",
    steps: [
      {
        id: "ingest",
        numeral: "01",
        title: "Understand your footage, links, and pacing",
        description:
          "Drop in footage, screen recordings, images, docs, or a website URL. Rookie checks capture quality, pulls key points, brand tones, and vocal beats to map the cut.",
        linkLabel: "Start with your material",
      },
      {
        id: "compose",
        numeral: "02",
        title: "Compose footage, code visuals, film optics & sound",
        description:
          "Layered track mattes, code-driven motion scenes, film halation adjustment layers, speed ramps, and four-bus sound come together automatically in your first cut.",
        linkLabel: "Open Studio",
      },
      {
        id: "refine",
        numeral: "03",
        title: "Review and refine in chat",
        description:
          "Leave notes like “add warm halation on highlights at 0:08” or “land the speed ramp right on the downbeat.” Rookie patches just that moment while keeping v1 intact.",
        linkLabel: "Try targeted revision",
      },
      {
        id: "deliver",
        numeral: "04",
        title: "Pass QA and export ready to publish",
        description:
          "Automated frame checks verify safe margins, caption contrast, and four-bus loudness before exporting a crisp 1080p MP4 ready to publish.",
        linkLabel: "Create your first cut",
      },
    ],
  },
  faq: {
    eyebrow: "FAQ",
    title: "Short answers.",
    subtitle: "Straightforward details on what Rookie does today.",
    items: [
      {
        id: "experience",
        question: "Do I need to know editing, color grading, or motion software?",
        answer:
          "No. Drop your footage into chat and describe the feel in plain language—like “reveal the live clip through bold title type, land a slow-mo speed ramp on the beat, and warm up the film highlights.” Rookie builds the layers, optics, curves, and 4-bus mix for you.",
      },
      {
        id: "material",
        question: "Can I start with just a link, script, or rough clips?",
        answer:
          "Yes. Upload footage, screen recordings, images, or docs, or paste a website URL for a product film. If you only have an idea, Rookie structures the scenes and generates code-driven motion visuals to carry the story.",
      },
      {
        id: "revision",
        question: "Can I change just one moment without re-cutting everything?",
        answer:
          "Yes. Point to a timestamp or region in the same chat—for example, “warm up the film halation at 0:05 and add dark pills behind bright captions” or “ease the speed ramp one second slower.” The rest of the edit stays intact and prior versions remain saved.",
      },
      {
        id: "pricing",
        question: "When do I use credits?",
        answer:
          "Discussing ideas, pacing, and edits is free. Producing a video or rendering a revised cut uses credits, and you always see an estimate beforehand. During beta, you can top up as needed with no subscription.",
      },
      {
        id: "download",
        question: "How do I download my finished video?",
        answer:
          "Preview the delivered video inside the chat or review card, then click download to export it as a 1080p MP4.",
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
