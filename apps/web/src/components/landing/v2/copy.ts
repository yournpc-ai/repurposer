import { useTranslation } from "react-i18next"

import type { LandingGalleryItem } from "../content"

export type Locale = "zh" | "en"

export interface ShowcaseFilm {
  id: string
  category: string
  title: string
  prompt: string
  aspect: "16:9" | "9:16"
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
      "蒙版、抠像、画中画、关键帧与四轨混音——过去要堆满复杂轨道才做得出的专业效果，Rookie 在对话里一步到位，改到能直接发布为止。",
    primaryCta: "开始创作",
    secondaryCta: "看真实成片",
    promoTag: "复杂轨道级能力",
    promoTitle: "认识 Rookie 幕后班底",
    promoSubtitle: "导演、合成、排版、音效与审片协同出片",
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
        id: "agentveil",
        category: "产品发布",
        title: "AgentVeil 上线短片",
        prompt: "用产品录屏和简介剪一支 AgentVeil 发布片，重点展示高风险操作如何审批。",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-demo-agentveil-in-motion-420b7ffe.mp4`,
        posterUrl: "/gallery/product-demo-agentveil-in-motion-420b7ffe.jpg",
        galleryItemId: "product-promo",
      },
      {
        id: "sojourn-japan",
        category: "胶片旅拍",
        title: "Sojourn in Japan",
        prompt: "把实拍素材剪成一支胶片旅拍 Vlog：开场三连快切、局部慢放、居中竖屏画中画与富士日系胶片调色。",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/vlog-sojourn-japan-61b2f97d.mp4`,
        posterUrl: `${DEMO_BASE}/vlog-sojourn-japan-poster-603d7b8a.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "swiss-dynamic-grid",
        category: "蒙版与网格",
        title: "瑞士动态网格",
        prompt: "用实拍镜头做暖白纸面 3×3 细线红点网格，模糊满屏底片叠中央清晰视口与磨砂条。",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/visual-craft-swiss-grid-f59bdd6e.mp4`,
        posterUrl: `${DEMO_BASE}/visual-craft-swiss-grid-poster-0e278bcd.webp`,
        galleryItemId: "text-animation",
      },
      {
        id: "genesis-type",
        category: "文字动画",
        title: "Genesis 品牌节奏片",
        prompt: "把这段品牌宣言做成高对比动态文字短片，用鼓点推着文案走。",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/text-short-genesis-25aa61fa.mp4`,
        posterUrl: "/gallery/text-short-genesis-25aa61fa.jpg",
        galleryItemId: "text-animation",
      },
      {
        id: "oxvalue-evidence",
        category: "官网直采",
        title: "OxValue 产品实证",
        prompt: "根据官网链接提取核心卖点与界面画面，剪一支清晰有说服力的产品介绍。",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-oxvalue-product-evidence-e1e78348.mp4`,
        galleryItemId: "product-promo",
      },
      {
        id: "clear-rhythm",
        category: "观点短片",
        title: "清晰节拍文字表达",
        prompt: "用简洁大字和明确重音，在 15 秒内讲透一个核心观点。",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/text-short-clear-rhythm-2d594025.mp4`,
        galleryItemId: "text-animation",
      },
      {
        id: "moon-explainer",
        category: "知识讲解",
        title: "月相为什么会变化",
        prompt: "月球实拍配合三段简洁屏幕注释，零基础也能一眼看懂。",
        aspect: "16:9",
        videoUrl: "/gallery/showcase/knowledge-explainer.mp4",
        posterUrl: "/gallery/showcase/knowledge-explainer.webp",
        galleryItemId: "knowledge-explainer",
      },
      {
        id: "oxvalue-arc",
        category: "发布预告",
        title: "OxValue 能量节奏篇",
        prompt: "用更紧凑的剪切与转场音效，做一支适合社媒投放的快节奏发布预告。",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-oxvalue-energy-arc-6f210db6.mp4`,
        galleryItemId: "product-promo",
      },
    ],
  },
  crew: {
    titleLead: "认识 Rookie 幕后班底。",
    titleMuted: "导演、合成、混音与审片，全在一段对话里完成。",
    primaryCta: "开始创作",
    secondaryCta: "看真实成片",
    roles: [
      {
        id: "director",
        title: "导演",
        description:
          "读懂你的素材、文稿与官网链接，先把开场钩子、叙事结构与每一幕的视觉节奏定稳。",
      },
      {
        id: "compositor",
        title: "合成与抠像师",
        description:
          "自动处理主体抠像、动态蒙版与画中画分屏，让人物自然前置在标题与产品画面之前。",
      },
      {
        id: "keyframes",
        title: "精剪与关键帧师",
        description:
          "用丝滑的关键帧缓动曲线驱动推拉、缩放与踩点切镜，做出复杂多轨才有的镜头动感。",
      },
      {
        id: "typography",
        title: "字体与排版师",
        description:
          "按每幕明暗与景深搭配字体、分层标题与词级字幕，亮底自动加托底，每一帧清晰好读。",
      },
      {
        id: "sound",
        title: "音乐与音效师",
        description:
          "分别编排人声、配乐、转场音效与环境拟音，人声开口自动压低背景乐，成片响度平稳饱满。",
      },
      {
        id: "qa",
        title: "审片质检员",
        description:
          "交付前自动抽帧巡检抠像边缘、字幕对比度、画幅安全区与音量电平，先把穿帮修干净再交片。",
      },
    ],
  },
  bento: {
    title: "复杂轨道才有的效果，现在一句话就行",
    cards: [
      {
        id: "compositing",
        title: "蒙版、抠像、画中画与关键帧",
        description:
          "人物抠像前置穿插标题、画中画分屏与丝滑关键帧曲线——专业剪辑软件里最出效果的核心手法，对话里直接完成。",
      },
      {
        id: "audio-mix",
        title: "人声、配乐、音效与拟音四轨精混",
        description:
          "四条声音轨独立控制：人声清晰突出、配乐自动避让、转场音效精准踩点，导出即达播出级响度。",
      },
      {
        id: "qa-review",
        title: "交付前自己先抽帧审片",
        description:
          "导出前自动抽帧巡检抠像边缘、亮底字幕可读性与音画同步，把明显瑕疵拦在交付之前。",
      },
      {
        id: "revision",
        title: "指哪改哪，保留每一版成片",
        description:
          "直接说出时间点或框选画面微调标题、推镜速度或抠像，只改指定镜头，v1 与 v2 随时对照回放。",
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
    titleLead: "从零散素材到复杂多轨成片，",
    titleMuted: "Rookie 把繁琐剪辑都接过去。",
    steps: [
      {
        id: "ingest",
        numeral: "01",
        title: "读懂素材与创作目标",
        description:
          "上传实拍、录屏、图片、文稿或贴入官网链接。Rookie 先提炼重点卖点、品牌配色与人声气口，把整片结构理顺。",
        linkLabel: "丢入素材试试",
      },
      {
        id: "compose",
        numeral: "02",
        title: "编排叠层、关键帧与四轨声音",
        description:
          "主体抠像、蒙版、画中画、动态字幕与四轨混音自动排布到位，快速拿出高完成度的第一版成片。",
        linkLabel: "进入工作台",
      },
      {
        id: "refine",
        numeral: "03",
        title: "在对话里逐帧精修",
        description:
          "看完初剪，直接说「把人物抠出来压在标题前面」或「0:05 推镜慢一点」。Rookie 只改你指的那一处，旧版本完整留存。",
        linkLabel: "体验局部精修",
      },
      {
        id: "deliver",
        numeral: "04",
        title: "自动质检，高清 MP4 直接发布",
        description:
          "导出前自动复核画幅安全区、字幕清晰度与音画响度，确认达标后一键下载 1080p MP4 带走发布。",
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
        question: "不懂剪辑软件里的蒙版、关键帧，也能做出复杂效果吗？",
        answer:
          "可以。把素材发到对话里，用大白话说想要的感觉——比如「把人物抠出来挡在大标题前面，鼓点一响切画中画对比」。蒙版、抠像、关键帧曲线和四轨混音由 Rookie 自动编排。",
      },
      {
        id: "material",
        question: "手头只有链接、文字或零散片段，可以开始吗？",
        answer:
          "可以。有现成视频、录屏、图片或文稿可以直接上传，做产品片也可以直接贴官网链接；只有一个想法也没关系，Rookie 会先和你对齐结构并说明还缺什么素材。",
      },
      {
        id: "revision",
        question: "成片里只有一处不满意，可以单独改吗？",
        answer:
          "可以在同一段对话里指出具体时间点或框选画面，比如「第 5 秒的标题换短一点，白底加个深色托底」或「把产品特写多留两秒」。其他镜头节奏保持不动，旧版本也会完整保留。",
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
      "Masks, cutouts, picture-in-picture, keyframes, and 4-bus sound — Rookie builds complex multi-track-grade edits in chat, and won't stop until the cut is ready to ship.",
    primaryCta: "Get started",
    secondaryCta: "Watch films",
    promoTag: "Timeline-grade craft",
    promoTitle: "Meet Rookie’s crew",
    promoSubtitle: "Directing, compositing, typography, sound & QA in one chat",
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
        id: "agentveil",
        category: "Product Launch",
        title: "AgentVeil in Motion",
        prompt: "Cut a short AgentVeil launch demo showing where a user approves a high-risk action.",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-demo-agentveil-in-motion-420b7ffe.mp4`,
        posterUrl: "/gallery/product-demo-agentveil-in-motion-420b7ffe.jpg",
        galleryItemId: "product-promo",
      },
      {
        id: "sojourn-japan",
        category: "Travel Film",
        title: "Sojourn in Japan",
        prompt: "Cut my travel clips into a film vlog with fast opening cuts, slow-mo scenic bridge, centered vertical inset, and Fuji film grade.",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/vlog-sojourn-japan-61b2f97d.mp4`,
        posterUrl: `${DEMO_BASE}/vlog-sojourn-japan-poster-603d7b8a.webp`,
        galleryItemId: "product-promo",
      },
      {
        id: "swiss-dynamic-grid",
        category: "Layered Masks",
        title: "Swiss Dynamic Grid",
        prompt: "Turn my footage into a warm paper 3x3 hairline grid with red dots, blurred backdrop, and crisp center viewport.",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/visual-craft-swiss-grid-f59bdd6e.mp4`,
        posterUrl: `${DEMO_BASE}/visual-craft-swiss-grid-poster-0e278bcd.webp`,
        galleryItemId: "text-animation",
      },
      {
        id: "genesis-type",
        category: "Kinetic Type",
        title: "Genesis Brand Reel",
        prompt: "Turn this brand manifesto into a high-contrast kinetic typography film led by percussion.",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/text-short-genesis-25aa61fa.mp4`,
        posterUrl: "/gallery/text-short-genesis-25aa61fa.jpg",
        galleryItemId: "text-animation",
      },
      {
        id: "oxvalue-evidence",
        category: "Website to Film",
        title: "OxValue Product Proof",
        prompt: "Pull key product visuals and proof points from our website into a crisp product story.",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-oxvalue-product-evidence-e1e78348.mp4`,
        galleryItemId: "product-promo",
      },
      {
        id: "clear-rhythm",
        category: "Short Opinion",
        title: "Clear Rhythm Type",
        prompt: "Deliver one sharp idea in 15 seconds with decisive typography and beat-synced transitions.",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/text-short-clear-rhythm-2d594025.mp4`,
        galleryItemId: "text-animation",
      },
      {
        id: "moon-explainer",
        category: "Explainer",
        title: "Why Lunar Phases Shift",
        prompt: "Pair Moon footage with three short on-screen notes anyone can follow at a glance.",
        aspect: "16:9",
        videoUrl: "/gallery/showcase/knowledge-explainer.mp4",
        posterUrl: "/gallery/showcase/knowledge-explainer.webp",
        galleryItemId: "knowledge-explainer",
      },
      {
        id: "oxvalue-arc",
        category: "Launch Teaser",
        title: "OxValue Energy Arc",
        prompt: "Cut a punchier, faster-paced launch teaser with studio sound cues for social feeds.",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-oxvalue-energy-arc-6f210db6.mp4`,
        galleryItemId: "product-promo",
      },
    ],
  },
  crew: {
    titleLead: "Meet Rookie’s crew.",
    titleMuted: "Cut, composite, score, and review in one chat.",
    primaryCta: "Get started",
    secondaryCta: "Watch films",
    roles: [
      {
        id: "director",
        title: "Director",
        description:
          "Turns raw footage, scripts, and product links into a clear opening hook, scene structure, and visual rhythm before cutting a frame.",
      },
      {
        id: "compositor",
        title: "Compositor & Masking",
        description:
          "Builds subject cutouts, dynamic masks, and picture-in-picture layouts so speakers sit naturally in front of titles and product screens.",
      },
      {
        id: "keyframes",
        title: "Keyframe & Cut Editor",
        description:
          "Drives beat-locked cuts, smooth zooms, punch-ins, and eased keyframe curves—delivering complex multi-track motion without manual timeline work.",
      },
      {
        id: "typography",
        title: "Kinetic Typographer",
        description:
          "Matches fonts, layered headlines, and word-level captions to each shot’s lighting and depth so every line stays sharp and readable.",
      },
      {
        id: "sound",
        title: "Sound & Mix Designer",
        description:
          "Mixes voice, music, transition SFX, and ambient foley on separate tracks—ducking music under speech and balancing loudness automatically.",
      },
      {
        id: "qa",
        title: "QA Reviewer",
        description:
          "Checks frames across the cut for mask edges, caption contrast, safe margins, and audio levels—catching rough spots before delivery.",
      },
    ],
  },
  bento: {
    title: "Complex multi-track edits, without the timeline",
    cards: [
      {
        id: "compositing",
        title: "Masks, cutouts, PiP & keyframes",
        description:
          "Subject cutouts in front of headlines, picture-in-picture splits, and smooth Bezier keyframe curves—all composed automatically from chat.",
      },
      {
        id: "audio-mix",
        title: "Studio sound across voice, music, SFX & foley",
        description:
          "Four separate audio layers with automatic ducking, beat-synced transition hits, and balanced broadcast loudness out of the box.",
      },
      {
        id: "qa-review",
        title: "Reviews its own cuts before delivery",
        description:
          "Samples frames across the video to verify cutout edges, caption contrast on bright scenes, and audio sync before handing you the cut.",
      },
      {
        id: "revision",
        title: "Point-and-revise with saved v1 / v2 versions",
        description:
          "Call out a timestamp or region to adjust a title, zoom curve, or cutout—every earlier version stays pinned for side-by-side review.",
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
    titleLead: "From raw clips to finished cut,",
    titleMuted: "Rookie gets the hard editing done.",
    steps: [
      {
        id: "ingest",
        numeral: "01",
        title: "Understand your footage and brief",
        description:
          "Drop in footage, screen recordings, images, docs, or a website URL. Rookie pulls out key points, brand colors, and vocal beats to plan the cut.",
        linkLabel: "Start with your material",
      },
      {
        id: "compose",
        numeral: "02",
        title: "Build layers, keyframes, and sound",
        description:
          "Subject cutouts, masks, picture-in-picture splits, kinetic typography, and four-track sound come together automatically in your first cut.",
        linkLabel: "Open Studio",
      },
      {
        id: "refine",
        numeral: "03",
        title: "Review and refine in chat",
        description:
          "Leave notes like “put the speaker in front of the title” or “ease the zoom slower at 0:05.” Rookie patches just that moment while keeping v1 intact.",
        linkLabel: "Try targeted revision",
      },
      {
        id: "deliver",
        numeral: "04",
        title: "Pass QA and export ready to publish",
        description:
          "Automated frame checks verify framing, caption contrast, and audio loudness before exporting a crisp 1080p MP4 ready to publish.",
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
        question: "Do I need to know masks, keyframes, or complex timelines?",
        answer:
          "No. Drop your footage into chat and describe the effect in plain language—like “cut out the speaker in front of the headline and switch to picture-in-picture on the downbeat.” Rookie builds the layers, motion curves, and audio mix for you.",
      },
      {
        id: "material",
        question: "Can I start with just a link, script, or rough clips?",
        answer:
          "Yes. Upload footage, screen recordings, images, or docs, or paste a website URL for a product film. If you only have an idea, Rookie helps structure the shots and tells you what material would help.",
      },
      {
        id: "revision",
        question: "Can I change just one moment without re-cutting everything?",
        answer:
          "Yes. Point to a timestamp or region in the same chat—for example, “add a dark pill behind the white-background captions at 0:12” or “hold the product close-up two seconds longer.” The rest of the edit stays intact and prior versions remain saved.",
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

export function useLandingV2Copy(): { copy: LandingKeptCopy; locale: Locale } {
  const { i18n } = useTranslation()
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? "en").toLowerCase().startsWith("zh")
  return {
    copy: isZh ? ZH_COPY : EN_COPY,
    locale: isZh ? "zh" : "en",
  }
}
