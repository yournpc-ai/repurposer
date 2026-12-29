# LANDING — 落地页叙事与当前结构

> Status: 活跃工作文档（2026-12-29）——落地页叙事、视觉体系、媒体与公开入口的唯一事实源；排期只引用 `PROGRESS.md`。

## 1. 当前结构（Landing V2）

首页（`apps/web/src/routes/index.tsx` + `apps/web/src/components/landing/v2/`）采用 1400px 最大宽度。首屏自由留白，从样片到 FAQ 使用[章节网格](UI_GUIDELINES.md)（§11）。默认深色主题（`#111113`），支持浅色（`#fcfcfc`）。自上而下由以下模块构成：

`LandingV2Header → LandingV2Hero → StudioShowcaseV2 → FilmsMarquee → CrewSection → CapabilitiesBento → PrecisionEditing → LandingV2Faq → LandingV2Footer`

- **Header（`LandingV2Header.tsx` + `PublicSiteChrome.tsx`）**：52px 吸顶磨砂顶栏（磨砂滤镜置于 `::before` 伪元素以防破坏子级 `overlay-surface` 毛玻璃），左侧 `LogoMark` + Rookie 字标，中间采用 Expo 式多列 AffectUI `PublicMegaMenu`（含独立滑行高亮槽、首次 hover 瞬时落位、110ms 离开防抖、`Escape`/方向键键盘导航，且全部 `<a href>` 完整保留在 SSR DOM 中），串联产品（`/engine`、`/studio`、`/desktop`、`/mcp`）、场景（`/use-cases/product-launch`、`/use-cases/talking-head`、`/use-cases/explainers`、`/use-cases/saas-demos`）、画廊（`/gallery`）、资源（`/compare/ai-native-vs-editor-plugins`、`skill.md`、`llms.txt`）与 `#faq`；右侧保留主题、语言、登录与主 CTA。所有公开路由统一经 `isPublicPathname()`（`apps/web/src/lib/publicSite.ts`）对未登录访客与爬虫开放，且统一使用 affectUI Clean / Motion（`BlurCrossfade`、`NumberTicker`、`Breadcrumb`、`SegmentedControl`、`TrendChart`、`SetupGuide`、`PublicFaqAccordion`）与 Hugeicons。
- **首屏与工作台（`LandingV2Hero.tsx`、`StudioShowcaseV2.tsx`）**。首屏介绍 Rookie 的剪辑师身份和开剪前的创作构思，宣传片以紧凑横卡打开播放器，桌面端与左侧按钮底部对齐，窄屏移至按钮下方并占满内容宽度。工作台背后的时间轴、音频波形、调色曲线与胶片向右缓慢平移，离屏或启用减少动态效果时静止。工作台（`StudioShowcaseV2.tsx`、`showcaseProjects.ts`）按 Stripe、Fortitude、Form、Britain 的顺序自动循环，4 个演示项目的媒体地址与画幅直接随 `showcaseProjects.ts` 绑定（与 `FilmsMarquee` 的 12 支精选轮换解耦，防止精选更新导致工作台演示静默隐藏），当前视频播放结束后切换到下一项，点选项目直接从头播放修改版。桌面与 Studio 共用基于 affectUI App Shell 的 StudioSidebar、StudioNavigation 和 ProjectFolderLabel，支持收起侧栏。首页、资产库、预设库和访客行只展示外观，不读取账号或项目。手机使用 affectUI Clean 的 SegmentedControl 切换项目。演示用 showcaseTurns.ts 提供两轮本地 Turn，交给真实的 TurnView 渲染。ComposerFrame 和 ThreadComposerBody 与 Studio 共用，演示输入区只读，附件入口禁用。每个项目立即显示两轮已完成的对话、折叠的 Worked 记录和操作栏，评分仅保留在当前演示。展开记录时暂停成片。工作台不设独立纵向滚动区。桌面右侧悬浮预览和三段编导稿，手机端在项目标签下直接展示预览，再展示对话。点击「拍同款」带 `referenceDemoSlug` 进入 `/home`。
- **预览性能**。工作台和样片跑马灯按视频元素的实际可见性播放，隐藏布局、离屏副本和后台标签页暂停预览。
- **样片跑马灯（`FilmsMarquee.tsx`）**：直接调用免鉴权公开接口 `GET /api/v1/catalog/showcase-demos` 与 `/home` 精选实时同步（离线/失败时优雅回退至最新 12 支精选旗舰清单，覆盖 `16:9` 与 `9:16`，已清退节日与旧版样片），画幅保持原比例和 5px 圆角。片名、类型与读取到的时长列在画面下方。桌面端全宽自动滚动，悬停暂停。手机、触屏和减少动态效果模式支持手动横向浏览。样片在原位静音循环。悬停或键盘聚焦时，画面右上角只显示声音开关，触屏上常显。点击画面无动作。一次只允许一支样片出声，鼠标离开或视频暂停时恢复静音。仅当展示的样片中有真实模板时，副标题才提示访客前往「精选」或「模板」使用母版。
- **幕后班底（`CrewSection.tsx`）**。标题为「Meet Rookie’s crew. / Six perspectives on your story.」。导演、动态设计师、剪辑师、调色师、声音设计师和审片师各用一个具体的剪辑选择说明职责。桌面保持六列错位排列，平板双列，手机单列。六枚设备的外壳与点阵动画分别见 `CrewBadge.tsx` 和 `CrewDisplay.tsx`，交互见 [UI 规范](UI_GUIDELINES.md)。
- **能力网格（`CapabilitiesBento.tsx`、`StoryPreviews.tsx`）**。标题为「Before the first cut. / There’s a story to find.」。第一排先给创作提案，再邀请访客选择情绪。第二排展示立体文字环绕、可拖动的暖调对比，以及温暖版短片的三个定帧和审片建议。调色使用样片海报和浏览器滤镜，手动操作接管分界线。审片直接展示温暖版在 1.7、3.7、5.7 秒的定帧图。回滚保留手动调色、选中的分镜、配乐和审片时间点。
  - 创作构思从 Films 中的 `vlog-discover-uk-montage` 选取高地、爱丁堡和热茶三个定帧，重新编排为从冷到暖的导演提案。访客可以选择单个镜头阅读构思，或顺序预览 9 秒分镜。
  - 情绪叙事使用 Films 中 `product-promo-starbucks-holiday` 的窗边、唱片和礼盒镜头，按不同顺序与节奏重剪，另配三段原创音乐。温暖、俏皮和悬念各 6 秒。浮动监视器播放选中的版本，`scoreEnvelopes.ts` 保存各自音轨按 60 毫秒采样的均方根振幅。默认静音，监视器离开可见区域或切换标签页时暂停并静音。回到画面时保留手动暂停状态。减少动态效果时由访客启动播放。
  - 图片和短片位于 `apps/web/public/landing/story/`。分镜、短片和审片文字均为预制示例，不能据此承诺线上每次自动生成的结果。
