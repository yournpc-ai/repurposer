# LANDING — 落地页叙事与当前结构

> Status: 活跃工作文档（2026-12-10）——落地页叙事、视觉体系、媒体与公开入口的唯一事实源；排期只引用 `PROGRESS.md`。

## 1. 当前结构（Landing V2）

首页（`apps/web/src/routes/index.tsx` + `apps/web/src/components/landing/v2/`）采用 Devin 比例网格（`max-w-[1400px]`、无外侧 1px 竖轨）与**默认深色黑曜石主题（`#111113`，完整支持浅色 `#fcfcfc` 切换）**，自上而下由 8 个模块构成：

`LandingV2Header → LandingV2Hero (HeroOpticsCanvas + StudioShowcaseV2) → FilmsMarquee → CrewSection → CapabilitiesBento → WorkflowSteps → LandingV2Faq → LandingV2Footer`

- **Header（`LandingV2Header.tsx`）**：52px 吸顶磨砂顶栏，左侧 `LogoMark` + Rookie 字标，中间锚点导航（`对话演示 #showcase` / `成片 #films` / `核心能力 #capabilities` / `创作流程 #workflow` / `MCP 接入 #mcp` / `常见问题 #faq`），右侧主题/语言切换与登录入口。
- **Hero（`LandingV2Hero.tsx` + `HeroOpticsCanvas.tsx` + `StudioShowcaseV2.tsx`）**：主语始终坚持「Rookie = 全自动 AI 视频剪辑师（没有复杂时间线、无需任何手动剪辑操作）」，以「背后是一套专为 AI 打造的云端剪辑合成引擎，并开放 Remote MCP 赋能其他智能体」为核心技术壁垒；右侧浮动卡片支持点击弹出带声 Lightbox 播放官方宣传片；下方交互式双窗叠放演示台展示 4 个最新旗舰场景（`Stripe 金融交互演示`、`9:16 破框抠像视觉口播`、`3D 字体空间雕塑`、`发现英国高能旅拍蒙太奇`），还原「分幕拍板 + 画面框选定位 + 单幕按幕增量热改 v1/v2」体验，点击“使用提示词”直带 `referenceDemoSlug` 进入 `/home`。
- **样片跑马灯（`FilmsMarquee.tsx`）**：直接调用免鉴权公开接口 `GET /api/v1/catalog/showcase-demos` 与 Discover 实时同步（离线/失败时优雅回退至最新 12 支旗舰内置清单，覆盖 `16:9`、`9:16`、`1:1`、`4:5` 全画幅），点击打开带声 Lightbox，按是否绑定 `templateId` 动态展示「拍同款 / 一键用模板」并传递 `{ referenceDemoSlug }` 进入 `/home`。
- **专业分工网格（`CrewSection.tsx`）**：6 列错位 2×3 网格展示 6 项核心剪辑分工（导演、空间合成与动态视觉师、节奏与蒙太奇剪辑师、电影调色与排版师、声音与拟音设计师、成片质检师）；每张卡片配备真实 **3D Rotate 硬件 OLED 徽章**。
- **能力 Bento 网格（`CapabilitiesBento.tsx`）**：上 2 宽卡 + 下 3 等宽卡（`gap-x-2`、`aspect-[4/3]`），以 AI 剪辑师为主语、专为 AI 设计的云端合成引擎为支撑，覆盖：「实拍、抠像、跟踪与 60 帧动态视觉同轨合成」「10ms 精准踩拍与广电级四轨精混」「先对分镜再开工与交付前逐帧质检」「画面直接框选、按幕增量热改并保留 v1/v2」「一键换料复刻模板与 Remote MCP 开放接入（WorkBuddy / Cursor / Claude）」。
- **四步工作流（`WorkflowSteps.tsx`）**：01–04 交替双列排版，底部对齐大号步骤编号与滚动聚焦点亮；依次覆盖「01 读清素材与网址，先对分幕拍板（支持卡片内补料与试听）」「02 一轨齐发：剪辑、抠像、动态视觉、光学与四轨声音」「03 预览画面框选，按幕增量秒级热改」「04 自动逐帧质检，高清成片、模板与 MCP 随时带走」。
- **FAQ（`LandingV2Faq.tsx`）**：原生互斥 `<details>` 分组，支持 `#pricing` 与 `#mcp` 哈希自动展开；置顶客观阐明 Rookie 与“通用 AI 写脚本 / 传统软件插件 / 文生视频”的三层工程差异，以及 Remote MCP 接入方式、计费与导出说明。
- **收尾 CTA 与 Footer（`LandingV2Footer.tsx`）**：纯页面底色上的**裸文字双色大标题**，`Rookie` 套上剪辑软件变换选框（`1920 × 1080 · 60fps` 标签 + 8 控制点 + 指针动画，使用 **1.25px 莫兰迪矿物渐变边框**），下方接真实链接的精简 Footer。

