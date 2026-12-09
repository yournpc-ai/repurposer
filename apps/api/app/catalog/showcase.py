"""Database-backed showcase demos catalog for the Home gallery.

Rows live in ``showcase_demos`` and are ordered by ``sort_order ASC, created_at DESC``.
Adding, reordering, featuring, or hiding demos is a pure database operation —
no frontend code change or redeploy is required.
"""

from __future__ import annotations

import asyncio
import re
from pathlib import Path

import httpx
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.tables import ShowcaseDemo
from app.providers import storage

DEMO_TOS_BASE = "https://repurposer.tos-ap-southeast-1.volces.com/demo/outputs"

SHOWCASE_SECTIONS = {
    "holiday": ("year-in-review", "holiday-cards"),
    "product-promo": ("beat-launch", "walkthrough", "brand-story"),
    "visual-craft": ("motion-design", "visual-effects"),
    "ads-creator": ("performance-ads", "visual-talks"),
    "explainers": ("concepts", "data-stories"),
    "vlog": ("travel", "fitness", "everyday"),
}
CATEGORY_FOR_SECTION = {section: family for family, sections in SHOWCASE_SECTIONS.items() for section in sections}


SHOWCASE_PRESENTATION = {
    "visual-craft-3d-type-sculpture": (
        "3D kinetic type", "3D 文字空间雕塑",
        "Turn giant typography itself into 3D spatial architecture—wrap 4096px high-contrast type onto a rotating cylinder, snap-flip a twisted polarity-inverting ribbon, zoom through a giant letter D into a four-wall text tunnel, flash a cobalt-blue perspective stack, and land on a crisp lockup.",
        "让文字本身成为 3D 空间雕塑：4096px 印刷级高反差巨字包裹旋转 3D 圆柱、单轴 90° 反相翻折文字丝带、穿巨型字母 D 孔洞直冲四壁纵深文字隧道、亮白透视字阵单点钴蓝，最终重拍干净落版。",
    ),
    "visual-craft-swiss-90-type": (
        "Swiss 90° type", "90° 瑞士建筑排版",
        "Drive 60fps architectural Swiss typography on warm paper, jet black, and a single Swiss-red accent—90° vertical chase, 12x4 hairline grid, single-axis split-flap flip, hard-cut inverted opposing marquee, and a crisp native lockup.",
        "60fps 瑞士建筑感动态排版，暖纸白底配纯黑字与单点瑞士红：90° 竖排垂直追字、12×4 细网格红块跳拍、单轴 90° 实体翻牌、硬切黑底反相交错字墙与暖纸原生落版。",
    ),
    "visual-craft-zh-kinetic-manifesto": (
        "Chinese beat type", "中文高能宣言快字",
        "Cut 18 beat-locked Chinese manifesto hits in 9:16 vertical—heavy side-slam collisions, one crimson anchor per frame, a 7-row full-bleed outline marquee, 1-frame white strobe inversions, and a bold native lockup.",
        "9:16 竖屏 18 拍全中文高能鼓点宣言：侧向刚体撞击砸字、每帧单点炽红锚、7 行全幅空心描边字墙、1 帧白底反相闪切与可编辑原生落版。",
    ),
    "visual-craft-kinetic-type-showreel": (
        "Pure kinetic type", "纯文字动力学",
        "Zero filler backgrounds—drive the full 15s on beat-locked word swaps, rigid-body word collision, per-letter variable-font weight waves, an opposing 4-row outline marquee, and a zoom-through letter O into a crisp brand lockup.",
        "零无关背景特效，全片 15 秒以文字本身为主角：鼓点闪电换词、词际刚体撞击顶飞、逐字可变字重波浪、四行交错空心描边文字墙与巨型字母 O 穿镜转场，最终干净落版。",
    ),
    "visual-craft-neo-ink-poster": (
        "Neo ink poster", "当代东方海报",
        "Frame a vertical 9:16 gallery poster on warm rice paper and deep ink—sharp baseline clip-rise typography, crimson seal accents, and giant native Chinese letters acting as a live track matte over flowing light ribbons.",
        "9:16 竖屏当代美术馆展陈气质，宣纸米白与徽墨黑高反差切场、锋利基线切字与朱砂方印点睛，高潮以可编辑原生中文大字作为轨道遮罩镂空透出底层流光墨韵。",
    ),
    "visual-craft-motion-showreel": (
        "Motion study", "动态字形实验",
        "Reveal the opening title over architecture, cut light and shadow against a moving grid, then open the frame onto Earth.",
        "让大标题在建筑光影中逐字显现，用动态网格编排第二幕，沿对角线切入地球远景。",
    ),
    "visual-craft-split-match": (
        "Circular match cuts", "圆形匹配剪辑",
        "Match two round details across the cut. Ramp the footage into the shutter click and open the next shot in strips.",
        "用两处圆形细节衔接镜头，沿快门声加速推进，再用百叶窗式条带展现下一幕。",
    ),
    "vlog-cafe-split": (
        "Café film diary", "咖啡馆胶片日记",
        "Pair the moving café detail with a still life in a split frame. Slow the movement under a bilingual title.",
        "把咖啡馆的动作细节与静物照片并置在竖屏里，慢放一个动作，配上双语小标题。",
    ),
    "explainers-sky-blue": (
        "Hand-drawn science", "英文手绘科普",
        "Walk through a single causal chain on warm paper—hand-drawn diagrams, handwritten labels, English voiceover, and crisp word-by-word captions.",
        "暖白纸面连续手绘图解，用一条清晰因果链配英文旁白、手写标注与逐词高亮字幕讲透一个科学原理。",
    ),
    "explainers-visual-talk": (
        "Illustrated talk", "原声图解",
        "Keep the speaker's own voice clear. Bring in one keyword and an illustrated cutaway exactly when the idea is mentioned.",
        "保留讲解者原声并压低配乐，在提到核心概念时同步亮出关键词和配图。",
    ),
    "product-promo-flagship-launch": (
        "Hardware editorial", "硬件发布特写",
        "Open on the turntable, follow the stylus into the groove, then show the record size and the piece printed on its label.",
        "从唱盘硬件切入，跟随唱针进入音槽，收尾呈现唱片规格与盘标曲目。",
    ),
    "product-promo-pulseflow-launch": (
        "Minimal app launch", "极简 App 发布",
        "Zero external footage—cut five acts to measured beats with emerald pulse graphics, dark glass scheduling UI, a breathing 25:00 focus ring, a 3-column feature lockup, and a crisp launch CTA.",
        "零外部素材，全程代码动效踩实测重拍：翡翠脉冲开场、暗黑玻璃态极速日程界面、25:00 同心呼吸专注环、三栏能力并置与 App Store 胶囊落版。",
    ),
    "product-promo-shaders-launch": (
        "Website & shader launch", "产品发布与动态视觉",
        "Open with a procedural WebGPU particle orb, cut on the beat into real desktop product footage, show frosted shader variations and split-screen live code, and close on a crisp narrated brand lockup.",
        "用代码自绘 WebGPU 粒子光球开场，踩节拍硬切真实桌面产品操作录屏，穿插磨砂光球阵列与左图右码分屏，配英文旁白、逐词字幕与卡点微音效收束品牌落版。",
    ),
    "product-promo-linear-launch": (
        "Minimal SaaS launch", "极简 SaaS 产品发布",
        "Pair crisp English narration with dark minimalist UI motion, real scrolling workspace proof, and sharp typographic beats.",
        "以克制英文旁白搭配暗黑极简界面动效、真实工作流滑屏演示与利落排版重拍。",
    ),
    "product-promo-polymarket-walkthrough": (
        "Live data & UI showcase", "实录数据平台演示",
        "Alternate live website screen captures with Swiss kinetic type walls, animated live market cards, and a 100-tick mechanical probability dial synced to crisp narration and micro UI clicks.",
        "交替穿插真实官网滑屏录屏、瑞士风逐行文字墙、实时市场数据动效卡与 100 刻度机械概率表盘，配英文旁白与清脆 UI 卡点微音效。",
    ),
    "product-promo-starbucks-holiday": (
        "Cinematic brand film", "电影感品牌大片",
        "Weave warm cinematic atmosphere footage with crisp brand-color split product cards, vinyl & gifting cutaways, and a slow-motion hero pour set to a holiday waltz.",
        "将电影级实拍氛围镜头与品牌色分屏单品卡、黑胶唱机与丝带礼盒空镜交织，以慢动作倾奶旋涡收尾，配温暖节日华尔兹音乐。",
    ),
    "product-promo-airbnb-brand": (
        "Minimal brand motion", "极简动态品牌片",
        "Rebuild the brand's signature search pill and icons on pure white, punch into coral-red and ink polarity flips with variable-weight kinetic type, split the frame like an opening door, count up proof numbers with 3D dot-globe and tile grids, and land back on white with 26 beat-synced micro SFX.",
        "零外部实拍，在纯白画布像素级重绘品牌标志性搜索胶囊，踩拍切入珊瑚红与墨黑反相大字、可变字重变形、双开门物理推场、点阵地球与热力格阵数字实证，配 26 处微音效收束纯白落版。",
    ),
    "product-promo-stripe-demo": (
        "Interactive UI & data demo", "交互界面与金融演示",
        "Rebuild interactive checkout clicks, live revenue dashboards, multi-currency flips, subscription tables, cross-border transfer arcs, and 99.999% uptime meters in crisp native code synced to English narration and 12 micro UI SFX.",
        "零外部视频生成，用原生代码高精重建交互结账点击、实时营收大盘、135+ 币种切换、订阅计费表、跨境资金流与 99.999% 稳定率刻度条，配英文旁白与 12 处清脆 UI 微音效。",
    ),
    "product-promo-nothing-brand": (
        "Hardware & dot-matrix film", "硬件与点阵工业大片",
        "Pair official monochrome & editorial hardware photography with procedural dot-matrix particle typography, high-voltage yellow flash cards, crisp English narration, and 13 beat-synced industrial SFX.",
        "将官网真实硬件工业特写与时尚大片图、程序化点阵粒子排版、高能明黄反相闪切、英文旁白与 13 处工业质感微音效融为一体，零付费生成直出硬件品牌大片。",
    ),
    "product-promo-kaggle-editorial": (
        "Warm editorial", "暖纸社论",
        "Use warm paper, an editorial grid and square framing. Cut headlines to the music without narration.",
        "暖纸色方幅配社论网格，让标题跟随鼓点切换，全程只留配乐。",
    ),
    "vlog-discover-uk-montage": (
        "Beat photo montage", "高能旅拍蒙太奇",
        "Turn 13 still travel photos into an 18.5-second beat-locked montage—open on frame zero with a Royal Guard zoom-out and bold title, alternate clean location tags with an Oxford/Bath diagonal split-screen, drive high-density rhythm bursts, and land on a cutout guard over pure black.",
        "把 13 张旅行静图剪成 18.5 秒高能卡点蒙太奇：第 0 帧皇家卫兵特写拉镜与大字开场，清爽地点角标与牛津/巴斯对角斜切分屏交替推进，踩重拍高频连闪，最终纯黑极简落版配全彩卫兵抠像。",
    ),
    "vlog-sojourn-japan": (
        "Film travel vlog", "胶片旅拍",
        "Open with fast beat cuts and a clean title, slow down the scenic middle clip, float one centered rounded vertical inset over moving footage, and finish with Fuji film tones and soft bloom.",
        "开场三连快切叠片名，中段景致局部慢放，用居中圆角竖屏画中画叠加行进画面，全片套用富士日系胶片调色与柔光收尾。",
    ),
    "visual-craft-swiss-grid": (
        "Swiss dynamic grid", "瑞士动态网格",
        "Frame the footage inside a warm paper 3x3 hairline grid with red accent dots that breathe on the beat, then cut to a blurred full-bleed backdrop with a crisp center viewport and frosted caption bar.",
        "暖白纸面 3×3 细线红点网格随鼓点呼吸缩放视口，中段切入模糊满屏底片叠中央清晰视口与磨砂信息条，配克制律动鼓点。",
    ),
    "product-promo-legitevi": (
        "Product launch", "产品发布",
        "Open on the product, move into a short demo and land on one clear call to action.",
        "从产品特写切入，接一段界面演示，结尾只留一个行动提示。",
    ),
    "product-promo-oxvalue-swiss": (
        "Swiss walkthrough", "瑞士极简演示",
        "Use a Swiss grid, generous margins and one screen detail per beat.",
        "用瑞士网格留白排版，每一拍聚焦一个操作细节。",
    ),
    "ads-creator-kova-one-ad": (
        "9:16 performance ad", "9:16 信息流转化广告",
        "Open on noisy-restaurant pain with an ambient L-cut, cut into a 3s quiet-seal ring, drop to a full-screen -45 dB adaptive ANC radar proof and 48H battery gauge over studio macro footage, and land on a crisp $249 risk-free trial CTA.",
        "嘈杂餐厅痛点 L-Cut 开场，接 3 秒静音环特写、全屏代码自绘 -45 dB 自适应降噪实证与 48H 续航电量条，搭配棚拍微距与 $249 30 天无忧试用强转化 CTA。",
    ),
    "ads-creator-fortitude-talking-head": (
        "Visual talking-head", "破框与代码 B-roll 口播",
        "Keep pure voice with zero BGM and 13 restrained accents—alternate tight jump cuts, full-screen code-authored B-roll metaphors on J/L-cut pacing, a pop-out cutout with rolling follower counter, and a bare-camera emotional ending.",
        "纯人声无 BGM 配 13 处克制微音效：融合去气口跳剪、3 段全屏代码动态隐喻 B-roll（J/L-Cut 声画交错）、破框人物抠像加滚动涨粉计数器，最后 4 秒卸妆回归纯真人眼神收口。",
    ),
    "ads-creator-creator-cut-zh": (
        "High-retention ZH cut", "高完播中文商业口播",
        "Open with a blurred backdrop and crisp circular PiP hook, cut pauses tight on pure voice with 3-step punch-ins, slide in structured takeaway cards, layer a real-time cutout beside animated points, and close cleanly on a follow CTA.",
        "虚化底片加完整头肩圆框画中画钩子开场，纯人声去气口配 3 档景别微跳、结构化要点卡片、透明人像抠像叠加方法论清单与黑底圆框关注收尾。",
    ),
    "holiday-2026-story-journal": (
        "2026 Holiday Collage Zine", "2026 圣诞动态拼贴画册",
        "Open on warm archival cotton paper with a pet medallion and crimson wax seal, turn through six beat-synced seasonal spreads pairing full-bleed photo backdrops, 3D angled cards, distinct circular highlights, playful holiday stickers, and personal handwritten memories, and close on a glowing animated crimson pine-garland finale with twinkling fairy lights, warm bokeh, heartfelt blessing, and a 12-photo contact strip.",
        "暖棉纸与火漆红印封面开场，随华尔兹重拍翻开六幕四季与圣诞实拍跨页——每幕融合满屏氛围底图、大倾角 3D 卡片、独立圆章特写、节日手绘贴纸与真实回忆手写注，最终以暖灯闪烁的圣诞红松枝花环、流动丝带微光、年终寄语与 12 格年度缩略带温润落版。",
    ),
    "holiday-2026-cinema-montage": (
        "365 Days Cinema Montage", "365 天电影故事混剪",
        "Weave living B-roll and poetic 1-line story subtitles with rapid full-bleed seasonal cuts, razor-thin edge-to-edge 2-up and 4-up cinema split screens under a center-locked 2026 anchor, slow down on a snowy café window, and finish on a minimalist obsidian-gold title card.",
        "用实拍动态 B-roll 与克制单行故事字幕穿插满屏四季快切、4px 炭黑遮幅缝的满屏无边距 2/4 分屏与中轴大号 2026 钉子，在雪夜咖啡馆窗景处骤然慢放，以极简暖黑金尘埃落版收尾。",
    ),
    "holiday-champagne-gold-gala": (
        "Champagne Gold Gala", "香槟金烟花圣诞贺卡",
        "Set an imperial emerald velvet stage with a glowing filament Christmas tree and swaying ornaments, dissolve into obsidian gold cascading willow fireworks with specular bokeh and dendritic snowflakes, and close on embossed champagne-gold typography set to a European holiday waltz.",
        "深松绿绒面光丝圣诞树与摇曳挂饰开场，叠化进入黑金柳叶瀑布烟花与大光斑散景，配欧陆管弦华尔兹收束浮雕香槟金双行贺词与手写署名。",
    ),
    "holiday-crimson-velvet-garland": (
        "Crimson Velvet Garland", "皇家绯红丝绒贺卡",
        "Frame ruby-crimson velvet with procedural pine boughs, holly berries, and warm fairy lights, glide across a moonlit sapphire winter sky with a Santa sleigh silhouette, and unroll a gold-stitched crimson satin ribbon carrying the greeting and personal sign-off.",
        "皇家绯红丝绒外框环绕程序化松枝浆果与暖黄灯串，中段转入蓝调雪夜满月驯鹿雪橇剪影，收尾展开金线缝边红丝绒缎带承托贺词与署名。",
    ),
}

