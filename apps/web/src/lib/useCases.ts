import type { PublicRoutePath } from "@/components/public/PublicSiteChrome"

export type UseCaseSlug = "product-launch" | "talking-head" | "explainers" | "saas-demos"

export interface UseCaseStep {
  id: string
  tabEn: string
  tabZh: string
  titleEn: string
  titleZh: string
  bodyEn: string
  bodyZh: string
  detailEn: string
  detailZh: string
}

export interface UseCaseMetric {
  value: number
  prefix?: string
  suffixEn?: string
  suffixZh?: string
  labelEn: string
  labelZh: string
}

export interface UseCaseSpec {
  slug: UseCaseSlug
  path: Exclude<PublicRoutePath, "/" | "/engine" | "/desktop" | "/mcp" | "/gallery" | "/studio" | "/compare/ai-native-vs-editor-plugins" | "/terms" | "/privacy">
  seoTitle: string
  seoDescription: string
  navTitleEn: string
  navTitleZh: string
  badgeEn: string
  badgeZh: string
  headlineEn: string
  headlineZh: string
  leadEn: string
  leadZh: string
  starterPromptEn: string
  starterPromptZh: string
  featuredSlugs: readonly string[]
  metrics: readonly UseCaseMetric[]
  steps: readonly UseCaseStep[]
  highlightsEn: readonly { title: string; body: string }[]
  highlightsZh: readonly { title: string; body: string }[]
  faqsEn: readonly { q: string; a: string }[]
  faqsZh: readonly { q: string; a: string }[]
}