### 1.1 视觉系统准则（莫兰迪矿物日蚀 + 黑白灰 UI）

详见 `docs/UI_GUIDELINES.md` §11，核心原则如下：

1. **莫兰迪低饱和矿物色系（Morandi / Muted Mineral，严禁紫色）**：所有卡片背景光晕采用混灰降饱和的矿物色（雾苔灰绿、北欧阴天岩蓝、徕卡银灰陶土、干沙陶土橙、锡灰石色），质感柔和耐看、不抢前景内容。
2. **9 张卡片 × 9 种不重复黑色几何日蚀 Shape（`AtmosphereBackdrop.tsx`）**：延续 Hero 的 `Color Eclipse` 语汇，Bento 5 张卡（`prism` 棱镜三角、`orb` 偏心圆球、`hex` 六边形光圈、`diamond` 旋转菱形、`arch` 建筑拱门）与 Workflow 4 步卡（`chevron` 折角箭头、`triangle` 倒置大三角、`aperture` 倾斜画框、`crescent` 雕塑月牙）各自拥有独立纯黑圆角几何剪影、紧贴轮廓的多段莫兰迪渐变光晕与克制 35mm 胶片颗粒（暗色 `13.5` / 亮色 `11`，Canvas2D 按主题缓存渲染）。
3. **前景纯黑白灰 UI + 极少量语义翡翠绿**：Bento 与 Workflow 内部软件窗口统一采用完全不透明的 `bg-[var(--lv2-card-bg)]` 与纯黑白灰层级，仅在「通过 / 就绪 / 运行中」极细微状态点或 `✓` 勾处点缀克制的翡翠绿（`emerald-500/600/400`）；全页卡片不铺设大面积鼠标扫光边框。

> 下文 §3～§5 保留为早期 V1 叙事与素材来源的历史参考记录；现役公开落地页以 §1 与 `components/landing/v2/` 为准。

## 2. 叙事立场

- Rookie 是通过对话操作同一部作品的 AI 视频剪辑师。用户提供素材和目标，看片后指出要改的画面，继续打磨到交付。Skill、制作方法与渲染是内部能力，不要求用户理解或安装。
- 品牌统一写作 **Rookie**。中英文官网文案禁用带有菜鸟感、新手自嘲或贬低读者的措辞。
- 官网文案直接描述创作动作和结果。禁用「你说我来剪」「你定方向我……」等仆从句式、「把某某剪成某某」的广告句式和用否定罗列卖点的防守型减法句式。营销层使用用户熟悉的语言，禁堆叠底层参数、引擎名或实现术语。
- 单助手叙事：用户提出目标，通过对话完成创作与修订；内部工具与子 agent 不承担品牌主语。
- 当前视频产品表达统一为**产品宣传、口播动效、文字动画、知识讲解**。多形态是能力，不是一次输入固定生成全套的承诺。
- 不虚构发布、合规、渠道、社交链接、折扣或质量承诺。多语言文案只陈述当前真实规则。

## 3. Hero、导航与内测商业面