# Published rows may still carry the original curation identifiers. Translate on read
# so an upgrade or downgrade never rewrites an operator's section assignment.
SECTION_ALIASES = {
    "festive": "holiday-cards",
    "holiday": "holiday-cards",
    "christmas": "holiday-cards",
    "annual-recap": "year-in-review",
    "recap": "year-in-review",
    "opinion-talking-head": "visual-talks",
    "interviews": "visual-talks",
    "talking-head": "visual-talks",
    "feed-ad": "performance-ads",
    "performance-ad": "performance-ads",
    "research-report": "data-stories",
    "announcements": "motion-design",
    "opinions": "motion-design",
    "places": "everyday",
    "layered-masks": "visual-effects",
    "split-match": "visual-effects",
    "product-launch": "beat-launch",
    "website": "brand-story",
}


DEFAULT_SHOWCASE_DEMOS: tuple[dict, ...] = (
    {
        "slug": "visual-craft-3d-type-sculpture",
        "section": "motion-design",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/visual-craft-3d-type-sculpture-5f00a224.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/visual-craft-3d-type-sculpture-poster-5d515b94.webp",
        "title": "3D Kinetic Typography — Spatial Sculpture",
        "title_zh": "3D 字体空间雕塑 Showreel",
        "prompt": (
            "Make a 16-second 3D kinetic typography sculpture showreel for [brand name or 4 short keywords]\n"
            "Style & craft (optional): [optional:4096px high-contrast type wrapped onto a 3D rotating cylinder, polarity-inverting twisted ribbon, zoom-through letter D into a 4-wall text tunnel, cobalt-blue perspective stack]"
        ),
        "prompt_zh": (
            "为 [品牌名或 4 个核心关键词] 做一支 16 秒 3D 文字空间雕塑动效 Showreel\n"
            "风格与手法（可选）：[optional:4096px 印刷级高清文字包裹旋转 3D 圆柱、单轴 90° 反相翻折丝带、穿巨型字母孔洞直冲四壁文字隧道、亮白透视字阵单点钴蓝]"
        ),
        "featured": True,
        "sort_order": 5,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "visual-craft-swiss-90-type",
        "section": "motion-design",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/visual-craft-swiss-90-type-4b6a232f.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/visual-craft-swiss-90-type-poster-11dc9da6.webp",
        "title": "Axis & Structure — 90° Swiss Architectural Type",
        "title_zh": "秩序与转折 · 90° 建筑感瑞士动态排版",
        "prompt": (
            "Make a 15-second 60fps 90-degree Swiss architectural kinetic typography film for [brand name or architectural keywords]\n"
            "Style & craft (optional): [optional:Warm paper, jet black & single Swiss-red accent, 90° vertical chase, 12x4 hairline grid, single-axis split-flap flip, hard-cut inverted outline marquee]"
        ),
        "prompt_zh": (
            "为 [品牌名或核心概念词] 做一支 15 秒 60fps 建筑感瑞士动态排版短片\n"
            "风格与手法（可选）：[optional:暖纸白底配纯黑字与单点瑞士红、90° 竖排垂直追字、12×4 细网格、单轴 90° 翻牌、硬切黑底反相交错字墙]"
        ),
        "featured": False,
        "sort_order": 16,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "visual-craft-zh-kinetic-manifesto",
        "section": "motion-design",
        "aspect": "9:16",
        "video_url": f"{DEMO_TOS_BASE}/visual-craft-zh-kinetic-manifesto-769ff542.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/visual-craft-zh-kinetic-manifesto-poster-ecefe912.webp",
        "title": "Don't Blink — Chinese High-Energy Manifesto",
        "title_zh": "别眨眼 · 9:16 全中文高能宣言快字",
        "prompt": (
            "Make a 15-second vertical 9:16 high-energy Chinese kinetic typography manifesto for [brand or creator name]\n"
            "Style & craft (optional): [optional:18 beat-locked slam cuts, rigid-body collisions, single crimson accent per frame, 7-row outline marquee, 1-frame white strobe inversions, crisp native lockup]"
        ),
        "prompt_zh": (
            "为 [品牌名或创作者署名] 做一支 15 秒 9:16 竖屏全中文高能快节奏宣言片\n"
            "风格与手法（可选）：[optional:18 拍鼓点爆击硬切、词际刚体撞击、单帧单炽红锚、7 行全幅描边字墙、1 帧白底反相闪切与可编辑落版]"
        ),
        "featured": False,
        "sort_order": 7,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "visual-craft-kinetic-type-showreel",
        "section": "motion-design",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/visual-craft-kinetic-type-showreel-3cbf60f2.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/visual-craft-kinetic-type-showreel-poster-b0317406.webp",
        "title": "Pure Kinetic Typography — Showreel",
        "title_zh": "纯文字高能动力学 Showreel",
        "prompt": (
            "Make a 15-second pure kinetic typography showreel for [brand name or short manifesto]\n"
            "Style & craft (optional): [optional:Beat-locked word swaps, rigid-body word collisions, per-letter variable-font weight waves, opposing outline marquee, zoom-through letter transition, acid-yellow accent on black]"
        ),
        "prompt_zh": (
            "为 [品牌名或核心宣言] 做一支 15 秒极致炫技的纯文字动效 Showreel\n"
            "风格与手法（可选）：[optional:文字本身即主角、鼓点闪电换词、词际物理撞击推挤、逐字可变字重波浪、四行实心与空心描边文字墙、穿字母转场与黑底酸性黄强反差]"
        ),
        "featured": True,
        "sort_order": 10,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "visual-craft-neo-ink-poster",
        "section": "motion-design",
        "aspect": "9:16",
        "video_url": f"{DEMO_TOS_BASE}/visual-craft-neo-ink-poster-2a36dca3.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/visual-craft-neo-ink-poster-poster-34ddab71.webp",
        "title": "Order & Light — Neo Ink Dynamic Poster",
        "title_zh": "秩序与光 · 当代东方动态文字海报",
        "prompt": (
            "Make a 16-second vertical 9:16 neo-editorial dynamic typography poster for [exhibition or brand title]\n"
            "Style & craft (optional): [optional:Warm rice-paper & ink polarity cuts, crimson seal accent, sharp baseline clip-rise type, native giant letter track matte revealing flowing light ribbons]"
        ),
        "prompt_zh": (
            "为 [展览名或品牌主题] 做一支 16 秒 9:16 竖屏当代东方杂志风动态文字海报\n"
            "风格与手法（可选）：[optional:宣纸米白与徽墨黑高反差、朱砂印章点睛、锋利基线切字、超大原生汉字轨道遮罩镂空透出流动光影]"
        ),
        "featured": False,
        "sort_order": 11,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-pulseflow-launch",
        "section": "beat-launch",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-pulseflow-launch-76d890b3.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/product-promo-pulseflow-launch-poster-cbda11db.webp",
        "title": "PulseFlow — Minimal App Launch",
        "title_zh": "PulseFlow 极简 App 上线宣传片",
        "prompt": (
            "Make a 20-second launch promo film for a personal productivity app called PulseFlow, "
            "highlighting fast scheduling and deep focus in a sleek minimalist style—finish and export it directly."
        ),
        "prompt_zh": (
            "帮我做一支 20 秒的个人效率工具 App 上线宣传片，名字叫 PulseFlow，主打极速日程与深度专注，高级极简风格，直接帮我做完导出。"
        ),
        "preserve_prompt": True,
        "featured": False,
        "sort_order": 12,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-shaders-launch",
        "section": "beat-launch",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-shaders-launch-91511e9c.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/product-promo-shaders-launch-poster-021b009f.webp",
        "title": "Shaders — Where Agents Ship Magic",
        "title_zh": "Shaders · 产品发布大片",
        "prompt": (
            "Make a 30-second product launch film for [website URL or product name]\n"
            "Style & craft (optional): [optional:English narration with word-synced captions, procedural particle shader art, real desktop product footage, split-screen live code, beat-synced micro SFX, crisp dark brand lockup]"
        ),
        "prompt_zh": (
            "为 [官网网址或产品名] 做一支 30 秒英文配音产品发布大片\n"
            "风格与手法（可选）：[optional:英文旁白与逐词字幕、代码自绘粒子光球视觉、真实桌面操作录屏、左图右码分屏、卡点微音效与暗黑品牌落版]"
        ),
        "featured": False,
        "sort_order": 11,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-polymarket-walkthrough",
        "section": "walkthrough",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-polymarket-walkthrough-5923e40c.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/product-promo-polymarket-walkthrough-poster-18d2ec16.webp",
        "title": "Polymarket — Every Future Has a Price",
        "title_zh": "Polymarket · 实时数据平台宣传片",
        "prompt": (
            "Make a 30-second live data & UI showcase film for [platform or website URL]\n"
            "Style & craft (optional): [optional:English voiceover, 5 real website screen captures interleaved with Swiss kinetic type walls, animated live market cards, 100-tick probability dial, whip-pan & zoom-through transitions, micro UI clicks]"
        ),
        "prompt_zh": (
            "为 [数据平台或官网网址] 做一支 30 秒实录界面与数据可视化宣传片\n"
            "风格与手法（可选）：[optional:英文旁白、多段真实网页录屏与瑞士逐行文字墙交替、实时市场数据卡、100 刻度机械表盘、甩镜与穿镜转场、清脆 UI 微音效]"
        ),
        "featured": True,
        "sort_order": 4,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-linear-launch",
        "section": "beat-launch",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-linear-launch-3cd59e9f.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/product-promo-linear-launch-poster-9cd385ad.webp",
        "title": "Linear — Purpose-Built Product Launch",
        "title_zh": "Linear · 极简产品发布宣传片",
        "prompt": (
            "Make a 30-second dark minimalist SaaS launch film for [website URL or product name]\n"
            "Style & craft (optional): [optional:Crisp English voiceover, monochrome dark UI aesthetic, live workspace scrolling proof, sharp kinetic typography, clean CTA end card]"
        ),
        "prompt_zh": (
            "为 [官网网址或 SaaS 产品名] 做一支 30 秒暗黑极简产品发布片\n"
            "风格与手法（可选）：[optional:利落英文旁白、克制暗黑界面美学、真实工作流滑屏演示、高反差排版与干净品牌落版]"
        ),
        "featured": False,
        "sort_order": 10,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-starbucks-holiday",
        "section": "brand-story",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-starbucks-holiday-fdb8bb7c.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/product-promo-starbucks-holiday-poster-c6d3ddc4.webp",
        "title": "Starbucks — Holiday Brand Film",
        "title_zh": "星巴克 · 节日品牌形象大片",
        "prompt": (
            "Make a 30-second cinematic brand film for [brand website URL]\n"
            "Style & craft (optional): [optional:Warm seasonal atmosphere shots, crisp brand-color split product cards, tactile cutaways, slow-motion hero pour closing shot set to a waltz score]"
        ),
        "prompt_zh": (
            "为 [品牌官网网址] 做一支 30 秒电影感品牌形象大片\n"
            "风格与手法（可选）：[optional:温暖实拍氛围空镜、品牌色分屏单品展示、质感特写穿插、慢动作主角镜头配华尔兹配乐收尾]"
        ),
        "featured": True,
        "sort_order": 1,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-nothing-brand",
        "section": "brand-story",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-nothing-brand-21d50af8.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/product-promo-nothing-brand-poster-8c8028a3.webp",
        "title": "Nothing — Remember When Tech Was Fun?",
        "title_zh": "Nothing · 硬件与点阵工业大片",
        "prompt": (
            "Make a 30-second industrial hardware brand film for [brand website URL]\n"
            "Style & craft (optional): [optional:Black studio aesthetic, real product hardware plates, procedural dot-matrix particle typography, high-voltage accent flash card, crisp English voiceover & industrial SFX]"
        ),
        "prompt_zh": (
            "为 [硬件或科技消费品牌官网] 做一支 30 秒黑棚工业质感品牌大片\n"
            "风格与手法（可选）：[optional:纯黑影棚美学、官网真实硬件特写、程序化点阵粒子文字、明黄高反差闪切卡、英文旁白与工业微音效]"
        ),
        "featured": True,
        "sort_order": 3,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-stripe-demo",
        "section": "walkthrough",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-stripe-demo-65b14620.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/product-promo-stripe-demo-poster-a9296064.webp",
        "title": "Stripe — Financial Infrastructure Demo",
        "title_zh": "Stripe · 交互界面与金融基础设施演示",
        "prompt": (
            "Make a 30-second interactive UI & data product demo for [SaaS or fintech URL]\n"
            "Style & craft (optional): [optional:Rebuilt live checkout click, real-time revenue dashboard & charts, multi-currency flips, cross-border flow arcs, 99.999% uptime meter, English voiceover & crisp UI SFX]"
        ),
        "prompt_zh": (
            "为 [SaaS 或金融科技官网] 做一支 30 秒高精交互界面与数据演示片\n"
            "风格与手法（可选）：[optional:原生重建实时结账交互、营收大盘曲线、多币种切换、跨境资金流与稳定率刻度条、英文旁白与清脆 UI 音效]"
        ),
        "featured": True,
        "sort_order": 6,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-airbnb-brand",
        "section": "brand-story",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-airbnb-brand-b9c5b0c8.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/product-promo-airbnb-brand-poster-1406b6cd.webp",
        "title": "Airbnb — For Every Kind of Trip",
        "title_zh": "Airbnb · 纯白极简品牌动态大片",
        "prompt": (
            "Make a 30-second pure-motion brand film for [brand website URL]\n"
            "Style & craft (optional): [optional:Zero stock footage, pixel-sharp brand UI rebuild on pure white, bold brand-color & ink polarity flips, variable-weight kinetic type, physical door-split transition, animated proof grids & 3D dot globe, beat-synced micro SFX]"
        ),
        "prompt_zh": (
            "为 [品牌官网网址] 做一支 30 秒纯原生动效极简品牌大片\n"
            "风格与手法（可选）：[optional:零外部实拍、纯白画布像素级重绘品牌核心界面、品牌色与墨黑高反差硬切、可变字重动态排版、物理推门转场、格阵与 3D 点阵地球数字实证、卡点微音效]"
        ),
        "featured": True,
        "sort_order": 7,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-kaggle-editorial",
        "section": "walkthrough",
        "aspect": "1:1",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-kaggle-editorial-af15201f.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/product-promo-kaggle-editorial-poster-557219ed.webp",
        "title": "Square Editorial Website Promo",
        "title_zh": "方版社论风官网宣传",
        "prompt": (
            "Make a square promo film for [website URL]\n"
            "Style & focus (optional): [optional:Warm paper editorial layout, beat-synced no-voiceover cut, 1:1]"
        ),
        "prompt_zh": (
            "给 [网址] 做一部方版宣传片\n"
            "风格与重点（可选）：[optional:暖纸社论排版、无旁白配乐卡点、1:1 方幅]"
        ),
        "featured": False,
        "sort_order": 13,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "vlog-discover-uk-montage",
        "section": "travel",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/vlog-discover-uk-montage-a03fdd9f.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/vlog-discover-uk-montage-poster-2b24c640.webp",
        "title": "Discover the United Kingdom — Travel Montage",
        "title_zh": "发现英国 · 高能旅拍蒙太奇",
        "prompt": (
            "Turn my uploaded travel photos into a punchy 18s high-energy beat montage for [destination or trip title]\n"
            "Edit (optional): [optional:Frame-zero hero zoom hook, beat-locked bursts, diagonal split-screen, clean alternating location tags, cutout subject end card]"
        ),
        "prompt_zh": (
            "把上传的旅行照片剪成一支 18 秒高能卡点蒙太奇，主题与目的地：[城市/国家或旅程名]\n"
            "剪辑方式（可选）：[optional:第 0 帧主角拉镜开场、重拍高频连闪、对角斜切分屏、清爽交替地点标签、纯黑抠像落版]"
        ),
        "featured": True,
        "sort_order": 9,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "vlog-sojourn-japan",
        "section": "travel",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/vlog-sojourn-japan-61b2f97d.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/vlog-sojourn-japan-poster-603d7b8a.webp",
        "title": "Sojourn in Japan",
        "title_zh": "日本胶片旅拍",
        "prompt": (
            "Cut my travel clips into a film vlog titled [Trip title or destination]\n"
            "Edit (optional): [optional:Fast opening cuts, slow-mo scenic bridge, centered vertical inset, Fuji film grade]"
        ),
        "prompt_zh": (
            "把上传的实拍素材剪成一支胶片旅拍 Vlog，主题与片名：[旅程名称或目的地]\n"
            "剪辑方式（可选）：[optional:开场三连快切、局部慢放、居中竖屏画中画、富士日系胶片调色]"
        ),
        "featured": False,
        "sort_order": 15,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "explainers-sky-blue",
        "section": "concepts",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/explainers-sky-blue-7ef963ec.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/explainers-sky-blue-poster-448ec718.webp",
        "title": "Why Is the Sky Blue?",
        "title_zh": "为什么天空是蓝色的？",
        "prompt": (
            "Explain [a science or everyday question] in an all-English warm paper hand-drawn explainer\n"
            "Style & focus (optional): [optional:Continuous hand-drawn diagrams, handwritten labels, tight 30s pacing]"
        ),
        "prompt_zh": (
            "用全英文暖纸手绘动效科普解释：[你想讲清楚的科学问题]\n"
            "风格与重点（可选）：[optional:连续手绘图解、英文手写标注与旁白、30 秒紧凑因果链]"
        ),
        "featured": False,
        "sort_order": 14,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "visual-craft-swiss-grid",
        "section": "visual-effects",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/visual-craft-swiss-grid-f59bdd6e.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/visual-craft-swiss-grid-poster-0e278bcd.webp",
        "title": "Swiss Dynamic Grid",
        "title_zh": "瑞士动态网格",
        "prompt": (
            "Turn my footage into a Swiss editorial grid film with titles [3 keywords and short lines]\n"
            "Edit (optional): [optional:Warm paper 3x3 hairline grid with red dots, blurred backdrop and crisp center viewport]"
        ),
        "prompt_zh": (
            "用上传的实拍镜头制作瑞士动态网格短片，关键词与短句：[3 个关键词及简短配文]\n"
            "剪辑方式（可选）：[optional:暖白纸面 3×3 细线红点网格、模糊满屏底片叠中央清晰视口与磨砂条]"
        ),
        "featured": False,
        "sort_order": 17,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "ads-creator-kova-one-ad",
        "section": "performance-ads",
        "aspect": "9:16",
        "video_url": f"{DEMO_TOS_BASE}/ads-creator-kova-one-ad-96341262.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/ads-creator-kova-one-ad-poster-58fa4dbb.webp",
        "title": "KOVA ONE — Minimalist ANC Headphones Ad",
        "title_zh": "KOVA ONE · 极简降噪耳机信息流广告",
        "prompt": (
            "Cut my uploaded product clips into a 25-second 9:16 performance ad for [product name, core specs & offer]\n"
            "Edit (optional): [optional:Pain-contrast hook with ambient L-cut, code-authored live spec proof B-roll, crisp commercial voiceover & upbeat groove, clear price & trial CTA]"
        ),
        "prompt_zh": (
            "用我上传的实拍素材剪一支 25 秒 9:16 信息流转化广告，产品与卖点：[产品名、核心参数与福利锚点]\n"
            "剪辑方式（可选）：[optional:痛点反差钩子与环境音 L-Cut、全屏代码参数实证 B-roll、口语化商业配音配轻快律动、高转化价格与试用 CTA]"
        ),
        "featured": True,
        "sort_order": 2,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "ads-creator-fortitude-talking-head",
        "section": "visual-talks",
        "aspect": "9:16",
        "video_url": f"{DEMO_TOS_BASE}/ads-creator-fortitude-talking-head-8a7ef2e2.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/ads-creator-fortitude-talking-head-poster-688cd343.webp",
        "title": "Mental Fortitude — Visual Talking-Head",
        "title_zh": "心力比能力更重要 · 英文破框口播精剪",
        "prompt": (
            "Edit my raw talking-head video into a 9:16 editorial visual cut about [topic or core takeaway]\n"
            "Edit (optional): [optional:Voice-only with soft SFX, 3 full-screen code-authored B-roll cutaways on J/L-cuts, pop-out cutout with rolling counter, bare-camera emotional closeout]"
        ),
        "prompt_zh": (
            "把我的原始口播视频精剪成一支 9:16 杂志感视觉化口播，核心主题：[你的观点或干货主题]\n"
            "剪辑方式（可选）：[optional:纯人声无 BGM 配克制轻音效、3 段全屏代码动态隐喻 B-roll 切场、破框抠像加滚动数据、结尾纯真人裸镜收口]"
        ),
        "featured": True,
        "sort_order": 8,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "ads-creator-creator-cut-zh",
        "section": "visual-talks",
        "aspect": "9:16",
        "video_url": f"{DEMO_TOS_BASE}/ads-creator-creator-cut-zh-6ccc033e.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/ads-creator-creator-cut-zh-poster-9876dd32.webp",
        "title": "High-Retention Creator Cut (ZH)",
        "title_zh": "高完播商业口播 · 九幕高频精剪",
        "prompt": (
            "Edit my raw vertical talking-head clip into a high-retention social cut on [your topic]\n"
            "Edit (optional): [optional:Blurred-bg circular PiP hook, tight pause cuts on pure voice, structured takeaway cards, subject cutout beside animated bullet points, crisp CTA]"
        ),
        "prompt_zh": (
            "把我的竖屏实拍口播精剪成高完播商业短视频，核心主题：[你的分享主题]\n"
            "剪辑方式（可选）：[optional:虚化底加圆框画中画钩子、纯人声去气口跳剪、要点卡片与透明人像抠像清单、清晰关注收尾]"
        ),
        "featured": False,
        "sort_order": 20,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "holiday-2026-story-journal",
        "section": "year-in-review",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/holiday-2026-story-journal-2db871de.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/holiday-2026-story-journal-poster-d982eda3.webp",
        "title": "Our 2026 Holiday Zine — Tactile Collage",
        "title_zh": "我们的 2026 圣诞画册 · 动态拼贴回忆录",
        "prompt": (
            "Turn my uploaded 2026 photos and [our favorite seasonal memories & heartfelt Christmas sign-off] into a 16:9 English Holiday Collage Zine video\n"
            "Style & craft (optional): [optional:Warm archival paper cover, 3D angled photo spreads over full-bleed seasonal backdrops, circular highlights & holiday stickers, handwritten memory notes, glowing animated crimson pine-garland finale with 12-photo strip]"
        ),
        "prompt_zh": (
            "用我上传的 2026 实拍照片和 [四季回忆短句与圣诞年终寄语落款]，制作一支 16:9 全英文圣诞动态拼贴画册短片\n"
            "风格与手法（可选）：[optional:暖棉纸火漆封面、满屏四季氛围底图叠 3D 透视斜卡与独立圆章、节日贴纸与手写回忆卡、红绒松枝暖灯动态辉光落版配 12 格缩略带]"
        ),
        "featured": False,
        "sort_order": 1,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "holiday-2026-cinema-montage",
        "section": "year-in-review",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/holiday-2026-cinema-montage-4a67a8bf.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/holiday-2026-cinema-montage-poster-991250c2.webp",
        "title": "365 Days — 2026 Cinema Story Montage",
        "title_zh": "365 天 · 2026 电影故事年度混剪",
        "prompt": (
            "Cut my 2026 photos and clips into a cinematic English Year-in-Review Christmas film about [your 2026 story beats & sign-off]\n"
            "Style & craft (optional): [optional:Living B-roll, short poetic subtitles, edge-to-edge 2-up/4-up split screens under centered 2026, quiet winter slowdown, minimalist obsidian-gold end card]"
        ),
        "prompt_zh": (
            "把我这一年的照片和短片剪成一支电影感英文 2026 年度回顾圣诞片，年度故事与署名：[你的年度主线与落款]\n"
            "风格与手法（可选）：[optional:实拍 B-roll 配简短故事字幕、无边距 2/4 电影分屏叠居中 2026、冬日慢放与极简黑金落版]"
        ),
        "featured": False,
        "sort_order": 2,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "holiday-champagne-gold-gala",
        "section": "holiday-cards",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/holiday-champagne-gold-gala-e0277747.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/holiday-champagne-gold-gala-poster-3c2a8d94.webp",
        "title": "Champagne Gold Gala — Luxury Holiday Card",
        "title_zh": "香槟金盛典 · 奢华圣诞与新年贺卡",
        "prompt": (
            "Make a luxury 4K English Champagne Gold Christmas & 2027 video card for [recipient, short wish & sender]\n"
            "Style & craft (optional): [optional:Emerald filament Christmas tree, cascading obsidian-gold willow fireworks, embossed champagne-gold typography, European waltz]"
        ),
        "prompt_zh": (
            "制作一支全英文 4K 奢华香槟金圣诞与 2027 新年贺卡短片，收件人与祝福：[收件人、一句祝福与落款]\n"
            "风格与手法（可选）：[optional:翡翠金丝圣诞树、黑金柳叶瀑布烟花、香槟金浮雕大字与欧陆管弦华尔兹]"
        ),
        "featured": False,
        "sort_order": 3,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "holiday-crimson-velvet-garland",
        "section": "holiday-cards",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/holiday-crimson-velvet-garland-39315b45.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/holiday-crimson-velvet-garland-poster-d91c0c6c.webp",
        "title": "Royal Crimson Velvet — Classic Holiday Card",
        "title_zh": "皇家绯红丝绒 · 经典欧陆圣诞贺卡",
        "prompt": (
            "Make a classic European Crimson Velvet Christmas & 2027 greeting film for [recipient, warm wish & sender]\n"
            "Style & craft (optional): [optional:Pine garland border with fairy lights, moonlit winter sleigh silhouette, folded gold-stitched crimson satin ribbon lockup]"
        ),
        "prompt_zh": (
            "制作一支经典欧陆皇家绯红丝绒圣诞与 2027 贺卡短片，收件人与祝福：[收件人、温暖祝福与署名]\n"
            "风格与手法（可选）：[optional:松枝浆果与暖灯外框、蓝调月夜雪橇剪影、展开金线红丝绒缎带落版]"
        ),
        "featured": False,
        "sort_order": 4,
        "published": True,
        "template_reference": None,
    },
)