- **局部精修（`PrecisionEditing.tsx`、`useCutPlayback.ts`）**。标题为「Your call. / Down to the frame.」。`#workflow` 使用程序生成的动画短片《Echo》。向下滚动，播放器停在 4.9 秒，框选即将触水的橙色球并浮出审片意见。随后对照两版结尾，停在 5.3 秒。回滚时收起批注与选框。手动拖动后可在所选时刻切换 v1 / v2，离开演示区后恢复滚动控制。减少动态效果时直接显示静态对照。
  - `scripts/render_landing_echo.mjs` 生成动画、配乐、缩略图和波形。`apps/web/public/landing/review/echo.mp4` 顺序收录两个预剪的 6 秒版本，共用同一段合成配乐。片名从第 5 秒推迟到第 5.5 秒出现。时间轴仅标记这半秒，音乐波形保持不动。演示使用本地预制视频和批注，不提交审片请求或调用渲染服务。
- **复制 MCP 提示词（`CopyMcpPrompt.tsx`）**。官网顶栏和手机菜单暂时隐藏此按钮（`SHOW_MCP_PROMPT`）。安装指令可从 Studio 设置中的 API 密钥接入文档复制。
- **FAQ（`LandingV2Faq.tsx`）**。原生互斥 `<details>` 分组，支持 `#pricing` 哈希自动展开。首问默认展开，回答 Codex 和 Claude 借助本地工具也能剪视频时，为什么还值得为 Rookie 付费。费用项明确外部 Agent 与 Rookie 的用量分开计算。
- **收尾 CTA 与 Footer（`LandingV2Footer.tsx`）**。以「What are you making? / Let’s find the story with Rookie.」邀请访客创作，中英文变换选框均强调「Rookie」。保留开始创作与看真实成片两个入口。

