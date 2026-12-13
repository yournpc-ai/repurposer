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
  | "montage"
  | "grade"

export interface BentoCard {
  id: BentoCardId
  title: string
  description: string
}

export interface LandingKeptCopy {
  nav: {
    showcase: string
    films: string
    craft: string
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
    promoDuration: string
    promoVideoUrl: string
    promoPosterUrl: string
    promoClose: string
  }
  films: {
    title: string
    subtitle: string
    pauseMarquee: string
    playMarquee: string
    templateLabel: string
    watchFilm: string
    makeSimilar: string
    useTemplate: string
    promptLabel: string
    closeLightbox: string
    items: ShowcaseFilm[]
  }
  craft: {
    visualStage: {
      titleLead: string
      titleMuted: string
      commonBadge: string
      commonPacingLabel: string
      commonAudioLabel: string
      rookieBadge: string
      rookiePacingLabel: string
      rookieAudioLabel: string
      commonTechnique: string
      rookieTechnique: string
      sampleHeadline: string
      sampleSubline: string
    }
  }
  crew: {
    titleLead: string
    titleMuted: string
    roles: CrewRole[]
  }
  bento: {
    title: string
    subtitle: string
    cards: BentoCard[]
  }
  mcp: {
    titleLead: string
    titleMuted: string
    description: string
    copy: string
    copied: string
    skill: string
    manual: string
  }
  workflow: {
    titleLead: string
    titleMuted: string
    request: string
    reply: string
    versionLabel: string
    previewLabel: string
    details: { title: string; description: string }[]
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

const PROMO_FILM = {
  promoDuration: "1:31",
  promoVideoUrl: `${DEMO_BASE}/rookie-launch-film-v20-d9ddbc7a8cce.mp4`,
  promoPosterUrl:
    "https://repurposer.tos-ap-southeast-1.volces.com/users/a710acc9-ee9d-467d-a521-0396a33282d4/projects/328b6f2e-534f-4c79-a8d5-1d8b7f478dbe/outputs/21e09935-77e7-438d-b553-e1eb6813f8d1/poster-2b9cc38ac01d.jpg",
} as const

const ZH_COPY: LandingKeptCopy = {
  nav: {
    showcase: "对话演示",
    films: "成片",
    craft: "审美对比",
    crew: "幕后班底",
    capabilities: "核心能力",
    workflow: "局部精修",
    mcp: "MCP 接入",
    faq: "常见问题",
    login: "登录",
    cta: "开始创作",
    menu: "打开导航菜单",
    closeMenu: "关闭导航菜单",
  },
  hero: {
    title: "认识 Rookie，\n你的 AI 视频剪辑师",
    subtitle: "Rookie 在云端挑选镜头、剪出节奏，和你一起审片、精修，直到你对成片满意。",
    primaryCta: "开始创作",
    secondaryCta: "看真实成片",
    promoTag: "产品短片",
    promoTitle: "观看宣传片",
    ...PROMO_FILM,
    promoClose: "关闭视频预览",
  },
  films: {
    title: "看看 Rookie 剪出来的片子。",
    subtitle:
      "从产品发布到旅拍短片，选一支标有「模板」的成片，换上自己的素材，保留原片的节奏和版式。",
    pauseMarquee: "暂停滚动",
    playMarquee: "继续滚动",
    templateLabel: "模板",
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
          "做一支 16 秒的高帧率 3D 文字动画，依次展示环绕圆柱的立体字、90° 丝带翻转和穿越字母的镜头转场。",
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
          "把旅行照片剪成 18 秒的节奏蒙太奇，用重拍同步快剪和对角分屏串联画面，结尾定格抠出的主体。",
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
          "做一支 15 秒的高帧率动态排版短片，按鼓点切换文字，加入字形碰撞、可变字重动画与穿越字母的转场。",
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
  craft: {
    visualStage: {
      titleLead: "同一张照片，两种剪法。",
      titleMuted: "看 Rookie 如何处理画面层次、节奏与声音。",
      commonBadge: "常规剪法",
      commonPacingLabel: "等长镜头",
      commonAudioLabel: "旁白与背景音乐叠加",
      rookieBadge: "Rookie",
      rookiePacingLabel: "长短镜头交替",
      rookieAudioLabel: "声音提前进入下一幕",
      commonTechnique:
        "照片居中，标题和字幕叠在画面底部的黑色条幅上。每个镜头停留 1.1 秒，用淡入淡出衔接，旁白和背景音乐同时播放。",
      rookieTechnique:
        "Rookie 把人物从背景中抠出，将标题置于身后，用虚化和暖色光晕拉开景深。长短镜头交替，借助 J-cut 让下一幕的声音先于画面出现。",
      sampleHeadline: "CRAFTED.",
      sampleSubline: "光影之间",
    },
  },
  crew: {
    titleLead: "认识 Rookie 幕后班底。",
    titleMuted: "从导演分镜、空间合成到电影调色与成片质检。",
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
          "将实拍镜头与网页录屏合成，自动分离人物和物体。通过平面跟踪与四角定位替换屏幕内容，叠加高帧率 3D 文字和数据动画。",
      },
      {
        id: "keyframes",
        title: "节奏与蒙太奇剪辑师",
        description:
          "以毫秒级精度识别重拍和人声停顿，安排镜头切点，结合节奏蒙太奇、变速曲线、倒放与甩镜转场控制节奏。",
      },
      {
        id: "typography",
        title: "电影调色与排版师",
        description:
          "通过分离色调、胶片光晕与局部调色塑造画面质感，再根据背景明暗调整字幕对比度和排版。",
      },
      {
        id: "sound",
        title: "声音与拟音设计师",
        description:
          "分轨混合人声、配乐、拟音与环境声。通过 J-cut 和 L-cut 衔接相邻镜头，人声出现时自动压低配乐。",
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
    title: "Rookie 的专业剪辑能力。",
    subtitle: "从画面合成到逐帧审片，由专为 AI 设计的剪辑与合成引擎驱动。",
    cards: [
      {
        id: "compositing",
        title: "动态图形与空间合成",
        description: "Rookie 把人物从背景中分离，让高帧率 3D 字幕穿行于前后景。镜头移动时，数据图表通过平面跟踪和四角定位，始终贴合屏幕透视。",
      },
      {
        id: "audio-mix",
        title: "专业音频与声音设计",
        description: "人声、配乐、拟音与环境声分轨混音。Rookie 以毫秒级精度对齐声画，用 J-cut 和 L-cut 串联镜头，旁白响起时自动压低配乐。",
      },
      {
        id: "montage",
        title: "节奏与蒙太奇",
        description: "Rookie 让短镜头落在重拍上，在动作衔接处用变速曲线加速，再把关键一刻留给慢镜头。",
      },
      {
        id: "grade",
        title: "电影调色与光学",
        description: "先匹配镜头间的曝光和肤色，再为高光添一层暖色光晕。拖动分界线，对比调色前后。",
      },
      {
        id: "qa-review",
        title: "智能审片与质检",
        description: "Rookie 逐帧检查抠像边缘和遮挡，核对字幕对比度与安全区，再检查全片响度。",
      },
    ],
  },
  mcp: {
    titleLead: "从你的智能体发起剪辑。",
    titleMuted: "回到 Studio 接着改。",
    description: "把安装指令发给 Codex，登录 Studio，在设置的 API 密钥中选择「工程剪辑与素材」。用自己的模型额度剪辑视频、添加配乐、预览并在 Studio 继续修改。委托 Rookie 剪辑可能消耗积分。",
    copy: "复制配置",
    copied: "已复制",
    skill: "查看 Rookie Skill 和 MCP 接入文档",
    manual: "请选中配置并手动复制",
  },
  workflow: {
    titleLead: "指哪，改哪。",
    titleMuted: "同一帧，前后对照。",
    request: "中间这行换成荧光黄，字再斜一点。其他都别动。",
    reply: "中间这行已改成荧光黄，向右倾斜了 12°。其他文字和声音都没动。",
    versionLabel: "对比精修前后",
    previewLabel: "动态字体",
    details: [
      { title: "画面框选", description: "在预览里框出要改的对象，直接告诉 Rookie 怎么改。" },
      { title: "只改一行字", description: "这次只改中间一行字，沿用原来的声音和节奏。" },
      { title: "版本对比", description: "切换两个版本，对照字形、颜色和位置。" },
    ],
  },
  faq: {
    eyebrow: "常见问题",
    title: "你可能还想知道。",
    subtitle: "什么时候值得交给 Rookie，怎么接着改，积分花在哪里。",
    items: [
      {
        id: "vs-agents",
        question: "Codex 和 Claude 借助本地工具也能剪视频，为什么还要为 Rookie 付费？",
        answer:
          "如果只差导出，本地工具就够了。Rookie 能帮你省下挑镜头、对齐声画和反复检查的时间。比如做产品演示，Rookie 会让录屏跟上讲解，在人声响起时压低配乐。下次界面更新，你可以回到同一份云端工程，只换那几秒画面，保留原声，对照上一版审片。",
      },
      {
        id: "codex-setup",
        question: "如何在 Codex 中使用 Rookie 剪视频？",
        answer: "在 Rookie 的「设置 → API 密钥」中打开接入文档，把安装指令发给 Codex。将密钥保存在宿主环境变量 ROOKIE_API_KEY 中，重新启动后先让 Codex 列出你的 Rookie 项目。连接成功后，可以创建项目并委托 Rookie 剪辑。委托会使用 Rookie 模型，可能消耗积分。",
      },
      {
        id: "experience",
        question: "不会剪辑，该怎么告诉 Rookie 我的想法？",
        answer:
          "说说最重要的画面和你想保留的声音就可以。比如「先听见海浪，再从车窗切到海边。朋友笑的那一秒多留一会儿」。看完初剪，直接指出哪一段太快或太慢。",
      },
      {
        id: "material",
        question: "手头只有链接、文稿或几张照片，也能开始吗？",
        answer:
          "可以。贴上产品网址，让 Rookie 采集网页画面，或从「发现」里选一个模板，换上自己的照片和文案。缺少某个镜头时，可以在对话中补传素材。",
      },
      {
        id: "revision",
        question: "怎么确认改动符合我的要求？",
        answer:
          "在预览里框选目标，或给出时间和想保留的内容。修改后回看同一段，检查前后镜头和原声是否衔接。已导出的 MP4 仍对应当时的版本，后续修改会保存在工程里。",
      },
      {
        id: "pricing",
        question: "接入自己的 Agent 后，哪些操作还会消耗 Rookie 积分？",
        answer:
          "你的 Agent 使用自己的额度。通过 MCP 委托剪辑时，Rookie 仍会调用自己的模型，对话可能按用量消耗积分。付费媒体生成和云端导出另计，执行前会有积分预估。内测期间可按需充值，成功导出后在项目中下载 MP4。",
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
    craft: "Craft",
    crew: "Crew",
    capabilities: "Capabilities",
    workflow: "Precision Editing",
    mcp: "MCP",
    faq: "FAQ",
    login: "Log in",
    cta: "Get started",
    menu: "Open navigation menu",
    closeMenu: "Close navigation menu",
  },
  hero: {
    title: "Meet Rookie, your\u00a0team’s autonomous video\u00a0editor",
    subtitle:
      "Rookie picks the shots and sets the pace. Review the cut together in the cloud and refine it until it feels right.",
    primaryCta: "Get started",
    secondaryCta: "Explore films",
    promoTag: "Product film",
    promoTitle: "Watch trailer",
    ...PROMO_FILM,
    promoClose: "Close video preview",
  },
  films: {
    title: "Real cuts, directed in chat.",
    subtitle:
      "Look for the Template label on product films, travel edits and more. Swap in your footage and keep the pacing and layout.",
    pauseMarquee: "Pause reel",
    playMarquee: "Resume reel",
    templateLabel: "Template",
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
          "Make a 16-second high-frame-rate 3D kinetic typography showreel with rotating cylinders, polarity-inverting ribbons, and a zoom-through letter tunnel.",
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
          "Make a 15-second high-frame-rate pure kinetic typography showreel with beat-locked word swaps, rigid-body collisions, and zoom-through letter cuts.",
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
  craft: {
    visualStage: {
      titleLead: "One photo, two edits.",
      titleMuted: "See how Rookie shapes depth, pacing, and sound.",
      commonBadge: "Basic edit",
      commonPacingLabel: "Even timing",
      commonAudioLabel: "Voice over music",
      rookieBadge: "Rookie",
      rookiePacingLabel: "Varied timing",
      rookieAudioLabel: "Sound leads the next shot",
      commonTechnique:
        "The photo sits on black, with the title and subtitle on a single strip. Each shot lasts 1.1 seconds and fades into the next as the voiceover plays over music.",
      rookieTechnique:
        "Rookie isolates the subject, slips the title behind him and softens the background with a warm glow. Shot lengths vary, and a J-cut brings in the sound of the next shot before we see it.",
      sampleHeadline: "CRAFTED.",
      sampleSubline: "Light and shadow",
    },
  },
  crew: {
    titleLead: "Meet Rookie’s crew.",
    titleMuted: "Directing, spatial compositing, film grading, mixing, and QA.",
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
          "Combines live footage and screen captures with subject matting, planar tracking, corner pinning, high-frame-rate 3D type, and animated charts.",
      },
      {
        id: "keyframes",
        title: "Rhythm & Montage Editor",
        description:
          "Times cuts to beats and speech pauses with millisecond precision, using rapid montages, speed ramps, reverse playback, and whip pans.",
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
    title: "Inside Rookie’s edit.",
    subtitle: "From compositing to final review, powered by an editing engine built for AI.",
    cards: [
      {
        id: "compositing",
        title: "Motion graphics and compositing",
        description: "Rookie layers high-frame-rate 3D type behind a moving subject. Planar tracking and corner pinning keep charts aligned with the screen as the camera moves.",
      },
      {
        id: "audio-mix",
        title: "Sound design and mixing",
        description: "Rookie mixes dialogue, music, effects and ambience separately, with millisecond timing. J-cuts and L-cuts bridge scenes, and the music dips under speech.",
      },
      {
        id: "montage",
        title: "Rhythm and montage",
        description: "Rookie cuts to the beat, speeds through matching movements and slows down to hold a key moment.",
      },
      {
        id: "grade",
        title: "Color grading and film optics",
        description: "Rookie matches exposure and skin tones across shots, then adds warm halation to the highlights. Drag to compare the two looks.",
      },
      {
        id: "qa-review",
        title: "Frame-by-frame review",
        description: "Rookie checks matte edges and occlusion, verifies subtitle contrast and safe areas, then measures loudness across the entire film.",
      },
    ],
  },
  mcp: {
    titleLead: "Start in your agent.",
    titleMuted: "Keep editing in Studio.",
    description: "Send the install prompt to Codex. In Studio settings, open API Keys and choose Project editing and media. Use your own model to edit footage, add music and preview the cut. Continue in Studio. Delegating to Rookie may cost credits.",
    copy: "Copy configuration",
    copied: "Copied",
    skill: "Read the Rookie Skill and MCP setup guide",
    manual: "Select the configuration and copy it manually.",
  },
  workflow: {
    titleLead: "Point to it. Rookie edits it.",
    titleMuted: "Compare the same frame before and after.",
    request: "Make just the middle line neon yellow and tilt it a little.",
    reply: "I made it neon yellow with a 12° slant. Everything else is unchanged.",
    versionLabel: "Compare versions",
    previewLabel: "Kinetic typography",
    details: [
      { title: "Select on screen", description: "Draw a box around the object in the preview and tell Rookie what to change." },
      { title: "Change one line", description: "Here, only the middle line changes. The timing and mix stay the same." },
      { title: "Revisit a cut", description: "Switch between the two versions to check the type, color and position." },
    ],
  },
  faq: {
    eyebrow: "FAQ",
    title: "Short answers.",
    subtitle: "When to bring in Rookie, how to revise a cut and what costs credits.",
    items: [
      {
        id: "vs-agents",
        question: "If Codex or Claude can edit video with local tools, why pay for Rookie?",
        answer:
          "If you only need an export, local tools are enough. Rookie saves you time choosing takes, syncing sound and reviewing changes. For a product demo, Rookie matches the screen recording to the narration and lowers the music when you speak. When the interface changes, reopen the same cloud project, swap those few seconds of footage, keep the audio and compare both cuts.",
      },
      {
        id: "codex-setup",
        question: "How do I use Rookie with Codex to edit a video?",
        answer: "In Rookie, open Settings → API Keys → Documentation and send the install prompt to Codex. Set ROOKIE_API_KEY in the host environment, restart Codex and ask it to list your Rookie projects. Once connected, you can create a project and delegate editing to Rookie. Delegated edits use Rookie models and may cost credits.",
      },
      {
        id: "experience",
        question: "How do I describe an edit if I don’t know the terminology?",
        answer:
          "Start with what you want people to see and hear. Try “Let us hear the waves before we cut from the car window to the beach. Hold a little longer on my friend laughing.” Watch the first cut and point out anything that feels rushed or slow.",
      },
      {
        id: "material",
        question: "Can I start with just a link, photos, rough clips, or a template?",
        answer:
          "Yes. Paste a product URL for Rookie to capture, upload your script or pick a template in Discover and swap in your own photos and copy. You can add missing shots in chat.",
      },
      {
        id: "revision",
        question: "How do I check what changed?",
        answer:
          "Select a region in the preview or give a timestamp and say what to keep. Replay that section to check the surrounding cuts and sound. Each exported MP4 stays tied to its original version as you keep working on the project.",
      },
      {
        id: "pricing",
        question: "What uses Rookie credits when I connect my own agent?",
        answer:
          "Your agent uses its own allowance. When you delegate an edit over MCP, Rookie runs its own models, so chat can use Rookie credits. Paid media generation and cloud exports have separate credit estimates before execution. Top up as needed during beta and download the finished MP4 from your project.",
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