export const USE_CASES: Record<UseCaseSlug, UseCaseSpec> = {
  "product-launch": {
    slug: "product-launch",
    path: "/use-cases/product-launch",
    seoTitle: "AI Product Launch Videos from a Website URL — Rookie",
    seoDescription:
      "Turn a product URL, screenshots, or hardware renders into Apple/Raycast-grade launch films with 60fps web capture, OKLCH film color, 3D kinetic typography, and beat-locked four-bus audio.",
    navTitleEn: "Product Launch Films",
    navTitleZh: "产品发布会大片",
    badgeEn: "Use Case · Launch Films",
    badgeZh: "场景 · 产品发布会",
    headlineEn: "Turn a product URL into a launch film that feels crafted.",
    headlineZh: "贴上产品官网链接，策划一支发布会级新品大片。",
    leadEn:
      "Paste your landing page URL or drop in UI captures and hardware visuals. Rookie captures 60fps screens, aligns with you on the emotional arc and 5 style frames first, and cuts with built-in 3D motion, OKLCH grading, and four-bus sound.",
    leadZh:
      "贴上产品官网或丢进界面素材，Rookie 先采集 60fps 清晰画面、和你一起敲定编导稿与 5 帧风格帧，再用内置 3D 动效、OKLCH 电影调色与鼓点对齐的四轨混音完成交付。",
    starterPromptEn:
      "Capture our product landing page URL and direct a 45-second minimalist launch film. Let's align on the director script and style frames before cutting.",
    starterPromptZh:
      "帮我采集产品官网链接，策划一支 45 秒克制有质感的新品发布会大片，先出编导稿和 5 帧风格帧确认再开剪。",
    featuredSlugs: [
      "product-promo-raycast-launch",
      "product-promo-nothing-brand",
      "product-promo-mira-launch",
    ],
    metrics: [
      { value: 60, suffixEn: "fps", suffixZh: "fps", labelEn: "Native Playwright UI capture", labelZh: "原生 60fps 网页界面直采" },
      { value: 5, suffixEn: " frames", suffixZh: " 帧", labelEn: "Style frames before full cut", labelZh: "开剪前先看 5 帧风格帧" },
      { value: 16, prefix: "-", suffixEn: " LUFS", suffixZh: " LUFS", labelEn: "Broadcast four-bus sound mix", labelZh: "广播级四总线响度混音" },
    ],
    steps: [
      {
        id: "capture",
        tabEn: "1. Capture & Read",
        tabZh: "1. 采集与取证",
        titleEn: "Extract real 60fps UI & brand palette directly from your URL",
        titleZh: "直接从产品官网提取 60fps 真实界面与品牌色板",
        bodyEn:
          "Rookie reads your live site, captures clean viewport recordings and SVG/alpha assets, and derives a perceptually uniform OKLCH palette so your brand never turns into oversaturated AI slop.",
        bodyZh:
          "Rookie 自主浏览你的官网，采集清晰无压缩的界面画面与矢量/透明资产，并在 OKLCH 空间派生和谐品牌色板，杜绝廉价过饱和 AI 塑料感。",
        detailEn: "Zero manual screen-recorder setup · Supports desktop & mobile viewports",
        detailZh: "免手动录屏拼接 · 自动适配桌面端与移动端视口",
      },
      {
        id: "blueprint",
        tabEn: "2. Script & Style Frames",
        tabZh: "2. 过稿与风格帧",
        titleEn: "Approve the RAM-4 emotional arc & 5 style frames before cutting",
        titleZh: "开剪前先看 RAM-4 情绪蓝图与 5 张 1080p 风格帧",
        bodyEn:
          "Review the opening hook, narrative pacing on a D3 affective blueprint, and 5 real rendered style frames. Ask Rookie to linger longer on a hero interaction or shift the visual mood before spending render credits.",
        bodyZh:
          "先过编导稿、在 D3 情绪蓝图上确认节奏起伏，并审阅 5 张真实渲染的风格帧。不满意的开场或节奏在开剪前直接调整，绝不盲等开盲盒。",
        detailEn: "0 credits in Rookie Desktop with your own AI subscription",
        detailZh: "在 Rookie Desktop 挂载自有 AI 订阅，过稿共创 0 积分",
      },
      {
        id: "refine",
        tabEn: "3. Cut & Surgical Revisions",
        tabZh: "3. 剪辑与局部精修",
        titleEn: "Update a single UI beat without rebuilding the whole launch film",
        titleZh: "上线前 UI 改版？只换那 5 秒，原声与音乐原封不动",
        bodyEn:
          "Ship fast without re-editing from scratch. Circle a frame in LiveBench or upload a fresh 5-second recording; Rookie replaces only the target clip while preserving your narration, beat-synced score, and titles.",
        bodyZh:
          "发布会前夜按钮变了也不用重剪整片。在审片台框选或上传新版 5 秒录屏，Rookie 原位替换目标镜头，完整保留原声、鼓点配乐与手改标题。",
        detailEn: "Immutable v1/v2 versions · Hold B to A/B wipe compare",
        detailZh: "历史版本永久可回看 · 按住 B 键零延迟 A/B 对比",
      },
    ],
    highlightsEn: [
      {
        title: "No After Effects or Cinema 4D required",
        body: "3D spatial typography, Three.js PBR studio lighting, tactile grain, and Swiss dynamic grids render natively at 60fps in one cloud engine.",
      },
      {
        title: "Beat-locked four-bus soundtrack",
        body: "Dialogue, beat-onset-synced music with vacuum windows, SFX transients, and foley mix automatically without drowning your voiceover.",
      },
      {
        title: "Custom magazine cover PNG embedded in MP4",
        body: "Export generates a dedicated cover frame embedded as attached_pic so social feeds look crisp from frame zero.",
      },
    ],
    highlightsZh: [
      {
        title: "无需安装 AE 或 C4D",
        body: "3D 空间文字、Three.js 影棚 PBR 光照、胶片颗粒与瑞士动态网格全部在 60fps 云端引擎原生渲染。",
      },
      {
        title: "鼓点咬合的四总线原声混音",
        body: "旁白、鼓点对齐配乐（支持留白真空窗）、音效与环境音四路独立编排，高潮收放自如且绝不压人声。",
      },
      {
        title: "独立杂志级封面自动写入 MP4",
        body: "导出同步生成独立定制封面 PNG 并写入 MP4 文件头，发到 X / YouTube / 小红书首帧即高质感。",
      },
    ],
    faqsEn: [
      {
        q: "Can Rookie make a launch film if I only have a live website URL?",
        a: "Yes. Paste your product URL and Rookie captures real 60fps UI views, extracts brand typography/colors, proposes a script with 5 style frames, and lets you upload extra clips or logo files at any point.",
      },
      {
        q: "What if our product UI changes right before launch day?",
        a: "You do not need to re-edit the video. Open the same project, upload the updated recording (or press ⇧⌘6 in Rookie Desktop), and ask Rookie to replace only that time window while keeping narration, music, and titles untouched.",
      },
      {
        q: "How does Rookie avoid generic template-looking promo videos?",
        a: "Rookie aligns on story and visual world with you upfront, derives film-specific OKLCH color palettes, and renders bespoke HTML/WebGL/Three.js motion scenes rather than filling rigid preset boxes.",
      },
    ],
    faqsZh: [
      {
        q: "手头只有一个产品官网链接，没有现成视频素材也能做发布会大片吗？",
        a: "可以。贴上官网网址，Rookie 会自动采集 60fps 真实界面与视觉素材，先给出编导稿和 5 张风格帧；中途有新的录屏或产品图随时拖进对话补充即可。",
      },
      {
        q: "临近上线产品界面改版了，必须整条片子重剪吗？",
        a: "不用。回到同一个工程上传新版录屏（或在 Mac 桌面按 ⇧⌘6 重录几秒），告诉 Rookie 只换对应时间段，原声、配乐、字幕和你手改过的标题都会原样保留。",
      },
      {
        q: "怎么避免做出来的宣传片像千篇一律的套壳模板？",
        a: "Rookie 在开剪前先和你对齐叙事角度与视觉世界，基于你的品牌在 OKLCH 空间派生专属色板，并原生渲染定制动效与 3D 镜头，而非往死板模板里填字。",
      },
    ],
  },

  "talking-head": {
    slug: "talking-head",
    path: "/use-cases/talking-head",
    seoTitle: "AI Talking-Head & Creator Video Editing — Rookie",
    seoDescription:
      "Turn raw multi-take talking-head footage into crisp creator edits with best-take selection, zero-credit subject matting cutouts, word-timed kinetic captions, and distraction-free audio.",
    navTitleEn: "Talking-Head Cuts",
    navTitleZh: "口播与创作者精剪",
    badgeEn: "Use Case · Talking-Head",
    badgeZh: "场景 · 口播观点",
    headlineEn: "Select the best take, pace every pause, and cut like a seasoned editor.",
    headlineZh: "从多段口播里挑出最自然的一句，把观点剪出电影级节奏。",
    leadEn:
      "Drop in raw takes and B-roll. Rookie trims dead air at natural breath valleys, composites zero-credit subject cutouts behind bold typography, syncs word-level captions, and keeps your voice clean and front-and-center.",
    leadZh:
      "把原始口播和 B-roll 丢给 Rookie：自动对齐气口低谷剔除卡顿、用端侧零积分抠像做出破框文字纵深、逐词对齐动态字幕，并默认守住干净通透的人声表现。",
    starterPromptEn:
      "I have raw talking-head footage and B-roll. Select the most natural delivery, pace the cuts around breath valleys, add clean word-timed captions, and keep the audio natural without overpowering background music.",
    starterPromptZh:
      "我有一段原始口播和辅助素材，请帮我挑出表达最自然的一遍、按气口精剪节奏、做破框视觉强调与逐词字幕，保持纯人声质感不要喧宾夺主的 BGM。",
    featuredSlugs: [
      "ads-creator-fortitude-talking-head",
      "ads-creator-doomscrolling-talk",
      "vlog-24-hours-montage",
    ],
    metrics: [
      { value: 0, suffixEn: " credits", suffixZh: " 积分", labelEn: "Subject matting & cutout layers", labelZh: "人像破框抠像零积分" },
      { value: 50, suffixEn: "ms", suffixZh: "ms", labelEn: "Forced-aligned word caption accuracy", labelZh: "逐词时间戳字幕对齐精度" },
      { value: 8, suffixEn: " platforms", suffixZh: " 大平台", labelEn: "One-click prefill via Rookie Desktop", labelZh: "Desktop 一键预填分发" },
    ],
    steps: [
      {
        id: "select",
        tabEn: "1. Best-Take Selection",
        tabZh: "1. 挑句与气口精剪",
        titleEn: "Cut around breath valleys so speech never sounds chopped",
        titleZh: "贴合音频气口低谷下刀，绝不吃字或剪出机械卡顿",
        bodyEn:
          "Rookie analyzes speech transcripts and amplitude valleys together—picking the cleanest delivery across repeated takes and applying natural J/L-cuts when B-roll enters.",
        bodyZh:
          "Rookie 同时读取逐词转写与音频振幅低谷，从重复口播里挑出最自然的一遍，并在切入 B-roll 时自动做 J/L-cut 声画交错。",
        detailEn: "Atomic set_sequence editing · Automatic eye-line Y compensation on punch-ins",
        detailZh: "原子化实拍主干排轨 · 推近景别自动眼线垂直补偿",
      },
      {
        id: "visuals",
        tabEn: "2. Cutouts & Captions",
        tabZh: "2. 破框抠像与字幕",
        titleEn: "Zero-credit subject matting + safe-area word-timed captions",
        titleZh: "零积分人像破框纵深 + 防遮挡安全区逐词字幕",
        bodyEn:
          "Layer kinetic typography and visual evidence behind the speaker using built-in zero-credit matting, while keeping every subtitle locked to safe zones across 9:16 and 16:9.",
        bodyZh:
          "通过内置零积分主体抠像把关键词与图解自然放进人物背后，字幕全局统一样式并自动避开竖屏底部交互遮挡区。",
        detailEn: "Bilingual caption support · Clean pure-voice default (no noisy BGM)",
        detailZh: "支持中英双语字幕 · 真人口播默认纯人声加克制音效",
      },
      {
        id: "review",
        tabEn: "3. Highlight & Revise",
        tabZh: "3. 划词改稿与分发",
        titleEn: "Drag across any spoken phrase in LiveBench to adjust that moment",
        titleZh: "在文稿里拖选任意一句话，直接指派 Rookie 重剪该段落",
        bodyEn:
          "Click any word to jump straight to that millisecond, drag across a sentence to attach a revision pin (even by voice dictation), and hand the finished MP4 directly into Creator Ops for 8-platform prefill.",
        bodyZh:
          "点任意词瞬间跳播到该毫秒，拖选句子即可贴上修改批注（支持 0 积分语音口述）；审完一键送入 Desktop 运营台预填 8 平台发布。",
        detailEn: "0-credit voice dictation notes · Creator Ops 8-platform handoff",
        detailZh: "支持 0 积分语音口述批注 · 成片直通 8 平台预填分发",
      },
    ],
    highlightsEn: [
      {
        title: "Clean voice-first sound design",
        body: "Talking-head cuts default to crisp dialogue plus subtle foley accents—never burying your point under generic stock loops.",
      },
      {
        title: "No mid-film pacing fatigue",
        body: "RAM-4's <5ms structural sensor catches monotonous stretches so visual shifts and punch-ins land right when attention dips.",
      },
      {
        title: "Record & refine right from your Mac",
        body: "Use Rookie Desktop to read local camera cards or ⇧⌘6 screen recordings without uploading gigabytes of unused raw takes.",
      },
    ],
    highlightsZh: [
      {
        title: "克制通透的人声优先设计",
        body: "真人口播默认突出干净人声与点睛音效，绝不用俗套大音量循环配乐淹没你的表达。",
      },
      {
        title: "自动预防中段视觉疲劳",
        body: "RAM-4 的 <5ms 结构听诊会自动识别连续单调画面，在注意力滑落前自然引入景别变化或图解切入。",
      },
      {
        title: "Mac 桌面直读本地素材",
        body: "配合 Rookie Desktop 直接读取本机相机素材目录或 ⇧⌘6 录屏，无需把几个 G 的废片全传上云。",
      },
    ],
    faqsEn: [
      {
        q: "Does subject matting for behind-the-speaker typography cost extra credits?",
        a: "No. Rookie runs built-in MODNet/IS-Net subject matting with zero credits so you can layer headlines and visual cards behind the speaker freely.",
      },
      {
        q: "Can I edit a specific sentence without touching the rest of my talking-head video?",
        a: "Yes. Open the film in LiveBench, drag across the exact phrase in the synced transcript, and tell Rookie what to change—everything outside that window stays intact.",
      },
      {
        q: "Does Rookie support both 9:16 vertical shorts and 16:9 YouTube essays?",
        a: "Yes. Rookie supports 9:16, 16:9, 3:4, 4:5, and 1:1 with platform safe-zone telemetry so captions never collide with TikTok, Shorts, or Reels UI overlays.",
      },
    ],
    faqsZh: [
      {
        q: "口播里把大字放到人像背后的抠像效果会额外扣积分吗？",
        a: "不会。Rookie 内置端侧主体与物体抠像能力，完全 0 积分，可自由做出破框文字和视觉纵深。",
      },
      {
        q: "如果只想改其中一句话的画面或删掉一段口误，其余部分会乱吗？",
        a: "不会。在 LiveBench 审片台的逐字文稿里直接拖选那句话下达修改指令，范围外的镜头、原声与字幕全部保持不动。",
      },
      {
        q: "横屏 YouTube/B站 和竖屏短视频都支持吗？",
        a: "都支持，覆盖 16:9、9:16、3:4、4:5 与 1:1 画幅，并内置平台安全区检测防止字幕被按钮遮挡。",
      },
    ],
  },

  explainers: {
    slug: "explainers",
    path: "/use-cases/explainers",
    seoTitle: "AI Motion Graphics, 3D & Data Explainer Videos — Rookie",
    seoDescription:
      "Turn technical concepts, research papers, or financial PDFs into editorial motion explainers with D3 charts, Three.js 3D models, hand-drawn animations, and RAM-4 pacing.",
    navTitleEn: "Motion & Data Explainers",
    navTitleZh: "动效与数据科普",
    badgeEn: "Use Case · Explainers",
    badgeZh: "场景 · 动效科普",
    headlineEn: "Turn complex ideas and PDFs into editorial motion explainers.",
    headlineZh: "把硬核原理、论文与财报 PDF，变成杂志级动效科普短片。",
    leadEn:
      "From physics concepts and AI benchmarks to quarterly earnings PDFs, Rookie researches facts, renders crisp D3 charts, 3D models, and tactile illustrations at 60fps, and paces every reveal to narration.",
    leadZh:
      "无论是物理机制、AI 评测数据还是季度财报 PDF，Rookie 自主核对事实、以 60fps 原生渲染 D3 数据图表、3D 模型与手绘动效，让每个视觉揭示精准贴合旁白节奏。",
    starterPromptEn:
      "Turn this concept (or attached PDF report) into a 60-second editorial motion explainer with clear visual metaphors, D3 data charts, calm pacing, and bilingual captions.",
    starterPromptZh:
      "帮我把这个硬核概念（或附上的 PDF 报告）做成一支 60 秒杂志级动效科普片，配清晰数据图表、克制节奏与双语字幕，先过编导稿再开剪。",
    featuredSlugs: [
      "explainers-entropy-coffee",
      "explainers-ai-video-benchmark",
      "explainers-lost-in-middle",
      "explainers-ai-attention",
    ],
    metrics: [
      { value: 522, suffixEn: "+", suffixZh: "+", labelEn: "CC0 PBR 3D models built in", labelZh: "内置免 Key CC0 PBR 3D 模型" },
      { value: 60, suffixEn: "fps", suffixZh: "fps", labelEn: "Vector D3, SVG & WebGL motion", labelZh: "D3 / SVG / WebGL 原生 60fps" },
      { value: 5, prefix: "<", suffixEn: "ms", suffixZh: "ms", labelEn: "Structural pacing & clash audit", labelZh: "中段节奏与字幕穿帮体检" },
    ],
    steps: [
      {
        id: "research",
        tabEn: "1. Grounded Research",
        tabZh: "1. 考据与读表",
        titleEn: "Read PDFs, web sources, and data tables before writing a line",
        titleZh: "下笔前先读懂 PDF 财报、网页原文与真实数据",
        bodyEn:
          "Attach a PDF or URL—Rookie extracts page snapshots and structured figures, proposes an intuitive narrative hook, and aligns on visual world (editorial warm-paper, obsidian 3D, or hand-drawn).",
        bodyZh:
          "上传 PDF 或贴出参考链接，Rookie 自动提取页图与关键数字，提出清晰易懂的叙事切口，并与你确定视觉世界（暖白博物志、黑曜石 3D 或手绘插画）。",
        detailEn: "Real web search & visual page reading · Zero hallucinated chart axes",
        detailZh: "支持实时考据与网页视觉阅读 · 拒绝杜撰图表数据",
      },
      {
        id: "render",
        tabEn: "2. 2D/3D Native Motion",
        tabZh: "2. 2D/3D 原生动画",
        titleEn: "Combine D3 charts, Three.js PBR 3D, and Rough.js hand-drawn art",
        titleZh: "同一舞台融合 D3 图表、Three.js 3D 光场与手绘质感",
        bodyEn:
          "Every visual scene runs in Rookie's 60fps HTML/CDP runtime with full Three.js TSL post-processing, studio lighting, CC0 3D models, and D3 geometric layouts—never blurry AI-warped text.",
        bodyZh:
          "所有镜头均由 60fps HTML/CDP 内核原生矢量渲染，文字锐利零畸变，原生解放 Three.js 影棚光场、CC0 3D 资产与 D3 数据可视化。",
        detailEn: "Pixel-sharp typography · Automated subtitle-over-canvas clash check",
        detailZh: "矢量级锐利排版 · 自动检测字幕与 3D/Canvas 画面冲突",
      },
      {
        id: "sync",
        tabEn: "3. Narration-Locked Pacing",
        tabZh: "3. 词轴同步与审片",
        titleEn: "Lock every chart reveal and diagram callout to spoken words",
        titleZh: "让每条曲线升起和标注浮现，精准踩在旁白关键词上",
        bodyEn:
          "Forced alignment maps every narration word within 50ms, triggering chart builds, bilingual captions, and subtle foley cues right on the phrase—verified automatically against RAM-4 cognitive rhythm.",
        bodyZh:
          "通过 50ms 级强制词轴对齐，数据曲线与标注精准踩在旁白说出的那一拍，并由 RAM-4 认知节律传感器确保信息密度松弛有度。",
        detailEn: "Supports bilingual subtitles · Self-hosted voice or your own recording",
        detailZh: "原生支持中英双语字幕 · 可选 AI 旁白或现场录制你的原声",
      },
    ],
    highlightsEn: [
      {
        title: "Zero garbled text or hallucinated numbers",
        body: "Charts, equations, and callouts are rendered natively in vector HTML/SVG/WebGL rather than diffusion noise, so every number stays razor sharp.",
      },
      {
        title: "Full color-wheel artistic freedom",
        body: "Move effortlessly between warm natural-history paper, dark studio 3D optics, risograph print, or architectural blueprints—all calibrated in OKLCH.",
      },
      {
        title: "Surgical data & label updates",
        body: "Need to bump a Q4 revenue bar or tweak an equation at 0:18? Point to the timestamp and Rookie updates the exact visual object while keeping narration intact.",
      },
    ],
    highlightsZh: [
      {
        title: "彻底告别乱码文字与变形数字",
        body: "图表、公式与指标全部通过原生矢量 HTML/SVG/WebGL 渲染，而非扩散模型猜像素，每个数字都锐利准确。",
      },
      {
        title: "全色轮开放的视觉世界",
        body: "从暖白纸面博物志、暗室 3D 光学到手工版画与数据报告，全由 OKLCH 色彩管线精准保真。",
      },
      {
        title: "单个数字和图表随时局部改",
        body: "第 18 秒的营收柱子要改大一点或换个配色？直接框选或指明时间点，只改对应程序或对象，全片旁白与节奏零扰动。",
      },
    ],
    faqsEn: [
      {
        q: "Can Rookie build videos directly from a PDF report or research paper?",
        a: "Yes. Upload the PDF and Rookie automatically materializes page snapshots, reads key figures, and collaborates with you on a timed director script before rendering.",
      },
      {
        q: "Why do Rookie's data charts and text look sharper than text-to-video models?",
        a: "Text-to-video models approximate letters as pixels, causing morphing and typos. Rookie renders typography, D3 charts, SVG diagrams, and 3D models deterministically at 1080p@60fps.",
      },
      {
        q: "Can I add bilingual subtitles for international audiences?",
        a: "Yes. Rookie's structured SubtitleTrack natively aligns single or bilingual captions to spoken word timestamps with uniform global styling.",
      },
    ],
    faqsZh: [
      {
        q: "直接上传一份 PDF 财报或技术论文，Rookie 能做成视频吗？",
        a: "可以。上传 PDF 后 Rookie 会自动提取关键页图与数据，先和你敲定讲解主线、视觉风格和 5 张风格帧，确认后再进入制作。",
      },
      {
        q: "为什么 Rookie 做的图表和科普文字比文生视频清晰这么多？",
        a: "文生视频是用扩散噪点拼字，极易变形错字；Rookie 用 60fps 原生矢量引擎渲染文字、D3 图表、SVG 示意图与 3D 场景，清晰度达到电影母带水准。",
      },
      {
        q: "科普片支持中英双语字幕吗？",
        a: "原生支持。顶层结构化字幕轨一次性对齐全片词轴，双语字幕样式全局统一、绝不漂移或留空框。",
      },
    ],
  },

  "saas-demos": {
    slug: "saas-demos",
    path: "/use-cases/saas-demos",
    seoTitle: "Surgical SaaS Demo Updates & 5-Second Clip Swaps — Rookie",
    seoDescription:
      "Update a 5-second product UI clip in your SaaS walkthrough without re-recording voiceover, breaking timing, or losing manual title edits—in Studio or via Claude Code & Codex MCP.",
    navTitleEn: "Surgical SaaS Demos",
    navTitleZh: "SaaS 演示与五秒换镜",
    badgeEn: "Use Case · SaaS Demos",
    badgeZh: "场景 · SaaS 演示迭代",
    headlineEn: "Shipped a UI change? Swap the 5 seconds—keep everything else.",
    headlineZh: "产品界面又迭代了？只换那 5 秒演示，原声和节奏全部保住。",
    leadEn:
      "Traditional demo videos rot the day your checkout flow changes. Rookie stores every walkthrough as an editable, versioned cloud project so you can swap a single screen recording—in Studio, on Mac Desktop, or straight from Codex and Claude Code.",
    leadZh:
      "传统产品演示片只要改一个按钮就得重录重剪。Rookie 把每支演示片保存为带版本保护的可编辑云端工程，无论在 Studio、Mac 桌面还是 Claude Code / Codex 里，都能只换那 5 秒并保住你之前的所有心血。",
    starterPromptEn:
      "Swap only seconds 8 to 13 with my updated checkout screen recording. Keep my original narration, background music, and edited titles intact, and let me preview seconds 6 to 15 first.",
    starterPromptZh:
      "把第 8 到 13 秒换成新版付款录屏，保留我原来的旁白、配乐和手改过的标题，先给我看第 6 到 15 秒的前后切点预览。",
    featuredSlugs: [
      "product-promo-polymarket-walkthrough",
      "product-promo-raycast-launch",
      "ads-creator-kova-one-ad",
    ],
    metrics: [
      { value: 5, suffixEn: "s", suffixZh: " 秒", labelEn: "Surgical clip swap without full rebuild", labelZh: "五秒局部换镜免重剪全片" },
      { value: 0, suffixEn: " credits", suffixZh: " 积分", labelEn: "Direct MCP timeline & preview updates", labelZh: "MCP 直连换源与有声预览" },
      { value: 100, suffixEn: "%", suffixZh: "%", labelEn: "Out-of-range frames & audio preserved", labelZh: "范围外画面与原声零改动" },
    ],
    steps: [
      {
        id: "record",
        tabEn: "1. Capture Fresh UI",
        tabZh: "1. 重录新版界面",
        titleEn: "Record only the updated 5-second flow with ⇧⌘6 or Playwright",
        titleZh: "只需重录更新的 5 秒界面（⇧⌘6 录屏或 URL 直采）",
        bodyEn:
          "No need to re-record your full 2-minute walkthrough. Capture just the updated screen flow via Rookie Desktop's ⇧⌘6 hotkey, upload the clip, or let Rookie re-capture the live URL.",
        bodyZh:
          "不用重录整条 2 分钟讲解。在 Rookie Desktop 按 ⇧⌘6 只录新版付款流程这 5 秒，或贴上新网址让 Rookie 现场重采。",
        detailEn: "Zero full-project re-uploads · Direct local library handoff",
        detailZh: "免全片素材重传 · 本机录屏静默入库直用",
      },
      {
        id: "swap",
        tabEn: "2. In-Place Source Swap",
        tabZh: "2. 原位安全换源",
        titleEn: "Atomic UpdateClip swap with optimistic version locking",
        titleZh: "原子化原位换源 + 乐观版本锁，绝不覆盖手改内容",
        bodyEn:
          "Rookie swaps the target visual source in place—preserving every surrounding frame, narration track, music mix, and any manual title edits made in Studio. Stale-baseline writes are rejected automatically.",
        bodyZh:
          "底层原子化替换目标片段来源，范围外每一帧画面、原声音轨、混音比例和你在 Studio 里手改过的字号全部原样保留，旧基线写入自动拦截防互盖。",
        detailEn: "Works in Web Studio, Rookie Desktop, or via rookie_replace_recording MCP",
        detailZh: "Studio、Desktop 与 Claude Code / Codex MCP 三端通用",
      },
      {
        id: "verify",
        tabEn: "3. Cut-Point Playback",
        tabZh: "3. 切点复核与对比",
        titleEn: "Preview the exact cut window with sound and A/B wipe against v1",
        titleZh: "只回看前后 2 秒切点，按住 B 键与旧交付版瞬切对比",
        bodyEn:
          "Inspect seconds 6–15 with full audio instead of re-watching the whole video. Your previously shipped v1 MP4 remains permanently downloadable alongside v2.",
        bodyZh:
          "直接有声回看 6–15 秒核对两个切点衔接，省下反复通看全片的时间；之前发给客户的 v1 成片与 v2 并存留档，随时可回取。",
        detailEn: "Immutable v1 / v2 outputs · Upfront credit quote before final MP4 export",
        detailZh: "v1 / v2 成片永久独立归档 · 正式导出前透明报价",
      },
    ],
    highlightsEn: [
      {
        title: "Studio ↔ Personal Agent relay",
        body: "Tweak a title in Studio, then ask Codex or Claude Code to swap a recording via zero-credit MCP—no re-uploading, re-explaining, or lost manual edits.",
      },
      {
        title: "Cached rendering for unchanged scenes",
        body: "Dual scene + audio digest caching skips re-rendering untouched segments so targeted updates finish fast.",
      },
      {
        title: "Honest cost boundary",
        body: "Local FFmpeg trims are free—use them when you only need a quick cut. Rookie pays for itself when keeping multi-track demos fresh over dozens of releases.",
      },
    ],
    highlightsZh: [
      {
        title: "Studio 与个人 Agent 双向接力",
        body: "在 Studio 手改完标题，回到 Claude Code / Codex 用零积分 MCP 接着换镜，无需重传素材、重述需求，更不会冲掉手改记录。",
      },
      {
        title: "未改动片段命中双缓存加速",
        body: "画面与音频双摘要缓存机制自动跳过未改动的分段，局部更新预览与导出飞快。",
      },
      {
        title: "诚实透明的价值边界",
        body: "如果只是简单裁剪导出，本地免费工具就够了；当你的产品频繁迭代、需要保住多轨原声与历史交付反复续改时，Rookie 帮你省下成倍返工时间。",
      },
    ],
    faqsEn: [
      {
        q: "Will swapping a 5-second screen recording disturb my narration or music mix?",
        a: "No. Rookie replaces only the targeted silent visual clip in place, preserving the decoded audio mix, surrounding frames, subtitles, and any manual edits outside that range.",
      },
      {
        q: "Can my coding agent (Codex / Claude Code) perform the swap automatically after a PR merges?",
        a: "Yes. Using Rookie's project-scoped Remote MCP (0 Rookie credits for direct editing and preview), your agent can upload a fresh recording, run rookie_replace_recording, and hand you a versioned studio_url to review.",
      },
      {
        q: "What happens to the v1 MP4 we already sent to customers?",
        a: "Every exported output is immutable. Creating v2 never overwrites or breaks links to v1—you can inspect, A/B compare, or re-download both versions anytime.",
      },
    ],
    faqsZh: [
      {
        q: "只换 5 秒录屏，会影响全片旁白、混音或我之前改过的标题吗？",
        a: "不会。Rookie 在底层原位替换目标视觉片段，范围外的每一帧画面、音轨混音、字幕以及你在 Studio 里手动调过的标题全部完好保留。",
      },
      {
        q: "能让我的 Claude Code / Codex 在发版后自动替我完成换镜吗？",
        a: "可以。通过工程级 Remote MCP（直连编辑与预览 0 Rookie 积分），你的 Agent 可以上传新录屏、调用原位换源并返回带版本号的 Studio 预览链接供你审片。",
      },
      {
        q: "之前已经发给客户或挂在官网的 v1 成片会被覆盖掉吗？",
        a: "不会。每次正式导出都绑定不可变版本，生成 v2 绝不会破坏 v1，你可以在审片台随时 A/B 对比或重新下载任意一版。",
      },
    ],
  },
}

export const USE_CASE_LIST: readonly UseCaseSpec[] = [
  USE_CASES["product-launch"],
  USE_CASES["talking-head"],
  USE_CASES["explainers"],
  USE_CASES["saas-demos"],
]
