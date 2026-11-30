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

export interface LandingKeptCopy {
  nav: {
    showcase: string
    films: string
    howItWorks: string
    skills: string
    faq: string
    cta: string
    menu: string
    closeMenu: string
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
}

const DEMO_BASE = "https://repurposer.tos-ap-southeast-1.volces.com/demo/outputs"

const ZH_COPY: LandingKeptCopy = {
  nav: {
    showcase: "对话式精剪",
    films: "成片",
    howItWorks: "流程",
    skills: "画面与声音",
    faq: "常见问题",
    cta: "开始对话",
    menu: "打开导航菜单",
    closeMenu: "关闭导航菜单",
  },
  films: {
    eyebrow: "真实成片",
    title: "看看 Rookie 剪出来的片子。",
    subtitle: "每一支都由对话驱动剪辑、动效与声音。点开可听原声，喜欢哪支可以直接使用提示词开始创作。",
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
        id: "talking-head-podcast",
        category: "口播动效",
        title: "播客观点切片",
        prompt: "保留真人原片和原声，加入栏目标签、字幕与入场标题。",
        aspect: "9:16",
        videoUrl: "/gallery/showcase/talking-head.mp4",
        posterUrl: "/gallery/showcase/talking-head.webp",
        galleryItemId: "talking-head",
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
  faq: {
    eyebrow: "常见问题",
    title: "你可能还想知道。",
    subtitle: "几句实在话，说明 Rookie 现在能做什么、怎么用。",
    items: [
      {
        id: "experience",
        question: "怎么开始剪一支片子？",
        answer: "把素材发到对话里，说说想剪给谁看。比如剪旅拍 Vlog 时说「火车进站跟着鼓点切，下一镜保留街头原声」。看完第一版，接着在这里提修改意见。",
      },
      {
        id: "material",
        question: "手头只有一个想法，可以开始吗？",
        answer: "可以先聊你想表达什么，Rookie 会告诉你还缺哪些素材。有现成的文稿、图片或视频，可以直接发到对话里。做产品介绍时，也可以贴上网站链接。",
      },
      {
        id: "revision",
        question: "成片里只有一处不满意，可以单独改吗？",
        answer: "可以在原来的对话里指出具体时间或画面，再说你想怎么改。比如「把第 5 秒的标题换短一点」或「把产品特写放到开头」。",
      },
      {
        id: "pricing",
        question: "什么时候会消耗积分？",
        answer: "聊想法、讨论修改都免费。生成视频或需要重新制作的修改会消耗积分，制作前可以查看费用预估。内测期间按需充值，无需订阅。",
      },
      {
        id: "download",
        question: "做好后，怎么下载成片？",
        answer: "在对话里打开交付的视频，先预览，再点击下载，保存为 MP4。",
      },
    ],
  },
}

const EN_COPY: LandingKeptCopy = {
  nav: {
    showcase: "Edit in chat",
    films: "Films",
    howItWorks: "How it works",
    skills: "Picture & sound",
    faq: "FAQ",
    cta: "Start a chat",
    menu: "Open navigation menu",
    closeMenu: "Close navigation menu",
  },
  films: {
    eyebrow: "Made with Rookie",
    title: "Real cuts, directed in chat.",
    subtitle: "Click any film to watch with full audio — and remix its pacing with your own footage or copy.",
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
        id: "talking-head-podcast",
        category: "Talking-head",
        title: "Podcast Highlight Cut",
        prompt: "Keep the speaker and voice untouched; add a clean series tag, captions, and opening title.",
        aspect: "9:16",
        videoUrl: "/gallery/showcase/talking-head.mp4",
        posterUrl: "/gallery/showcase/talking-head.webp",
        galleryItemId: "talking-head",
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
  faq: {
    eyebrow: "FAQ",
    title: "Short answers.",
    subtitle: "Straightforward details on what Rookie does today.",
    items: [
      {
        id: "experience",
        question: "How do I start an edit?",
        answer: "Add your material to the chat and say who the video is for. For a travel vlog, try “Cut to the train on the downbeat, then keep the street sounds in the next shot.” Watch the first cut and leave your next note in the same chat.",
      },
      {
        id: "material",
        question: "Can I start with just an idea?",
        answer: "Yes. Describe your idea and Rookie will ask for any material it needs. If you already have a script, images, or footage, add them to the chat. For a product video, you can also share a website link.",
      },
      {
        id: "revision",
        question: "Can I change just one part of the video?",
        answer: "Point to the moment or scene in the same chat and say what you want changed. For example, “Shorten the title at 0:05” or “Move the product close-up to the opening.”",
      },
      {
        id: "pricing",
        question: "When do I use credits?",
        answer: "Discussing ideas and edits is free. Making a video or producing a revised version uses credits, and you can check the estimate before production. During beta, you can top up as needed without a subscription.",
      },
      {
        id: "download",
        question: "How do I download my finished video?",
        answer: "Open the delivered video in the chat to preview it, then click download to save it as an MP4.",
      },
    ],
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
