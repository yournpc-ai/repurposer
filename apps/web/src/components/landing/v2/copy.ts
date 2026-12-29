import { useTranslation } from "react-i18next"

export type Locale = "zh" | "en"

export interface ShowcaseFilm {
  id: string
  slug: string
  category: string
  title: string
  aspect: "16:9" | "9:16" | "1:1" | "4:5"
  videoUrl: string
  posterUrl?: string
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
  | "emotion"
  | "qa-review"
  | "direction"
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
    copyPrompt: string
    manualCopy: string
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
    subtitleWithTemplates: string
    items: ShowcaseFilm[]
  }
  craft: {
    titleLead: string
    titleMuted: string
    speaker: string
    proposal: string
    note: string
    response: string
    frame: string
    original: string
    revised: string
    originalAlt: string
    revisedAlt: string
    headline: string
  }
  crew: {
    titleLead: string
    titleMuted: string
    roles: CrewRole[]
  }
  bento: {
    titleLead: string
    titleMuted: string
    cards: BentoCard[]
  }
  workflow: {
    titleLead: string
    titleMuted: string
    request: string
    reply: string
    versionLabel: string
    previewLabel: string
    preview: string
    compare: string
    note: string
    timeline: string
    play: string
    pause: string
    mute: string
    unmute: string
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
    emphasis: string
    primaryCta: string
    secondaryCta: string
  }
}