- Landing 品牌、版权与 SEO/分享 meta 使用 **Rookie**。Hero 小字为 `Your next-generation AI video editor / 你的下一代 AI 视频剪辑师`，主标题为 `Explore the art of the cut. / 探索剪辑的艺术`，主按钮为 `Create now / 立即制作`。Header 与收尾按钮使用 `Start a chat / 开始对话`。
- 桌面 Hero 上/下间距为 32/48px；主标题沿用现有响应式 clamp，上限 72px、常规字重，使用自托管的 Cormorant Garamond + Noto Serif SC 高对比衬线字族。首屏无副标题，主标题与主按钮间隔 48px，主按钮文字为 14/16px。`CreationShowcase` 桌面顶部间距为 40px，面板最大宽度仍保持 1200px。
- 桌面 Header 中央为「Features / 功能」和 FAQ。功能按钮在悬停或键盘聚焦时展开黑白灰磨砂双列面板，展示对话式精剪、高质量影棚预设、模板一键同款、多素材与官网直采四项能力。移出、失焦或按 Escape 收起，停留在当前页。
- 移动导航用可折叠列表展示同一组双语内容，保留内测入口、FAQ、主题、语言与主按钮。计费说明位于 FAQ。
- 不恢复订阅套餐卡。Footer 只链接当前存在的锚点与已配置真实目的地。

### 首屏动态演示与滚动叙事

`CreationShowcase` 使用四个场景 Tab、左对话/右样片的展示界面和各自的通栏彩色背景。四个 Tab 共用 `#f8f7f5` 暖白基底与左下、右上、底部三层浅色径向光场，分别以粉蓝淡黄、薰衣草青浅杏、薄荷蓝粉、粉紫浅绿区分；外部背景还包含斜向柔光与静态 SVG 颗粒噪点，噪点沿左上至右下斜向渐显，内部对话面板、输入框和选中 Tab 使用 `bg-card`（浅色主题为纯白）与暖色页面底拉开层级，预览区保持实色媒体表面；噪点不动画，reduced-motion 不增加额外动态。桌面展示区为 160svh，面板 sticky，Tab 在该区域经过视口期间固定于视口底部，离开区域随区块退出。8 秒自动切换；四个类别分别演示与样片有关的编辑动作，执行中使用进行时与省略号，完成后切换为完成时动词短语、去除省略号并将文字与图标降为 `text-meta-foreground`；当前工序状态行使用 `shimmer`，完成回复按类别给出交付摘要和可操作的修订示例。回复与视频在约 4 秒的交付节拍同步淡入，视频此时才开始静音播放；手动选择重置计时并继续轮播。后台、离屏与 reduced-motion 不自动播放，Tab 支持方向键/Home/End。左侧使用用户气泡、活动图标、Agent 回复和多行发送框；发送框入口进入真实应用，不在 Landing 调用制作接口。手机收起活动与辅助回复。移除独立播放按钮、创作按钮与 Tab 进度条。首屏四条样片以 Pexels 公开素材剪辑，媒体和封面位于 `apps/web/public/gallery/showcase/`。预览区标注素材剪辑示例。