def showcase_seed_row(row: dict) -> dict:
    tag, tag_zh, technique, technique_zh = SHOWCASE_PRESENTATION[row["slug"]]
    data = {k: v for k, v in row.items() if k != "preserve_prompt"}
    if row.get("preserve_prompt"):
        return {**data, "style_tag": tag, "style_tag_zh": tag_zh}
    return {
        **data, "style_tag": tag, "style_tag_zh": tag_zh,
        "prompt": row["prompt"].splitlines()[0] + "\nEdit (optional): [optional:" + technique + "]",
        "prompt_zh": row["prompt_zh"].splitlines()[0] + "\n剪辑方式（可选）：[optional:" + technique_zh + "]",
    }


async def ensure_showcase_demos(db: AsyncSession) -> None:
    """Seed initial showcase rows ONLY when the table is completely empty.

    Never overwrites operator/admin edits, deletions, or reordering in production.
    """
    existing = await db.scalar(select(ShowcaseDemo.id).limit(1))
    if existing is not None:
        return
    stmt = (
        pg_insert(ShowcaseDemo)
        .values([showcase_seed_row(row) for row in DEFAULT_SHOWCASE_DEMOS])
        .on_conflict_do_nothing(index_elements=["slug"])
    )
    await db.execute(stmt)
    await db.commit()