export const DEMO_BASE = "https://repurposer.tos-ap-southeast-1.volces.com/demo/outputs"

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
    copyPrompt: "复制 MCP 提示词",
    manualCopy: "请手动复制这段安装提示词",
    faq: "常见问题",
    login: "登录",
    cta: "开始创作",
    menu: "打开导航菜单",
    closeMenu: "关闭导航菜单",
  },
  hero: {
    title: "认识 Rookie，\n你的 AI 视频剪辑师",
    subtitle: "Rookie 深入你的素材，寻找值得讲述的故事，带着新的构思回来，让你重新看见自己作品的可能。",
    primaryCta: "开始创作",
    secondaryCta: "看真实成片",
    promoTag: "产品短片",
    promoTitle: "观看宣传片",
    ...PROMO_FILM,
    promoClose: "关闭视频预览",
  },
  films: {
    title: "看看 Rookie 剪出来的片子。",
    subtitle: "从口播观点、产品发布到 3D 动效科普，看中喜欢的风格，就去「精选」里拍同款。",
    subtitleWithTemplates:
      "在「精选」或「模板」里选一支母版，换上自己的素材，保留原片的节奏和版式。",
    items: [
      {
        id: "explainers-entropy-coffee",
        slug: "explainers-entropy-coffee",
        category: "手绘科普动画",
        title: "泼出的咖啡为何收不回 · 熵增手绘科普",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/explainers-entropy-coffee-8ad8b5fd.mp4`,
        posterUrl: `${DEMO_BASE}/explainers-entropy-coffee-poster-476a5a85.webp`,
      },
      {
        id: "product-promo-raycast-launch",
        slug: "product-promo-raycast-launch",
        category: "发布会产品大片",
        title: "Raycast · 发布会级产品大片",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-raycast-launch-8eaf84c8.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-raycast-launch-poster-9ae0b7aa.webp`,
      },
      {
        id: "explainers-ai-video-benchmark",
        slug: "explainers-ai-video-benchmark",
        category: "9:16 3D 数据汇报",
        title: "82% 的 AI 视频败在后期 · 竖屏数据汇报",
        aspect: "9:16",
        videoUrl: `${DEMO_BASE}/explainers-ai-video-benchmark-60e808eb.mp4`,
        posterUrl: `${DEMO_BASE}/explainers-ai-video-benchmark-poster-62b4d441.webp`,
      },
      {
        id: "ads-creator-fortitude-talking-head",
        slug: "ads-creator-fortitude-talking-head",
        category: "9:16 破框抠像口播",
        title: "心力比能力更重要 · 英文破框口播精剪",
        aspect: "9:16",
        videoUrl: `${DEMO_BASE}/ads-creator-fortitude-talking-head-8a7ef2e2.mp4`,
        posterUrl: `${DEMO_BASE}/ads-creator-fortitude-talking-head-poster-688cd343.webp`,
      },
      {
        id: "product-promo-nothing-brand",
        slug: "product-promo-nothing-brand",
        category: "硬件工业大片",
        title: "Nothing · 硬件与点阵工业大片",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-nothing-brand-21d50af8.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-nothing-brand-poster-8c8028a3.webp`,
      },
      {
        id: "ads-creator-kova-one-ad",
        slug: "ads-creator-kova-one-ad",
        category: "9:16 信息流广告",
        title: "KOVA ONE · 极简降噪耳机信息流广告",
        aspect: "9:16",
        videoUrl: `${DEMO_BASE}/ads-creator-kova-one-ad-96341262.mp4`,
        posterUrl: `${DEMO_BASE}/ads-creator-kova-one-ad-poster-58fa4dbb.webp`,
      },
      {
        id: "product-promo-polymarket-walkthrough",
        slug: "product-promo-polymarket-walkthrough",
        category: "实时数据平台",
        title: "Polymarket · 实时数据平台宣传片",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-polymarket-walkthrough-5923e40c.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-polymarket-walkthrough-poster-18d2ec16.webp`,
      },
      {
        id: "ads-creator-doomscrolling-talk",
        slug: "ads-creator-doomscrolling-talk",
        category: "16:9 杂志感口播",
        title: "为什么刷手机越刷越累 · 杂志感横屏口播",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/ads-creator-doomscrolling-talk-18190da1.mp4`,
        posterUrl: `${DEMO_BASE}/ads-creator-doomscrolling-talk-poster-cfb2f11a.webp`,
      },
      {
        id: "product-promo-mira-launch",
        slug: "product-promo-mira-launch",
        category: "SaaS 3D 发布片",
        title: "Mira · 100 倍并发新品发布片",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-mira-launch-a92e042c.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-mira-launch-poster-39e59324.webp`,
      },
      {
        id: "explainers-lost-in-middle",
        slug: "explainers-lost-in-middle",
        category: "3D 与曲线科普",
        title: "迷失在中间 · 大模型长上下文双语科普",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/explainers-lost-in-middle-03c2ddaf.mp4`,
        posterUrl: `${DEMO_BASE}/explainers-lost-in-middle-poster-c7f00c08.webp`,
      },
      {
        id: "vlog-24-hours-montage",
        slug: "vlog-24-hours-montage",
        category: "高燃节奏混剪",
        title: "城市二十四小时 · 30s 高燃卡点短片",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/vlog-24-hours-montage-59596592.mp4`,
        posterUrl: `${DEMO_BASE}/vlog-24-hours-montage-poster-87f1f0fe.webp`,
      },
      {
        id: "explainers-ai-attention",
        slug: "explainers-ai-attention",
        category: "3D 光学机制科普",
        title: "AI 如何读懂言外之意 · 注意力机制",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/explainers-ai-attention-e2851e5e.mp4`,
        posterUrl: `${DEMO_BASE}/explainers-ai-attention-poster-1008acab.webp`,
      },
    ],
  },
  craft: {
    titleLead: "同一张照片，两种剪法。",
    titleMuted: "你的一句话，改变了第一镜。",
    speaker: "你",
    proposal: "我想把片名铺在他的黑外套上。白字一出来，观众就记住了《STEREO》。",
    note: "片名可以留着，但我想让观众先看见他的眼神。",
    response: "那就把镜头推近，让片名退到他身后。开场先和他对视。",
    frame: "开场构图",
    original: "原提案",
    revised: "改稿",
    originalAlt: "戴耳机的男子面向镜头，白色片名 STEREO 横跨黑色外套。",
    revisedAlt: "镜头推近男子的脸，片名 STEREO 位于人物身后。",
    headline: "STEREO",
  },
  crew: {
    titleLead: "认识 Rookie 的幕后班底。",
    titleMuted: "从六个视角，发现你的故事。",
    roles: [
      {
        id: "director",
        title: "导演",
        description:
          "从素材里挑出最值得放在开头的一幕，和你聊聊为什么。",
      },
      {
        id: "compositor",
        title: "动态设计师",
        description:
          "让片名从肩后浮现，把观众的视线留在说话人的脸上。",
      },
      {
        id: "keyframes",
        title: "剪辑师",
        description:
          "她说完最后一句，镜头多停半拍，等那个笑容出现。",
      },
      {
        id: "typography",
        title: "调色师",
        description:
          "留下傍晚阳光的暖意，也保留人物自然的肤色。",
      },
      {
        id: "sound",
        title: "声音设计师",
        description:
          "画面还停在车窗上，海浪声已经响起。",
      },
      {
        id: "qa",
        title: "审片师",
        description:
          "检查关键画面，找出字幕挡住人物表情的那一刻。",
      },
    ],
  },
  bento: {
    titleLead: "在第一刀之前。",
    titleMuted: "先找到值得讲的故事。",
    cards: [
      {
        id: "direction",
        title: "创作构思",
        description: "从雪山到一杯热茶。开剪前，Rookie 先带你看一遍它从素材里找到的故事。",
      },
      {
        id: "emotion",
        title: "情绪叙事",
        description: "同一组镜头，三种情绪。换个节奏和配乐，看看这份礼物带来的感受有什么不同。",
      },
      {
        id: "compositing",
        title: "动态设计",
        description: "让文字绕到人物身后，再从眼前掠过。平面镜头也有了纵深。",
      },
      {
        id: "grade",
        title: "电影调色",
        description: "拖动分界线，看看一抹暖光如何改变人物的肤色和画面氛围。",
      },
      {
        id: "qa-review",
        title: "审片",
        description: "回看每一个切点。想让人感到温暖，最后一拍该留给什么？",
      },
    ],
  },
  workflow: {
    titleLead: "每一帧，",
    titleMuted: "由你决定。",
    request: "等水波荡开再切片名。音乐别动。",
    reply: "落水镜头多留了半秒。音乐和总时长都没变。",
    versionLabel: "对比剪辑版本",
    previewLabel: "Echo",
    preview: "交互演示",
    compare: "连播修改前后",
    note: "审片意见",
    timeline: "调整播放位置",
    play: "播放短片",
    pause: "暂停短片",
    mute: "静音",
    unmute: "打开声音",
    details: [
      { title: "指给 Rookie 看", description: "在球触水前暂停，框出你想让观众看到的动作。" },
      { title: "多留半秒", description: "片名推迟到第 5.5 秒出现，留出时间让水波荡开。" },
      { title: "只看改动", description: "连着看两版结尾，也可以停在同一时刻来回对比。" },
    ],
  },
  faq: {
    eyebrow: "常见问题",
    title: "你可能还想知道。",
    subtitle: "什么时候值得交给 Rookie，怎么接着改，积分花在哪里。",
    items: [
      {
        id: "ai-native-engine",
        question: "相比用 MCP 或插件外接 AE、PR、达芬奇或剪映，Rookie 有什么不同？",
        answer:
          "用 MCP 把大模型外挂到剪映或本地 AE/PR，本质上是在让 AI 隔着插件盲操给人类设计的软件——你本地依然要装正版或破解软件、吃算力、易出错且双重耗额度。Rookie 是 AI 原生云端视频引擎，把原本属于 AE（分层动效、3D 字体、运动追踪、零积分抠像）、达芬奇（三路电影调色、胶片光晕与颗粒）和专业四轨混音的核心能力直接内置在同一条云端时间线里，无需安装任何本地专业软件，也不依赖外接剪辑软件的 MCP 胶水；在网页对话就能出片并抽帧审片，也支持可选地让 Claude Code 或 Codex 直接驱动这套原生引擎。",
      },
      {
        id: "vs-agents",
        question: "Codex 和 Claude 借助本地工具也能剪视频，为什么还要为 Rookie 付费？",
        answer:
          "如果只差导出，本地工具就够了。Rookie 能帮你省下挑镜头、对齐声画和反复检查的时间。比如做产品演示，Rookie 会让录屏跟上讲解，在人声响起时压低配乐。下次界面更新，你可以回到同一份云端工程，只换那几秒画面，保留原声，对照上一版审片。",
      },
      {
        id: "codex-setup",
        question: "如何在 Codex 中使用 Rookie 剪视频？",
        answer: "在 Studio 的「设置 → API 密钥 → 接入文档」中复制安装指令，粘贴到 Codex。将密钥保存在宿主环境变量 ROOKIE_API_KEY 中，重新启动后先让 Codex 列出你的 Rookie 项目。连接成功后，可以创建项目并委托 Rookie 剪辑。委托会使用 Rookie 模型，可能消耗积分。",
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
    lineMuted: "你想拍点什么？",
    lineStrong: "和 Rookie 一起找到故事。",
    emphasis: "Rookie",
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
    copyPrompt: "Copy MCP prompt",
    manualCopy: "Copy this install prompt manually",
    faq: "FAQ",
    login: "Log in",
    cta: "Get started",
    menu: "Open navigation menu",
    closeMenu: "Close navigation menu",
  },
  hero: {
    title: "Meet Rookie, your\u00a0team’s autonomous video\u00a0editor",
    subtitle:
      "Rookie explores your material, finds a story worth telling, and brings you ideas that change how you see your own work.",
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
      "From talking-head cuts and product launches to 3D motion explainers, find a style you like and make a similar film in Discover.",
    subtitleWithTemplates:
      "Look for the Template label in Discover or Templates. Swap in your footage and keep the pacing and layout.",
    items: [
      {
        id: "explainers-entropy-coffee",
        slug: "explainers-entropy-coffee",
        category: "Illustrated Science",
        title: "Why Spilled Coffee Never Un-Spills",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/explainers-entropy-coffee-8ad8b5fd.mp4`,
        posterUrl: `${DEMO_BASE}/explainers-entropy-coffee-poster-476a5a85.webp`,
      },
      {
        id: "product-promo-raycast-launch",
        slug: "product-promo-raycast-launch",
        category: "Product Launch",
        title: "Raycast — Your Shortcut to Everything",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-raycast-launch-8eaf84c8.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-raycast-launch-poster-9ae0b7aa.webp`,
      },
      {
        id: "explainers-ai-video-benchmark",
        slug: "explainers-ai-video-benchmark",
        category: "9:16 3D Data Story",
        title: "Why 82% of AI Videos Fail",
        aspect: "9:16",
        videoUrl: `${DEMO_BASE}/explainers-ai-video-benchmark-60e808eb.mp4`,
        posterUrl: `${DEMO_BASE}/explainers-ai-video-benchmark-poster-62b4d441.webp`,
      },
      {
        id: "ads-creator-fortitude-talking-head",
        slug: "ads-creator-fortitude-talking-head",
        category: "9:16 Cutout Talking-Head",
        title: "Mental Fortitude — Visual Talking-Head",
        aspect: "9:16",
        videoUrl: `${DEMO_BASE}/ads-creator-fortitude-talking-head-8a7ef2e2.mp4`,
        posterUrl: `${DEMO_BASE}/ads-creator-fortitude-talking-head-poster-688cd343.webp`,
      },
      {
        id: "product-promo-nothing-brand",
        slug: "product-promo-nothing-brand",
        category: "Hardware Brand Film",
        title: "Nothing — Remember When Tech Was Fun?",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-nothing-brand-21d50af8.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-nothing-brand-poster-8c8028a3.webp`,
      },
      {
        id: "ads-creator-kova-one-ad",
        slug: "ads-creator-kova-one-ad",
        category: "9:16 Performance Ad",
        title: "KOVA ONE — Minimalist ANC Headphones Ad",
        aspect: "9:16",
        videoUrl: `${DEMO_BASE}/ads-creator-kova-one-ad-96341262.mp4`,
        posterUrl: `${DEMO_BASE}/ads-creator-kova-one-ad-poster-58fa4dbb.webp`,
      },
      {
        id: "product-promo-polymarket-walkthrough",
        slug: "product-promo-polymarket-walkthrough",
        category: "Live Data Platform",
        title: "Polymarket — Every Future Has a Price",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-polymarket-walkthrough-5923e40c.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-polymarket-walkthrough-poster-18d2ec16.webp`,
      },
      {
        id: "ads-creator-doomscrolling-talk",
        slug: "ads-creator-doomscrolling-talk",
        category: "Editorial Talking-Head",
        title: "Why Scrolling Drains Your Energy",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/ads-creator-doomscrolling-talk-18190da1.mp4`,
        posterUrl: `${DEMO_BASE}/ads-creator-doomscrolling-talk-poster-cfb2f11a.webp`,
      },
      {
        id: "product-promo-mira-launch",
        slug: "product-promo-mira-launch",
        category: "SaaS 3D Launch",
        title: "Mira — Build Anything at 100x",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/product-promo-mira-launch-a92e042c.mp4`,
        posterUrl: `${DEMO_BASE}/product-promo-mira-launch-poster-39e59324.webp`,
      },
      {
        id: "explainers-lost-in-middle",
        slug: "explainers-lost-in-middle",
        category: "3D & D3 Science",
        title: "Lost in the Middle — Context Limits",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/explainers-lost-in-middle-03c2ddaf.mp4`,
        posterUrl: `${DEMO_BASE}/explainers-lost-in-middle-poster-c7f00c08.webp`,
      },
      {
        id: "vlog-24-hours-montage",
        slug: "vlog-24-hours-montage",
        category: "Cinematic Beat Montage",
        title: "24 Hours — Cinematic Beat Montage",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/vlog-24-hours-montage-59596592.mp4`,
        posterUrl: `${DEMO_BASE}/vlog-24-hours-montage-poster-87f1f0fe.webp`,
      },
      {
        id: "explainers-ai-attention",
        slug: "explainers-ai-attention",
        category: "3D Optical Explainer",
        title: "How AI Reads Between the Lines",
        aspect: "16:9",
        videoUrl: `${DEMO_BASE}/explainers-ai-attention-e2851e5e.mp4`,
        posterUrl: `${DEMO_BASE}/explainers-ai-attention-poster-1008acab.webp`,
      },
    ],
  },
  craft: {
    titleLead: "One photo, two edits.",
    titleMuted: "One note changes the opening shot.",
    speaker: "You",
    proposal: "I’d set the title across his black jacket. White on black, so the first thing you read is STEREO.",
    note: "Keep the title, but I want people to notice his eyes first.",
    response: "Let’s come in closer and move the title behind him. Now he’s looking right at you.",
    frame: "Opening frame",
    original: "Original",
    revised: "Revised",
    originalAlt: "A man wearing headphones faces the camera. STEREO stretches across his black jacket.",
    revisedAlt: "A closer portrait draws attention to his eyes. STEREO sits behind him.",
    headline: "STEREO",
  },
  crew: {
    titleLead: "Meet Rookie’s crew.",
    titleMuted: "Six perspectives on your story.",
    roles: [
      {
        id: "director",
        title: "Director",
        description:
          "Picks an opening shot from your footage and tells you why it’s worth starting there.",
      },
      {
        id: "compositor",
        title: "Motion Designer",
        description:
          "Slips the title behind a shoulder so your eyes stay on the person speaking.",
      },
      {
        id: "keyframes",
        title: "Editor",
        description:
          "Holds the shot a beat after her last word so you catch her smile.",
      },
      {
        id: "typography",
        title: "Colorist",
        description:
          "Keeps the warmth of late afternoon light while letting skin tones look natural.",
      },
      {
        id: "sound",
        title: "Sound Designer",
        description:
          "Lets you hear the ocean before you see it.",
      },
      {
        id: "qa",
        title: "Reviewer",
        description:
          "Checks key frames for distractions, like a caption covering someone’s expression.",
      },
    ],
  },
  bento: {
    titleLead: "Before the first cut.",
    titleMuted: "There’s a story to find.",
    cards: [
      {
        id: "direction",
        title: "Creative direction",
        description: "From a snowy ridge to a cup of tea. Rookie shows you the story it sees in your footage while you can still shape it.",
      },
      {
        id: "emotion",
        title: "Emotional storytelling",
        description: "One set of shots, three different moods. Hear how timing and music change the way a gift feels.",
      },
      {
        id: "compositing",
        title: "Motion design",
        description: "Type slips behind the subject and swings back into view, giving a flat portrait depth.",
      },
      {
        id: "grade",
        title: "Color grading",
        description: "Drag to see how warmer light changes the skin tones and the mood of the shot.",
      },
      {
        id: "qa-review",
        title: "Review",
        description: "Revisit each cut. If you want to leave people feeling warm, what deserves the last beat?",
      },
    ],
  },
  workflow: {
    titleLead: "Your call.",
    titleMuted: "Down to the frame.",
    request: "Let the ripples spread before the title comes in. Keep the music.",
    reply: "I held the shot half a second longer. Same music, same runtime.",
    versionLabel: "Compare versions",
    previewLabel: "Echo",
    preview: "Interactive demo",
    compare: "Replay changes",
    note: "Review note",
    timeline: "Seek in this cut",
    play: "Play film",
    pause: "Pause film",
    mute: "Mute",
    unmute: "Turn sound on",
    details: [
      { title: "Point to the moment", description: "Pause just before impact and mark the moment you want to keep." },
      { title: "Move one cut", description: "The title comes in at 5.5 seconds instead of 5. Now the ripples have time to spread." },
      { title: "Replay the change", description: "Watch both endings back to back or compare them at the same instant." },
    ],
  },
  faq: {
    eyebrow: "FAQ",
    title: "Short answers.",
    subtitle: "When to bring in Rookie, how to revise a cut and what costs credits.",
    items: [
      {
        id: "ai-native-engine",
        question: "How is Rookie different from connecting AI to After Effects, Premiere, or CapCut via MCP?",
        answer:
          "Bolting AI onto local desktop editors via MCP or plugins forces a model to operate human-designed UIs blind while you still install and license Adobe or CapCut locally. Rookie is an AI-native cloud engine with After Effects–class motion graphics, 3D typography, zero-credit subject matting, motion tracking, DaVinci-class film grading, and four-bus audio built directly into one timeline. No local editor install or external-editor MCP glue is needed—direct edits in Studio with sampled-frame QA, or optionally drive the same native engine from Claude Code or Codex.",
      },
      {
        id: "vs-agents",
        question: "If Codex or Claude can edit video with local tools, why pay for Rookie?",
        answer:
          "If you only need an export, local tools are enough. Rookie saves you time choosing takes, syncing sound and reviewing changes. For a product demo, Rookie matches the screen recording to the narration and lowers the music when you speak. When the interface changes, reopen the same cloud project, swap those few seconds of footage, keep the audio and compare both cuts.",
      },
      {
        id: "codex-setup",
        question: "How do I use Rookie with Codex to edit a video?",
        answer: "In Studio, copy the install prompt from Settings → API Keys → Documentation and paste it into Codex. Set ROOKIE_API_KEY in the host environment, restart Codex and ask it to list your Rookie projects. Once connected, you can create a project and delegate editing to Rookie. Delegated edits use Rookie models and may cost credits.",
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
    lineMuted: "What are you making?",
    lineStrong: "Let’s find the story with Rookie.",
    emphasis: "Rookie",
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