### 1.1 视觉系统准则（莫兰迪矿物日蚀 + 黑白灰 UI）

详见 `docs/UI_GUIDELINES.md` §11，核心原则如下：

1. **莫兰迪低饱和矿物色系（Morandi / Muted Mineral，严禁紫色）**：所有卡片背景光晕采用混灰降饱和的矿物色（雾苔灰绿、北欧阴天岩蓝、徕卡银灰陶土、干沙陶土橙、锡灰石色），质感柔和耐看、不抢前景内容。
2. **几何背景（`AtmosphereBackdrop.tsx`）**。能力区五个工作窗口以柔焦反光和颗粒衬底，控制项均在窗口内。精修的 `aperture` 沿用柔焦灰绿反光。渐变光晕和胶片颗粒按主题缓存。
3. **前景纯黑白灰 UI + 极少量语义翡翠绿**：Bento 与 Precision Editing 内部软件窗口统一采用完全不透明的 `bg-[var(--lv2-card-bg)]` 与纯黑白灰层级，仅在状态点、时间轴改动区间和 `✓` 勾处点缀克制的翡翠绿（`emerald-500/600/400`）；全页卡片不铺设大面积鼠标扫光边框。

> 下文 §3～§5 保留为早期 V1 叙事与素材来源的历史参考记录；现役公开落地页以 §1 与 `components/landing/v2/` 为准。

## 2. 叙事立场

### 开剪之前，一起想象这支片子

**官网内容提案，尚未发布。** 依据[十项制片原则](DIRECTING.md)与[制片迭代的现状核对和验收](tasks/directing-and-review.md)。首页要让访客能说出两件事：Rookie 替我做了哪个有根据的选择？我的一句意见又改变了哪个镜头？第一次就喜欢提案、直接认可，也是一种参与。

#### 首屏与工作台

首屏沿用原有「Meet Rookie」主标题。副标题讲 Rookie 如何从素材里发现故事，带来让创作者重新看待自己作品的构思。中英文正文见 [copy.ts](../apps/web/src/components/landing/v2/copy.ts)。工作台标明演示，以下 FAQ 为候选文案，正式采用前核对普通新片路径。

| 位置 | 中文候选 | English |
| --- | --- | --- |
| FAQ | 我只有一句想法，也能开始吗？ | Can I start with just an idea? |
| FAQ 回答 | 可以。试着说「我想做一支英国旅行短片」。有照片就一起发来。先读读编导稿，告诉 Rookie 哪个瞬间想多停一会儿，或者认可这版安排再开剪。 | Yes. Try “I’d like a short film about my trip to the UK.” Add photos if you have them. Read through the script. Ask Rookie to linger on a moment you love, or approve the plan as it stands. |