async def list_showcase_demos(db: AsyncSession) -> list[dict]:
    """Return published showcase demos ordered by DB ``sort_order``."""
    await ensure_showcase_demos(db)
    rows = (
        await db.execute(
            select(ShowcaseDemo)
            .where(ShowcaseDemo.published.is_(True))
            .order_by(ShowcaseDemo.sort_order.asc(), ShowcaseDemo.created_at.desc())
        )
    ).scalars().all()
    return [serialize_showcase_demo(row) for row in rows]


async def published_showcase_demo(db: AsyncSession, slug: str) -> ShowcaseDemo | None:
    await ensure_showcase_demos(db)
    return await db.scalar(select(ShowcaseDemo).where(
        ShowcaseDemo.slug == slug, ShowcaseDemo.published.is_(True),
    ))


def _media_url(value: str | None) -> str | None:
    if value and value.startswith("/gallery/showcase/"):
        return value
    return storage.resolve_stored_url(value)


def serialize_showcase_demo(row: ShowcaseDemo) -> dict:
    section = SECTION_ALIASES.get(row.section, row.section)
    return {
        "id": str(row.id),
        "slug": row.slug,
        "section": section,
        "category": CATEGORY_FOR_SECTION.get(section),
        "style_tag": row.style_tag,
        "style_tag_zh": row.style_tag_zh,
        "aspect": row.aspect,
        "video_url": _media_url(row.video_url),
        "poster_url": _media_url(row.poster_url),
        "title": row.title,
        "title_zh": row.title_zh,
        "prompt": row.prompt,
        "prompt_zh": row.prompt_zh,
        "featured": bool(row.featured),
        "sort_order": row.sort_order,
        "template_id": str(row.template_id) if getattr(row, "template_id", None) else None,
        "template_reference": row.template_reference,
    }


async def showcase_video_bytes(row: ShowcaseDemo) -> bytes:
    """Resolve a published catalog entry against the platform's media locations."""
    url = row.video_url
    if not url.startswith("/") and "://" not in url:
        return await storage.read(url)
    static = re.fullmatch(r"/gallery/showcase/([\w.-]+\.mp4)", url)
    if static:
        file = Path(__file__).resolve().parents[3] / "web/public/gallery/showcase" / static[1]
        if file.is_file():
            return await asyncio.to_thread(file.read_bytes)
        url = settings.web_public_url.rstrip("/") + url
    elif not url.startswith(DEMO_TOS_BASE + "/"):
        prefix = settings.s3_public_url.rstrip("/") + "/"
        if not url.startswith(prefix):
            raise ValueError("Unavailable showcase video location")
        return await storage.read(url.removeprefix(prefix))
    async with httpx.AsyncClient(timeout=60) as client:
        response = await client.get(url)
        response.raise_for_status()
        return response.content