- 产品宣传以滴管使用特写配产品片名。 [Los Muertos Crew](https://www.pexels.com/video/person-using-a-dropper-for-a-serum-7615790/)
- 口播动效用竖屏录音室镜头配栏目标签和入场标题。 [cottonbro studio](https://www.pexels.com/video/a-woman-talking-over-the-microphone-7599377/)
- 文字动画以霓虹灯镜头作为文字入场的背景。 [Maksim Goncharenok](https://www.pexels.com/video/a-neon-sign-turning-on-and-off-5820390/)
- 知识讲解将满月延时与月相解释并排。 [Dr Photographer](https://www.pexels.com/video/full-moon-across-night-sky-timelapse-30785080/) · [NASA 月相说明](https://science.nasa.gov/moon/moon-phases/)

`CreationStory` 在同一个吸附对话舞台展示提出剪辑目标、观看第一版和提出局部修改。桌面滚动区为 280svh，移动端为 240svh。首条消息带图片和 PDF 示例附件，示例对话用 AgentVeil 的公开样片展示高风险操作的审批界面。看片后用户希望在审批按钮处多停两秒，助手说明要在当前剪辑中延长该镜头。页面只播放第一版示例。消息区域跟随最新消息，页面滚动仍由浏览器处理，回滚可重新查看前面的步骤。离屏和切到后台时暂停视频，减少动态效果模式直接展示完整对话和样片封面。

### 技能滚动展示

`LandingSkills` 位于 FAQ 前。四组装饰图片来自 [Pexels](https://www.pexels.com/license/)，裁成 3:4 WebP 后存放在 `apps/web/public/gallery/skills/`。下列顺序对应文件后缀 `-1` 至 `-4`。

- 宣传视频：[滴管瓶](https://www.pexels.com/photo/brown-bottle-with-dropper-7796985/)、[镜面精华瓶](https://www.pexels.com/photo/brown-serum-bottle-on-a-round-mirror-7796455/)、[沙面香水瓶](https://www.pexels.com/photo/close-up-shot-of-a-green-perfume-bottle-on-the-sand-8361516/)、[棕色泵瓶](https://www.pexels.com/photo/brown-glass-pump-bottle-on-a-surface-7795404/)。
- 口播动效：[主播特写](https://www.pexels.com/photo/a-woman-talking-on-a-microphone-7598560/)、[双人访谈](https://www.pexels.com/photo/women-having-conversation-inside-the-studio-while-looking-at-each-other-7600887/)、[录音侧面](https://www.pexels.com/photo/a-woman-in-a-studio-7598559/)、[录音棚肖像](https://www.pexels.com/photo/a-woman-in-white-long-sleeves-with-her-hand-on-her-face-7600886/)。
- 文字动画：[竖排字标](https://www.pexels.com/photo/style-neon-signage-2442430/)、[手写霓虹](https://www.pexels.com/photo/good-vibes-only-neon-lights-11256676/)、[室内霓虹](https://www.pexels.com/photo/neon-light-signage-on-a-wall-5182375/)、[粉色霓虹](https://www.pexels.com/photo/pink-neon-on-a-wall-18262649/)。
- 知识讲解：[星空下的天文台](https://www.pexels.com/photo/stars-in-night-sky-over-observatory-buildings-26987730/)、[月相特写](https://www.pexels.com/photo/close-up-shot-of-a-crescent-moon-8810608/)、[望远镜与银河](https://www.pexels.com/photo/telescope-pointing-at-milky-way-galaxy-at-night-2646380/)、[夜间天文台](https://www.pexels.com/photo/observatory-during-nighttime-2928587/)。

## 4. Final CTA（保留 Early access 锚点）

收尾标题为 `What are you working on? / 你手上有什么想剪的？`，邀请用户带来素材、想法或已有剪辑。按钮沿用登录与 `/home` 路径，下方保留注册无需绑卡的说明。开户赠额由运行时 `configs.wallet.signup_grant` 决定，Landing 不展示固定数值。

## 5. 四产品 Gallery（当前不在首页挂载）

### 布局与滚动

- Gallery 桌面使用 170svh 外层与导航下方的 sticky 舞台，完整呈现四张 Bento 卡片后保留约 70svh 的滚动停留距离，让样片继续播放；不拦截滚轮，不强制计时。沿用共享内容轴与四类卡片，网格适配视口剩余高度。手机与 reduced-motion 保持正常文档流。
- Gallery 标题居中，不附用途引导段落。区块标题为 30/36px，卡片标题为 20/24px、500 字重，说明为 14px。底部 75% 使用 `media-scrim` 渐变，文字区保留高密度遮罩，说明使用 `media-foreground` 的 80% 透明度，防止白底或自带字幕的帧干扰阅读；不逐卡写死黑白。移除卡片上方创作按钮，整卡保留可聚焦创作入口。
- 小屏使用正常文档流的纵向卡片；`prefers-reduced-motion` 下所有尺寸都使用静态网格，不自动播放视频。
- 卡片进入视口后静音循环，离屏暂停。首页不提供开声或全屏查看控件，唯一卡片动作是「用它开始创作」。

### 创作入口

点击每张卡只暂存对应 Skill reference 与 `landing.gallery.items.<id>.prompt`，登录或直达 `/home` 后由 Home 消费一次并预填 composer。预填正文用普通用户要求，不出现「使用这个 Skill」与内部技术参数。不得自动发送、创建 Run 或形成第二意图入口；Home 继续从实时 Skill catalog 解算版本，离线回退沿用现有内置版本表。

### 媒体边界

`components/landing/content.ts` 集中登记卡片媒体、海报与 Skill。当前四条均为**已经公开的视觉候选**，用于第一版布局与滚动审阅；没有复制本地 pending 锚片。它们不关闭各类最终 Gallery 验收：对应类别仍须完成真实目标任务、制作与局部修订、完整音轨、连续观看、实际试听、公开权利和发布授权后，才能逐张替换为最终锚片。口播动效与知识讲解的新分类锚片尤其不得由旧公开 demo 冒充验收通过。

## 6. Footer 与真实公开入口

Footer 按参考采用左品牌、右公司/社交媒体两列、底部左版权的布局。品牌下方使用 `AI Video Editing Agent / AI 视频剪辑 Agent`。Company 只保留 Changelog、Terms of Service、Privacy Policy；Social media 只保留 X、Discord、TikTok；Resources 整栏与 Docs、News、YouTube、LinkedIn、Instagram 入口均不渲染。移除主题/语言控件、大字 wordmark、图标排和分隔线。当前未有真实目的地的栏目只渲染不可点击文字，不用空 href、平台首页或弹窗冒充链接；发布前须接入真实目的地或移除这些文字。桌面品牌与导航各占一半，手机品牌在上、导航两列。

公开配置统一位于 `components/landing/content.ts`，经 Vite 环境变量注入；`apps/web/Dockerfile` 与根 `docker-compose.yml` 同步传递这些 build args，避免本地与线上曝光不一致：

| 变量 | 用途 |
|---|---|
| `VITE_DISCORD_URL` | Discord 正式邀请链接，同时开放 Hero 社群按钮 |
| `VITE_YOUTUBE_URL` | YouTube 频道 |
| `VITE_X_URL` | X 账号 |
| `VITE_WECHAT_GROUP_QR_URL` | 微信群二维码图片；Footer 以 Dialog 展示 |
| `VITE_SUPPORT_EMAIL` | 客服邮箱，生成 `mailto:` |
| `VITE_TERMS_URL` / `VITE_PRIVACY_URL` / `VITE_REFUND_POLICY_URL` | 已存在的法务页面 |

未配置的渠道或法务项不渲染，禁止使用平台首页、空锚点或“待接入”弹窗冒充真实入口。公开收款前的支付、税务、退款和法务上线门继续归 `PAYMENTS.md`。

## 7. 当前验证边界

2026-11-23 核对线上旧版首屏与 Story 后，在本地生产构建以 Chrome 实测英文浅色桌面（1440×900）、中文深色手机（390×844），以及减少动态效果的英文手机（375×812）与中文桌面（1280×800）。覆盖首屏和分享标题、Showcase 键盘切换、媒体播放及离屏暂停、Story 样片和续改、Skills 选择、FAQ 展开。上述视口未见页面横向溢出或 hydration 报错。登录弹窗与模拟登录态进入 `/home` 已实测。TypeScript、构建和两份 Landing 定向测试（5 项）通过。真实邮箱登录、后台制作、修改后成片与公开授权另行验收。

FAQ 桌面保留约 60svh 的滚动停留距离，舞台 sticky 于导航下方，不拦截滚轮。FAQ 使用同名 `details` 互斥分组，展开一项会关闭其余项；展开后若内容超出可用视口，自动恢复自然文档流，保证答案可读；收起后恢复停留。手机与 reduced-motion 不固定。