工作台使用样片库中的公开影片。提案、对话和三段编导稿为双语演示稿。对话期间保留初剪静帧，改稿回复播完且预览画框进入视口 65% 后静音播放修改版。离屏或切到后台时暂停。演示可随时暂停，访客操作播放器后停止自动切换。减少动态效果模式直接显示完整对话和静帧，由访客切换项目。访客可以切换初剪与修改版、点击时间码跳转、拖动进度或开启声音。修改版在浏览器中对同一视频开头做局部取景，随后恢复全景，沿用原声。例如 Stripe 先给 49 美元一个特写，再露出完整结账页。演示不调用制作服务，不代表已生成独立的风格帧或导出文件。

#### Craft 样稿 · 《付款之后》

**暂时移出首页和导航。** Films 直接衔接 Crew。保留 `EditorialCraftComparison.tsx`、人像素材、双语文案和测试，方便日后复用同一画框切换两版构图的交互。

用[Loop Store 的合成案例](DIRECTING.md)（第 5 条）演示一次创作分歧。这里的文字是编写的演示稿，不能当成产品实录、真实客户证言或素材核查结果。现有同图剪法对比保留为手艺示例。只有两版开场都能实际展示后，再决定是否用这一段替换。

**同一支片，换一个开头。**

*Same film. A different opening.*

| 展示顺序 | 中文 | English |
| --- | --- | --- |
| 委托 | 帮 Loop Store 做支宣传片。 | Make a promo for Loop Store. |
| Rookie 的推荐 | 我想让第一次付款的人心里有底。开头让指针在付款键前停半拍，结尾让人看清收据在哪儿。 | I want first-time buyers to feel at ease. I’d pause just before the click and end on the link to the receipt. |
| 用户的一句话 | 安心是对的，但开头别让人紧张。 | Reassuring feels right. Can we lose the suspense at the start? |
| Rookie 的改稿 | 那就从付款成功开始。先让人看到收据在哪儿，再回到选方案。音乐一直轻轻走着，结尾回到这个画面。 | Let’s open on the confirmation. We’ll show where to find the receipt, then go back to choosing a plan. The music keeps flowing. We’ll end on that same shot. |

**让改动发生在同一块画面里。** 先看到原提案，再用「看改稿」切换同一时间段。允许回看和直接看结果。只在两版确有区别的地方标明改动，保留结尾作对照。访客可以不做任何选择，不强制回答偏好题。

| 右侧编导稿 | 原提案 | 听取意见后 |
| --- | --- | --- |
| 00:00–00:03 | “Meet Loop Store.”（指针滑向付款键，将要按下时停住。）音乐留半拍空白。 | “Meet Loop Store.”（付款成功状态已落稳，视线移到 View receipt 入口。）轻柔旋律连到选方案的画面。 |
| 00:17–00:25 | “Once your payment is confirmed, you can view your receipt.”（付款成功后，留足时间看清收据入口。） | 保留原句与入口。构图呼应新开场，观众这次知道怎样走到这里。 |

只拍到收据入口时，镜头停在入口。首尾两段是节选，完整提案仍可展开阅读。第一张图只说明焦点和构图。音乐有没有停、停顿是否让人紧张，用两段可听的短片判断；静音下写成拟议剪法。

#### 各章节何时可以这样讲

| 位置 | 可以先准备 | 公开展示所需证据 |
| --- | --- | --- |
| Hero、工作台、FAQ | 一句话委托、讨论脚本、确认后开剪。保留现有成片入口。 | 现有过稿流程可展示。A、B 用普通入口跑通后，再用可追溯的真实提案说明为何选某条录音或某个开场。 |
| Films、Craft | 挑一支能找回原材料和成片的作品，在预览内给出一个具体取舍。 | 片名、使用权限、稿件与画面相符。C 后可演示批准稿与成片对应。D 后用本片试排验证风格帧，标清来源；不以海报替代。 |
| Crew、Capabilities | 用具体剪法说明构思，邀请访客比较节奏和音乐如何改变情绪。 | E 后再展示独立审片的发现、改动和复看范围。区分盲看和对稿，不把模型复述写成真实观众反馈。 |
| Precision Editing | 明确标注《Echo》为交互演示，展示两个预剪版本的单处修改。 | F 通过后演示连续批注和合并提交；G 通过后再用真实工程展示修改处连播、上一版对照和完整播放。 |

**验收问题。** 先让没看过提案的人看开场，问「第一眼注意到了什么？感觉怎么样？」再展示对话，问「哪一处因用户的意见而改变？如果是你的片子，你想保留或改动什么？」和[制片迭代的整体验收](tasks/directing-and-review.md)分开记录官网理解度与产品实测结果。没有访客反馈时保留为未验证。

### 从免费本地渲染到付费剪辑

**首页要让用户能判断，交给 Rookie 后，自己少做了哪件事。** 只差本地导出时，直接推荐可免费完成它的路径。需要从多条素材中选镜头、对齐动作和解说、保留满意的部分再交第二版时，让用户看到具体的剪辑选择和可核对的结果。产品依据见[产品要求](PRD.md)，竞品事实与官方来源见[个人 Agent 视频工作流对比](research/agent-video-editors.md)。

| 页面位置 | 给用户看的证据 |
|---|---|
| 样片、剪法对比与声音演示 | 什么时候切镜头、为什么让下个镜头的声音先进入、人声出现时配乐怎样让位。常规剪法是本站自制示意，不代表任何竞品的输出。 |
| 局部精修 | 在 5.3 秒切换版本，看见原版已切到片名，新版仍在展示触水后的波纹。保留音乐和总时长只描述本例。 |
| MCP 接入问答 | 用户用宿主模型直接剪辑、上传音视频和图片、预览与接力。账户密钥也能直接剪辑。主动委托 Rookie 代剪会使用 Rookie 模型，可能消耗积分。 |
| 搜索与指定安装 | 对外唯一正式站点为 [Rookie AI 视频剪辑](https://rookie.neuronworks.co.uk/)。首页正文、FAQ、JSON-LD、canonical、站点地图、robots.txt、llms.txt 和公开 Skill 统一使用完整 HTTPS 地址。分开验收搜索答案是否引用官网与按指定入口安装后是否能操作工程。安装提示只含公开地址与变量名，密钥在宿主侧配置。 |
| 审片与交付 | 说清抽看的画面、声音检查及版本归属。特定的全片技术检测不等于逐帧人工审阅，示意动画不充当实测回执。 |
| FAQ 与搜索摘要 | 用更新一小段产品录屏解释何时值得付费。官网、结构化数据与 `llms.txt` 统一使用「Codex、Claude 借助本地工具」等场景描述。具体剪辑产品名称与来源只放在内部竞品研究里。 |

中英文 FAQ 与英文 JSON-LD 共用 `copy.ts`。修改收费表述时一并核对 SEO 摘要、`public/llms.txt`、[计费合同](BILLING.md)和现行条款。官网不得提前承诺个人模型直驱、CLI、零积分模式或未经验证的质量保证。

### 长期品牌人格

**Rookie 是一位有审美、有判断力、有专业制作能力的 AI 视频剪辑师。** 官网、宣传片、产品介绍和中英文文案都从这个职业身份出发。版式、标语和技术实现可以变化，剪辑师的身份始终保留。

- **有审美。** 让读者看见构图、色彩和声音如何引导注意力。用同一素材的不同剪法展示差别，让观众自己判断。
- **有判断力。** 写清 Rookie 在什么时刻做了什么选择、为什么这样剪。例如，人物说完关键一句后，镜头多停一拍，让观众看见她的反应。
- **有专业制作能力。** 用具体交付说明能力。例如，改第 5 秒的标题时，其余镜头和原来的混音保持不变。引擎和工具放在需要解释实现方式的地方。

「幕后班底」展示同一位剪辑师背后的专业分工。每个角色讲清一项职责和可见结果。用户始终与 Rookie 对话，无需分别管理多个角色。

**中英文示例**

> Rookie 让海浪声先响起来，再从车窗切到海边。
>
> Rookie brings in the sound of waves before cutting from the car window to the beach.

**审稿时问一句**：读者能指出 Rookie 做了哪个剪辑决定，以及它给画面或声音带来了什么变化吗？能用成片或交互展示的地方，优先让作品说话。

### 成片质量是剪辑的完成标准

**Rookie 追求高质量的成片。** 由创作者决定何时、在哪个平台发布。官网、宣传片和产品介绍的所有语言版本都遵循这一原则。

- **禁止**用「直到成片发布」「直到成片可以直接发布」「打磨到可发布」及 “until your video is ready to publish”“publish-ready” 等同义表述作为品牌承诺或剪辑的完成标准。
- **首屏讲创作构思，样片展示成片质量。** 具体剪法留给样片和核心能力区展示。
- **区分功能和承诺。** 下载、导出、用户主动发布、发布授权及风险提示照实描述。「新品发布会」等内容题材不受影响。

### 文案与事实边界

- Rookie 是通过对话操作同一部作品的 AI 视频剪辑师。用户提供素材和目标，看片后指出要改的画面，继续打磨到交付。Skill、制作方法与渲染是内部能力，不要求用户理解或安装。
- 品牌统一写作 **Rookie**。中英文官网文案禁用带有菜鸟感、新手自嘲或贬低读者的措辞。
- 官网文案直接描述创作动作和结果。禁用「你说我来剪」「你定方向我……」等仆从句式、「把某某剪成某某」的广告句式和用否定罗列卖点的防守型减法句式。营销层使用用户熟悉的语言，禁堆叠底层参数、引擎名或实现术语。
- 单助手叙事：用户提出目标，通过对话完成创作与修订；内部工具与子 agent 不承担品牌主语。
- 当前视频产品表达统一为**产品宣传、口播动效、文字动画、知识讲解**。多形态是能力，不是一次输入固定生成全套的承诺。
- 不虚构发布、合规、渠道、社交链接、折扣或质量承诺。多语言文案只陈述当前真实规则。

## 3. Hero、导航与内测商业面

- 品牌、版权与 SEO/分享信息统一使用 **Rookie**。首屏直接向用户介绍「你的 AI 视频剪辑师」，保留与用户及其团队的关系。副标题简洁有力，避免罗列剪辑步骤和技术细节。中英文正文与按钮以 [copy.ts](../apps/web/src/components/landing/v2/copy.ts) 的 `hero` 为准。
- 标题按语义换行，避免拆开「团队」或「video editor」。桌面端左侧文案与右侧宣传片垂直居中，手机端海报放在操作按钮下方。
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

Footer 采用左品牌与版权、中间四栏（Product：`/engine` `/studio` `/desktop` `/mcp`；Use Cases：`/use-cases/product-launch` `/use-cases/talking-head` `/use-cases/explainers` `/use-cases/saas-demos`；Resources：`/gallery` `/compare/ai-native-vs-editor-plugins` `skill.md` `llms.txt`；Legal & Social：Terms、Privacy、X、Discord、TikTok 及已配置的 YouTube/Threads/Reddit）、右侧回到顶部链接的极简网格布局。所有公开页面保持单一英文 `https://rookie.neuronworks.co.uk/...` canonical（不加同 URL 的 `hreflang="zh"`），与动态 `/sitemap.xml`（含 `video:` 扩展）同步；`/_app` 与 `/v/$token` 保持 `noindex, nofollow`；`/s/$slug` 不外露 demo prompt；Desktop Pro 商业分层定型前不上 `/pricing`。当前未有真实目的地的社交栏目仅在配置后渲染真实外链，不用空 href 或弹窗冒充链接。

公开配置统一位于 `components/landing/content.ts`，经 Vite 环境变量注入；`apps/web/Dockerfile` 与根 `docker-compose.yml` 同步传递这些 build args，避免本地与线上曝光不一致：

| 变量 | 用途 |
|---|---|
| `VITE_DISCORD_URL` | Discord 正式邀请链接 |
| `VITE_YOUTUBE_URL` | YouTube 频道 |
| `VITE_X_URL` | X 账号 |
| `VITE_TIKTOK_URL` / `VITE_THREADS_URL` / `VITE_REDDIT_URL` | TikTok / Threads / Reddit 公开主页 |
| `VITE_DESKTOP_MAC_DOWNLOAD_URL` | Rookie Desktop for Mac 正式安装包地址（未配置时回落进入 Studio Beta 引导） |
| `VITE_WECHAT_GROUP_QR_URL` | 微信群二维码图片 |
| `VITE_SUPPORT_EMAIL` | 客服邮箱，生成 `mailto:` 与 Organization JSON-LD |
| `VITE_TERMS_URL` / `VITE_PRIVACY_URL` / `VITE_REFUND_POLICY_URL` | 已存在的法务页面 |

未配置的渠道或法务项不渲染，禁止使用平台首页、空锚点或“待接入”弹窗冒充真实入口。公开收款前的支付、税务、退款和法务上线门继续归 `PAYMENTS.md`。

## 7. 当前验证边界

2026-11-23 核对线上旧版首屏与 Story 后，在本地生产构建以 Chrome 实测英文浅色桌面（1440×900）、中文深色手机（390×844），以及减少动态效果的英文手机（375×812）与中文桌面（1280×800）。覆盖首屏和分享标题、Showcase 键盘切换、媒体播放及离屏暂停、Story 样片和续改、Skills 选择、FAQ 展开。上述视口未见页面横向溢出或 hydration 报错。登录弹窗与模拟登录态进入 `/home` 已实测。TypeScript、构建和两份 Landing 定向测试（5 项）通过。真实邮箱登录、后台制作、修改后成片与公开授权另行验收。

FAQ 桌面保留约 60svh 的滚动停留距离，舞台 sticky 于导航下方，不拦截滚轮。FAQ 使用同名 `details` 互斥分组，展开一项会关闭其余项；展开后若内容超出可用视口，自动恢复自然文档流，保证答案可读；收起后恢复停留。手机与 reduced-motion 不固定。

## 8. 公开 SSR 路由矩阵、SEO/GEO 契约与首页待决项（2026-12-29）

### 8.1 官网 × SEO / GEO 全链路映射

采用 **Expo.dev「克制美学首页 + 丰富 SSR 纵深子路由」** 架构：首页 `/` 保持克制与电影感，所有高密度技术事实、计算电影学算法（RAM-4）、LiveBench v2、Desktop 与垂直场景纵深由可独立抓取、独立建索引的 SSR 子路由承接，并经 Header Mega-Menu、Footer 四栏目录、动态 `/sitemap.xml` 与 `llms.txt` 形成闭环：

- **产品纵深路由**：`/engine`（RAM-4 情绪 × 故事弧线、`0.0–10.0` TrendChart、OKLCH 色彩管线、Studio WebGPU 3D 与四总线 DAW）、`/studio`（LiveBench v2 审片台、框选精修、文稿与声场、Hold-B A/B 对比）、`/desktop`（Rookie Desktop for Mac Beta、`⇧⌘6` 录屏、过稿前本机模型 0 积分、Creator Ops 8 平台）、`/mcp`（Streamable HTTP MCP、53 个零积分云端时间线工具）。
- **垂直场景路由**：`/use-cases/product-launch`、`/use-cases/talking-head`、`/use-cases/explainers`、`/use-cases/saas-demos`（由 `apps/web/src/lib/useCases.ts` + `UseCasePage.tsx` 驱动，实时挂载对应真实成片 `/s/$slug` 与一键 `stageLandingCreate({ prompt })` 预填 `/home`）。
- **对比与作品档案**：`/compare/ai-native-vs-editor-plugins`（AI 原生引擎 vs 外部剪辑软件 MCP 插件深度对比）、`/gallery`、`/s/$slug`（动态 `VideoObject` + `BreadcrumbList` + 相关成片内链）、`/terms`、`/privacy`。
- **机器可读与索引契约**：`/sitemap.xml`（`publicShowcase.ts` 动态合并所有公开路由 + 生产库公开成片 `<video:video>`）、`apps/web/public/llms.txt`、`apps/web/public/robots.txt`、`apps/web/public/google4a87ecc3d0544de2.html`、`apps/api/app/platform/api_keys.py`（`skill.md` 支持 `HEAD`）、以及待部署后发布至官方 MCP Registry 的 `server.json` 与 `apps/web/public/.well-known/mcp-registry-auth`。
- **不可破坏的 6 条硬红线**：① 保留 `routes/index.tsx` 的 `head()`（`https://` canonical、`llms.txt`、`skill.md`、`Organization`/`WebSite`/`SoftwareApplication(USD)`/`VideoObject`/`FAQPage` JSON-LD，严禁加回同 URL `hrefLang="zh"`）；② 首页 Header/Footer 保留真实 `<a href>` 指向全量公开路由；③ 不破坏 `/gallery`、`/mcp`、`/compare/ai-native-vs-editor-plugins`、`/s/$slug`、`/sitemap.xml`、`robots.txt`、GSC 验证文件与 `.well-known/mcp-registry-auth`；④ 登录域 `/_app` 与分享域 `/v/$token` 保持 `noindex`；⑤ 动效装饰层与遥测数字须经 `useHydrated` 隔离，不得污染 SSR `<h1>`/`<h2>`；⑥ 每次改动须跑通 `publicSite.test.ts`、`parity.test.ts`、`landingCreate.test.ts`、`StudioShowcaseV2.test.tsx` 与 `vite build`。

### 8.2 首页 `/` 改版讨论记录与暂缓原因

本轮仅先落地全站子路由矩阵、Mega-Menu/Footer 升级与 `StudioShowcaseV2` 恢复，**首页 `/` 主体（Hero / Films / Crew / Capabilities / PrecisionEditing / FAQ）有意暂未大改**，待新接手会话与创始人最终敲定以下几处取舍后再做极简手术刀式更新：

1. **主体定位张力（「用户的剪辑室」vs「Rookie 这个人的剪辑室」）**：参考 FLORA AI（"Your creative environment / Ask Ivy to…"）的克制高级感与 Desktop 强推，以及 Devin AI 的工程真实感，已收敛方向为「**Rookie 的剪辑室，你坐导演椅**」，但首页 Hero 话术尚未最终定稿（是否引入类似 `Ask Rookie to ...` 的副标题/占位引导）。
2. **首屏加输入框的“玩具感”风险**：越来越多 AI 视频站（如 Agent Opus）在首屏放 prompt 输入框降低体验门槛，但做重了容易滑向“一输入就吐塑料成片”的玩具感，且与 Rookie「先共创构思再开剪」及「无玩具感、专业逼格」心智冲突；目前共识是**不推翻现有 Landing V2 版式**，只在保留原骨架前提下克制地评估「 下载 Mac 版」按钮 + 一枚极简单行输入框（支持 `stageLandingCreate({ prompt })` 带入 `/home`，并可结合 AffectUI `BlurCrossfade` 做轻量轮播示例）。
3. **首页美学留白 vs GEO/SEO 纯文本事实密度**：首页若堆满大段文字会破坏苹果/Expo/FLORA 级极简美感；已通过将硬核长文（RAM-4 / OKLCH / LiveBench / Desktop / 4 大场景 / 竞品对比）承接到 12 个独立 SSR 子路由缓解矛盾，首页后续仅需在首屏/章节小标题做轻量化事实对齐（替换过时的“6 人虚拟团队”与纯文艺隐喻），再由 GEO 侧最后统一核验部署与发布官方 MCP Registry。
