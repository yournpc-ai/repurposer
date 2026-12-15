# Video Project — 视频作品、Skill 与渲染目标架构

> Agent 的模型可见工具、执行合同与验收状态见 [Agent Editor 主合同](tasks/new-agent.md)。本页记录作品结构、渲染边界及后续专业编辑目标。

> 本页负责作品模型、可编辑边界与 video-spec。网页宣传片、Vlog 与 MG 是其中的具体消费者。ASR 选段、固定视口、字幕和配音沿用 Composition 对象。当前唯一的视频引擎、风格与创作主规划见 [下一代视频引擎与创作主规划](tasks/nextgen-video-engine-and-creation-plan.md)。旧 Film/Clip 内容沿用既定数据边界，定向清理须有明确授权，schema 变更走 Alembic。

## 0. 核心决策

1. **Working Draft 是所选 Composition 的当前内容。** Project 承载 Chat 和执行上下文。同一 Chat 可通过 @ 指定不同影片，每部影片都有一份持续编辑的当前稿。Working Draft 沿用 Composition 与当前内容指针，无需独立实体、JSON 或同步状态。
2. **CompositionVersion 在后台自动保存不可变修改历史。** 每次成功编辑经唯一写口推进当前指针，为 CAS、幂等重放、恢复与导出固定内容。设置、素材引用与 Timeline 均由版本承载。现存 Scene 依赖的退役边界见 §3。
3. **Track 上是 Clip，Clip 内是 Object**；代码动效用 `insert_program` 写入视觉轨上的 `ProgramObject`，可作主体或叠加层。Animation 统一作用于 Object 属性，Transition 表达 Clip 之间的衔接。
4. **编导脚本按时间描述画面和声音。** 用户通过时间点、画面描述或框选定位当前版本中的对象。脚本不产生额外的时间线层级。
5. Home 样片可提交结构化参考或模板版本。自由对话从自然语言、附件和 @ 引用开始，Agent 从 `available_skills` 静默按需 `load_skill`，所有入口共用作品版本与编辑工具。
6. **Chat 接收用户目标**。Agent 选择原生工具，Worker 执行各自领域的后台工作。
7. **video-spec 是唯一在线渲染契约**，renderer-neutral；旧 ClipSpec 与 Film 实现已退出，不建设第三套永久视频架构。
8. **不为旧 FilmStoryboard、film-spec、ClipSpec 或旧项目内容建设迁移层**。旧 Film 与 Clip 的实现已删除；保留新 CompositionVersion、素材和必要共享血缘，退役产物只做定向清理。
9. **同一作品允许混合画面来源**：原生文字/图形动画、已有实拍/图片、模型生成媒体及程序化画面可共同参与合成。内容类型与生产方式分开；支持范围以当前能力声明为准，文字动画不冒充自由 2D/3D 创作。
10. **所有创作来源共用同一个可精修作品**。固定 Skill、外部 Skill、自由设计和 Generator 均落到 Tracks / Clips / Objects / Animations / Audio / Speech / SourceSnapshots。Agent 可组合原生编辑，播放相关画面、核对声音后继续修订。后续编辑与 Worker 使用作品和固定来源。

**核心产品原则**　用户在 Chat 中说“左移一点”“再小一点”“播这一段”，Agent 都在同一份影片上操作。工具只提交指定的领域修改，保留无关对象、来源引用和动画。Agent 可以保留暂时不理想的构图，按需看片、继续修改或如实收尾。[Agent Editor 停止条件](tasks/new-agent.md#84-停止条件)

原生编辑、局部预览与正式成片的实际范围见 [I6 收官记录](tasks/agent-editor-evidence/iteration-6/final-closure.md)。

### 0.1 长期创作方针（所有阶段施工必读）

**先读[十项制片原则](DIRECTING.md)。** 普通新片先把台词与括号里的画面一起交给用户讨论。稿件、风格帧和审片承诺依附作品与消息版本，沿用 §3 的时间定位，不引入新的时间线层级。

产品是**通过自然语言自主操作持久视频工程的专业 AI 剪辑师**。Chat 是入口，Skill 按需提供方法。用户提出要求、查看结果、多轮修改并交付作品；不要求用户理解轨道、节点或编写代码。A–C 基线与统一后续合同建立可持续扩展的基础，不要求一次达到参考作品的全部制作质量。

1. **少量能力组合出丰富作品**：优先建设素材、时间、叠放、文字/图形、动画、声音与可再生产媒体等可复用能力。代表样片是阶段验收，不是永久模板上限；不为单条参考片预建完整 NLE、3D 引擎、特效库或通用插件平台。
2. **原生内容与媒体生产互补**：需要精确独立修改的文字、图形等保留原生身份；复杂、特殊、变化快的画面可通过程序或模型生产为媒体，并保留可再次生产的来源。创作层统一用 `GeneratorObject` 表达后者，具体边界见 §4.3.2。
3. **代码也是创作材料**：受控程序路线须允许 Agent 根据需求编写、修改视觉程序，经预览反馈改善结果，不能只调用开发者预置效果。`draw-2d` 承载受控 2D 绘制；`remotion-project` 允许 Agent 按讲稿、文案和素材编写完整 Remotion 工程，包括多文件、多组件、共享 helper、Composition 注册与内部时间线。现役工程在上游隔离烘焙为固定媒体，最终 video-spec 仍无 React/Remotion。程序的执行权限和资源上限由宿主校验，不能通过创作代码调度业务、计费、访问数据库或任意网络与文件。
4. **当前稿自动保存，正式文件在导出时固定。** 创建工程时保存空时间线。原生编辑 Tool 持续修改 Working Draft，用户无需在操作间选版。明确授权后，ExportJob 钉住此刻内容与渲染规格；旧 Output 继续指向原文件。
   Agent 自主选取局部或接缝观察；用户指定范围时准确播放，要求逐段审片时按指定时间范围推进。每次预览保留实际来源与时间窗。
5. **模型独立是领域边界，不是全模型已支持的声明**：作品、Skill、编辑操作不绑定某个模型品牌；文本/代码创作模型与媒体生产模型可不同，provider 能力、私有参数和用量留在适配边界。按真实消费者接入和验证，不先搭全供应商框架，也不承诺任意模型都有相同能力与质量。
6. **分开验收表达、执行、创作、编辑**：能保存不等于能渲染，能渲染不等于 Chat 能稳定创作，媒体可播放不等于内部元素可编辑。每批说明四层的实际出口、证据与未支持项；通过动态预览和必要试听判断结果，静帧/结构检查不代替视听验收。
7. **Skill 保存方法，扩展由真实需求驱动**：内置与外置 Skill 共用 `SKILL.md`、shot cards、sequences、静态 library index、demos 与可选 template 六类逻辑资源；Agent 经有界只读工具渐进读取选中的卡片、arc、预览和参考源码，不一次注入全包，也不建立 ShotRecipe 或运行期镜头注册表。外部能力按形态内化：instructions → 创作方法，结构 → VideoTemplate，局部参数 → Preset，媒体 → Asset/SourceSnapshot，动作 → 注册工具/provider，视觉程序 → 受控 Generator。声明式能力可校验后加载。外部脚本与普通 TSX 读取均为只读参考。包显式声明的 TSX 入口、源文件和固定资源经宿主校验及依赖锁定后，可组成不可变 Generator，按需交给现有隔离 runner 执行。字段、函数和执行能力随首个真实消费者增补；现有能力按统一合同分批交付，不因作品复杂便预设新的大阶段。

一个 Composition 至多绑定一个 Skill 版本。一个 Chat 内的不同作品可以分别使用各自的 Skill。已保存作品的定向编辑沿用作品来源与当前版本。

基础能力能够组合出同类作品，不等于能自动复现参考视频的全部创意、素材质量、节奏和人工设计。阶段出口允许用户提供素材、反馈与多轮指导，不以世界级自动创作为当前封板条件。

## 1. 行业坐标与名词

### 1.1 Composition / Sequence 与行业坐标

- [Final Cut Pro 创建 Project](https://support.apple.com/guide/final-cut-pro/create-a-new-project-verdb79783e/mac) 将 Project 定义为安排和编辑媒体的可编辑项目，并携带视频、音频与渲染设置；Project 不是导出的电影文件。它上面还有 Library/Event；不能据此把本产品已有的 Chat 项目与一部影片合并。
- [Final Cut Pro Magnetic Timeline](https://support.apple.com/guide/final-cut-pro/intro-to-the-magnetic-timeline-verb8fcfc133/mac) 使用 primary storyline、connected clips 与 connected storylines 维持同步；本架构借鉴其连接与分组思想，但不复制磁吸、自动 ripple 或 trackless 编辑。
- [Final Cut Pro roles](https://support.apple.com/guide/final-cut-pro/intro-to-roles-verafcc84f77/mac) 用角色组织 clips 和音频 lanes；本架构把 `role` 作为 Track 的分类元数据，不把 role 与固定 Track 混为一谈。
- CapCut 官方资料使用 project/draft、timeline、track、clip、split、text、audio 与 transition 等词，并强调多轨对齐；[官方基础编辑说明](https://www.capcut.com/resource/how-to-use-capcut) 和 [桌面多轨说明](https://www.capcut.com/resource/capcut-ipad-vs-desktop) 不提供可直接照搬的正式 schema。`Draft` 在本项目已有大量“未确认草稿”语义，不作为新的作品根名称。
- [OpenTimelineIO 的结构](https://opentimelineio.readthedocs.io/en/latest/tutorials/otio-timeline-structure.html) 提供 Timeline / Stack / Track / Clip / Gap / Transition 与 RationalTime 的可交换参照。未来适配器可以映射这些概念，但 OTIO 的根命名不反向决定本产品的作品身份。
- [After Effects Composition](https://www.adobe.com/learn/after-effects/web/understanding-layers-composition) 组织视觉元素、时间动画与 transform；[Premiere Sequence](https://helpx.adobe.com/premiere/desktop/edit-projects/change-clip-sequence/create-a-sequence.html) 组织并行音视频轨道、片段、转场与效果。两者均可表达完整影片，不是跨厂商强制标准。本产品选择 **Composition**：当前同时面向 MG、网页画面、文字与媒体的时空组合，用户经 Chat 和对象属性组件编辑，不以专业剪辑时间线界面为前提。
- Composition 是领域数据身份，不是 Remotion/React 类型；用户界面使用影片名称、画面、字幕和版本等自然表达。工具身份见当前注册表。

### 1.2 本架构词汇

| 名词 | 定义 | 明确不是 |
|---|---|---|
| **Project** | 一个 Chat 及其创作上下文、素材引用、各领域 Job 与 Outputs，可创作多部影片 | 不是一部影片的身份，不限制跨 Chat 引用 |
| **Composition** | 一部视听作品持续修订时保持不变的身份，拥有当前版本引用 | 不是 Project、Timeline、Output 或渲染器组件 |
| **CompositionVersion** | Composition 的一个不可变编辑版本 | 不是整个 Project 的快照，不是 Run、Output 或消息草稿 |
| **Timeline** | CompositionVersion 内的 Track、Clip、Transition 与时间结构 | 不是 Project 之上的根实体，不单独建 Timeline 表 |
| **Scene** | 作品中的叙事范围与导演分组 | 不是 Track，不等于单个素材切片 |
| **Track** | 横贯整个 Timeline 的视觉或音频轨道 | 不嵌在 Scene 内 |
| **Clip** | Track 上具有输出时间范围的编辑项 | 不再专指旧 clip-spec；无需 `is_clip` |
| **Asset** | 视频、音频、图片、网页、文字稿等源素材 | 不是时间线实例 |
| **SourceSnapshot** | Asset 某次采集/处理后的不可变内容快照 | 不是会随 refresh 改写的“最新素材” |
| **Object** | Clip 内可渲染、可变换、可动画的内容 | 不自行决定所在 Track 与输出时间 |
| **Animation** | 针对 Object 属性的关键帧动画 | 不是 Clip 间 Transition |
| **Transition** | 同一 Track 上两个 Clip 的衔接关系 | 不是单对象 fade/zoom |
| **Storyboard** | CompositionVersion 按 Scene 聚合的分镜读面 | 不另存第二份可编辑作品 |
| **Output** | 某个 CompositionVersion 制作出的交付产物 | 不是可编辑版本 |
| **VideoTemplate** | 可实例化为 CompositionVersion 的声明式影片结构 | 不是 PromptTemplate，不是执行代码 |
| **Preset** | Animation、Caption、TextStyle、Audio 等局部参数组合 | 不是整部影片模板 |
| **Skill** | 可版本化、保存、导入的创作包，可含 instructions、VideoTemplate、Presets、输入要求与示例 | 不是 Tool，不授予权限 |
| **PromptTemplate** | composer 的可见提示词预填 | 不携带隐藏执行参数；不承担 VideoTemplate 的结构确定性 |

同一 Project 可同时创作长宣传片、短广告等多个 Composition，分别持续修改。独立维护的语言/画幅成片可有独立 Composition 并记录来源版本；一次性导出格式差异属于制作参数。首版不建设分支管理 UI 或完整变体系统。

全局素材库是用户可跨 Chat @ 引用的素材与产物读面，不另存一套作品内容。Project 不是全局引用的权限边界；任何引用均由服务端按 owner/权限解算。Skill 只保存创作方法；引用既有产物、继续修订或作为新影片素材，不需要“复制确切作品”功能。

## 2. Composition 与 CompositionVersion

### 2.1 结构

```text
Project / Chat
├── 素材与全局库引用
├── Composition A / B …       origin_project_id 记录创作来源
│   ├── owner / current_version
│   └── CompositionVersion 1 … N
│       ├── settings / creative_state? / sources / scenes / timeline
│       └── skill_provenance / content_digest / base_version_id
├── MediaJob / ExportJob        属于本次执行所在的 Chat
└── Outputs                   钉 Composition 与确切版本
```

Composition 使用独立 id 与 owner，`origin_project_id` 记录来源而不锁定编辑入口；跨 Chat 的引用、修订与执行事件保留各自 Chat 血缘。删除 Chat 与全局素材的保留/删除关系须在 A 的 schema 冻结前明确，不得默认级联删除跨 Chat 使用中的作品与快照。

`CompositionVersion` 自身直接承载下列字段，不再包一层 Document：

| 字段 | 职责 |
|---|---|
| `schema_version` | 后续向前演进的 schema 版本；不等于旧 Film 数据迁移 |
| `composition_id` | 所属作品身份；不能用当前 Chat 的 project_id 代替 |
| `version` | Composition 内单调递增版本号 |
| `base_version_id` | 本版基于哪个版本产生 |
| `settings` | 帧尺寸、fps、timebase、sample_rate 等制作设置 |
| `creative_state` | 可选的单一创作状态载荷：Brief、BrandProfile、Source refs 与 digest；历史版本为 NULL，修订继承未改部分 |
| `sources` | 本版绑定的 SourceSnapshots 与素材槽位 |
| `scenes` | 叙事范围、导演意图、画面描述与脚本 |
| `timeline` | Tracks、Clips、Transitions |
| `skill_provenance` | 实例化所用 Skill/Template/Preset 版本；仅为血缘，不是运行依赖 |
| `content_digest` | 规范化后的版本内容、设置、素材快照与创作 provenance 的身份；不含呈现回执和临时签名 URL |

### 2.2 唯一写口与并发

空 Composition 保存初始画布与帧率。configure_timeline 设置工程参数，insert_* 将固定素材和原生图文放入轨道。每个编辑 Tool 以 opening、原生 call ID 和当前 base_ref 提交修改。服务端定位目标 Clip 与来源，使用 apply_composition_edits 校验内容、插入不可变版本并以 CAS 更新 head。失败时可以读取实际 head 再作决定。

预览绑定版本、摘要和时间窗。导出提交时固定版本与输入，后续编辑可以继续推进 head。审片与交付读取原 opening 的 Output 和版本。Skill、Renderer 与工具循环共用这套内容和版本事实。

- 相同 owner/Composition/request_id 的同一提交重试返回已提交结果；同 key 不同载荷拒绝。请求幂等与并发检查分开，不能用过期版本错误代替成功请求的恢复。
- change_set 由系统比较 base/result 得出，不由模型自报。未触碰的 Scenes、Tracks、Clips、Objects 保持原值；确定性地刷新或清空受影响的描述/派生字段不视为额外创作。
- 新版本不反向改写已提交的导出 或已交付 Output。Output 钉 `composition_id + composition_version_id + content_digest`，其 `project_id` 记录本次制作所在 Chat；旧 Output 在新制作真实完成前保持可用。
- 新视频 Output 的既有 `work_id` 映射到 Composition.id，承接现有发布/归档作品锚；内容版本、Output 行与制作尝试不混用。旧 Clip/非视频的 work/edit/restore 契约保持当前作用域。
- `ProjectBrief.creative_state` 保存创作中的约束、来源与品牌事实。已保存内容和摘要归不可变版本。普通用户问题及费用授权保存在原消息。
- `get_video_version(version_id | composition_id + current)` 是明确版本读面；多影片时不得用“本 Chat 最新视频”替代目标解算。

### 2.3 可审阅呈现也是版本事实

`storyboard_payload(version)` 由服务端从保存后的 CompositionVersion 确定性生成，向工具与 LLM 提供完整分镜事实和回退事实标签。用户可见呈现不是这份 DTO 的技术表，而是 LLM 基于这些事实写出的简洁 Markdown 创作概要：整体方向、主要段落的画面与动作，以及有助于理解的屏上文字、旁白和音频事实；标题、列表或表格按内容自由组织。`visual_description` 是画面描述的主要来源，缺失时只能概述真实结构支持的事实。保存版仍是唯一制作真相，概要不是第二份可编辑作品数据。

呈现记录持久化 `presented_message_id + presentation_digest + composition_version_id`。消息块只保存版本引用；可见 Markdown 走普通 assistant 正文与 Streamdown，保存版事实就绪且分镜 Markdown 完整打字释放后才 ACK。ACK 同时匹配该块的版本/已有 `content_digest` 与当前 DTO 的 `presentation_digest`，再更新版本外呈现回执；旧引用缺失的 content digest 在这次真实呈现时补齐。刷新后旧展示摘要不得否决当前真实呈现，过期摘要回放仍拒绝。这里的“完整呈现”指分镜表与创作概要已经释放，不要求技术字段全量上屏，也不证明用户主观已读。展示 ACK 只确认呈现。导出按当前操作取得授权。

### 2.4 内容、执行与产物身份

保存内容使用 content_digest；预览指定版本、摘要与时间窗。ExportJob 保存 version_id 和 render_spec，成功输出保留独立的 Output ID、版本与字节摘要。编辑可以在导出过程中生成更新版本。重放原调用读取原 Job，已授权的导出继续使用原输入。

## 3. 编导脚本、时间定位与现存 Scene 依赖

**目标模型**。脚本中的时间范围可以重叠，也可跨越多个 Clip。一个 ProgramObject 可以连续表现多次画面变化。用户指认一处画面时，以所看版本、时间和可选的选区查找对象。批量操作显式指定目标，实际影响范围由编辑结果确定。渲染缓存分段由引擎计算，不参与对象寻址。

**迁移边界**。下文的 Scene、Clip.scene_id 和按 Scene 聚合的 Storyboard 属于现存实现，计划退役。新功能不依赖这些字段，也不为脚本段落分配持久 ID。退役前需单独验证跨切点的转场、旁白、字幕和混音，详见[样本与依赖](tasks/rookie-for-agents.md#按版本时间和画面定位目标工程尚未迁移)。

### 批准稿与工程版本

**许可与恢复**　普通新片委托整稿通过后默认进入 `delivery`（制作、预览、审片并自动 `export_video()` 交付成片），扣费确认沿用用户全局偏好；仅当用户明确要求「只要草稿 / 先别导出」或「只要脚本」时收窄范围。已有作品的局部续改直接以 `status="edit"` 授权落轨（隐藏 `record_creative_decision` 且禁止 `revise` 将 `edit` 降级回 `discussion`）。报价与建单均核验此刻的作品与版本。

`insert_sfx` 实际放置时随落轨回执记录原生调用、请求标识、参数指纹、父子版本与摘要。恢复从批准基线沿同一作品连续核对。旧记录缺少标记时仅采信与回执、版本和归属互相吻合的放置操作。仅合成未落轨没有剪辑版本。不能以项目最新版本补足断链。

修订依据 `revision_source` 沿用 `ProposalRef`，从原消息校验作品、项目、文档与摘要后回读。撤回邀请或只交脚本时可保留修订依据。它没有批准效力。重新呈稿写入新的消息块和引用，后续确认仍要通过当前邀请、附图、版本及未决事项校验。历史消息不被重写。

```mermaid
flowchart LR
    P[项目和所选作品] --> M[呈稿消息]
    M --> D[director_script 原文和文档 ID]
    M --> F[proposal 范围、帧与证据]
    D --> R[原文哈希与基线版本]
    F --> R
    R --> U[用户 opening 的决定]
    U --> C[CreativeState.commitments]
    L[DirectorLedger 导演执行选择] --> V[不可变 CompositionVersion]
    C --> V
    O[历史 Output] -->|固定版本| V
    V --> E[read_review_basis]
```

[确认实现](../apps/api/app/chat/creative_review.py)以项目、会话、作品、基线版本、消息 ID、文档 ID 和 SHA-256 核对呈交的正文、文档块和附件。已有作品沿用 Composition.id。尚无工程的项目以项目 ID 标记唯一待建作品，第一次授权写入时由 `apply_composition_edits` 绑定实际 composition_id。呈稿、读旧稿及代表帧本身不建工程版本。编辑、音效落轨、模板写入均携带创作依据，内容 CAS 和请求指纹仍由同一写口处理。旧 JSON 缺 commitments 或为空时按原格式计算摘要，不回填猜测的批准。

用户要求看原话、所选问答及其修改，认可方向看 `style`，有效整稿看 `approved` 与 `approved_by`，直接委托看 `exception` 与原话。尚未认可的提案只在消息中。传播目标、受众、情绪、事实、台词、视觉重心、动作证据与声音锚点以呈交稿原文为准，`evidence_ids` 指向获准使用的固定 SourceSnapshot，按 ID 和摘要回查。导演账本按同一作品与批准依据恢复，记录节奏、视觉锚点、用料与转场安排。实测词轴和节拍可调整预计时长，用户硬约束或事实变化需重新商议。版本内的时间与来源按真实媒体和时间线核验。

**风格帧的来源与边界**　[试排](../apps/api/app/tools/video/style_frames.py)只在内存编译一个镜头。它沿用正式 ProgramObject、字体、固定素材与浏览器沙箱，避免另一套模板或正式工程写入。工作草稿、版本指针、Output 和媒体作业都保持原状。模型提交目标画幅、预计时点、镜头意图、程序和图片快照 ID，收到实际 PNG 解码后的有界观察图。无素材的原生图形标作创意示意。素材试排仅证明绑定了哪些图片，不能证明主体清楚、品牌准确或动效成立。

[帧回执](../apps/api/app/chat/style_frames.py)的 owner 与项目取自 SourceSnapshot。不可变 image 的 `meta.proposal_frame` 固定 opening_id、work_id、base_version_id（允许空）、drawing、started_at、png_at 和 frame。服务端以原始 PNG 算 digest，以绘制输入和素材摘要算 input_digest，签发包含二者及 snapshot_id、at_seconds、intent、kind、sources 的 ProposalFrame。相同开场轮及输入复用前重验来源和原图。提交时重查当前开场轮、恢复序号、作品版本和来源，新轮不能挂旧回执。未呈交图不进入 Chat 图片读口或常规素材目录。

正文、文档与帧序列同存、同算批准摘要（图注仅保留不超过 120 字的单行 `intent`）。独立认可进入 commitments.style，整稿认可进入 commitments.approved。获批后上下文提供批准帧的轻量摘要，改图或需要像素细节时按需调用 `read_style_frame`（不阻塞首刀写轨，制作开始后自动隐藏 `render_style_frame`）。制作仍需展开动作与声音，另行验证成片。历史版本回查沿用原文和引用。

**给 E 的只读入口**　`await read_review_basis(db, owner_id=uid, project_id=pid, version_id=vid)`，历史复审改传 `output_id=oid`，两者互斥。返回项目、作品、版本、内容摘要、版本来源、commitments 和独立的 director_choices。commitments 内的 approved.document、style、user_history、delegation 分别保留原稿、认可帧、用户语境与委托例外。user_instructions 收集带消息 ID 的 keep 和 change 原话。user_history 含讨论与问答，须结合决定范围和后续修改使用。内联问答只取该版本保存时已提交的引用，qa.muted 为真代表跳过，默认推荐不构成用户硬要求。缺失字段不构成批准。旧版无记录返回 commitments=null。错项目、错版本或无法核对的引用拒绝读取。禁止从最新 pending_brief、施工手记、自评或废稿补齐。独立审片的判断与复验见 §8.5。

### 3.1 Scene 的职责

Scene 表达“这一幕为什么存在、覆盖什么时间、观众看到什么”，不拥有另一套局部 Timeline。

```text
Scene
├── scene_id
├── range                 全片输出时间范围
├── intent                导演目的：这一幕承担什么叙事任务
├── visual_description    LLM 撰写的用户可读“画面与动作”摘要，可空
└── speech_clip_ids[]     引用旁白；精确脚本仅保存在 SpeechObject
```

Clip 可带可空 `scene_id` 表示叙事归属：

- 网页、标题、说明文字和幕内旁白可随 Scene 整体移动；
- 跨幕音乐等全局 Clip 为 `scene_id=null`；
- `scene_id` 不改变 Clip 的全片输出时间坐标；
- Scene 与 Clip 的范围一致性由 validator 和编辑操作共同维护。

一个 Scene 可含多个镜头和多个素材切片；“一个视频 Clip 切一刀”不自动产生新 Scene。

Scene 的移动、复制、删除与时间变换都作用于显式目标集合；Scene.range 与所属 Clips 必须由同一原子操作维护，不能只改叙事标记而留下旧时间结构。`move_scene` 只表达平移，不能代替改时长。通用目标、时间变换与联动语义见 §6.6；当前已支持的操作以施工合同为准。

Scene 的移动、复制和删除以同一批原子编辑维护归属 Clips、动画、旁白引用与受影响 Transition；移动不改变源区间，复制按 §4.2 重映射 ID，删除不能留下悬空引用。跨幕/全局 Clip 不因时间上与该 Scene 相交就被连带修改；跨组关联不能可靠保留时明确冲突，不隐式 ripple 或挪动其他 Scene。首批实现实际 CRUD 所需操作，不扩展成磁吸时间线编辑器。

### 3.2 `visual_description` 是独立的导演表达字段

分镜表不能只是把内部元素枚举序列化成“webpage + text + image”。每个 Scene 都有可空 `visual_description`，由 LLM 根据实际设计用简洁自然语言描述：

- 画面里有哪些可见元素；
- 主体是什么；
- 元素以什么方式进入、运动或退出；
- 镜头如何推进或切换。

例如：“网页总览缓慢推近，左侧标题逐行升起，右下角功能标签随后淡入。”它不是冻参模板，也不是 renderer 输入。

**真实性约束：**

1. `visual_description` 只能描述当前版本真实存在的 Objects、Clips 和 Animations，不得发明元素或运动。
2. 时间、帧数、精确屏上文字、旁白和音频状态从结构化字段读取，不由该摘要代替。
3. Chat 修订改变视觉内容时，修订 agent 根据保存后的当前 Scene 重写受影响摘要。
4. 确定性组件/手势直接改变视觉内容时，旧的 `visual_description` 必须清空并回退到事实标签；不得继续展示旧描述冒充新画面，也不要求一次额外 LLM 调用才能保存。
5. 该字段 null 读容忍；进入用户散文或表格流时遵守打字机两牙。描述与结构冲突时，结构是执行真相，描述必须失效而不是反向改结构。

### 3.3 Storyboard 投影

Storyboard 由 CompositionVersion 投影，分镜表最少包含：

| 列 | 来源 |
|---|---|
| 幕号 / 时间 / 帧 | Scene.range 与统一时间量化 |
| **画面与动作** | `Scene.visual_description`；空缺时用真实元素事实标签 |
| 屏上文字 | 当前 Scene 内 TextClips 的精确内容 |
| 旁白 | 引用的 SpeechObject.text 原文；无旁白明确标记 |
| 素材与音频事实 | SourceSnapshots 与覆盖该范围的音频 Clips |

修改分镜就是修改 CompositionVersion；修改后重新投影**完整当前事实**，不是拿旧表加一段模型猜测的 diff。结构化 `storyboard_payload` 是工具、版本身份与修订的读面，不直接平铺给用户；LLM 根据保存版撰写当前创作概要，`visual_description` 已随版本保存，因此不需要让 Chat 模型再次转录内部元素或技术参数。

## 4. Timeline、Track、Clip、Object

### 4.1 Track

```text
Track
├── track_id
├── kind = visual | audio
├── role = main | title | caption | dialogue | music | effect
├── order
└── clips[]
```

- 视觉 Track 的 `order` 决定叠放，不再维护一套平行全局 `z`。
- `role` 是语义角色，不是唯一 lane；同一 role 可以有多条 Track。同一条 Track 内 Clip 时间窗不得重叠，同时堆叠的视觉对象必须分配到不同 Track 和 order；字幕不因来源不同而被强制挤进一条 caption Track。
- 音频 Track 进入混音；role 支持组织、定点修改和未来分轨导出。
- Track 横贯整片，Scene 只标记叙事范围；跨幕音乐不复制到每个 Scene。
- 首批只创建实际能力需要的 Tracks，不开放自由 NLE 轨道编辑器。
- Layer 不再作为另一套持久容器；需要此词时仅表示视觉投影或 UI 分组，不与 Track 各存一份 Clips/Objects。Track、Clip、Object、Animation 是版本内容中的结构化实体，不按元素各建数据库表。

### 4.2 Clip

```text
Clip
├── clip_id
├── range                 全片输出时间窗
├── scene_id?             叙事归属，可空
├── source?               固定 SourceSnapshot + 可选源素材时间区间
├── object
└── animations[]
```

| Clip | Object | Source |
|---|---|---|
| VideoClip | VideoObject | 视频快照 + source_range |
| AudioClip | AudioObject / SpeechObject | 音频快照；待合成 Speech 不伪造媒体 source，脚本/声音绑定归 Object |
| ImageClip | ImageObject | 图片快照 |
| TextClip | TextObject | 无源素材 |
| WebClip | WebObject | 网页快照、页面视图或录屏 |

同一 Asset 可由多个 Clips 引用不同 `source_range`；每个 Clip 有自己的 id、输出窗、对象与动画。Clip 是统一编辑项契约，不要求为表中每一行建设继承类或数据表；对象 kind 与轨道能力共同校验，不另加 `is_clip`。

源引用结构为：

```text
source?: {
  asset_id,
  snapshot_digest,
  source_range?: { start, end }   // 源时间，采用 §6 的时间表示
}
```

- 有 source 时 asset_id 与 snapshot_digest 必须解算到本版绑定的同一不可变快照，不使用含义模糊的 `clip_source_id`。
- 视频、音频、网页录屏等有时间轴的素材使用 source_range；图片和静态网页视图不伪造源时间窗，显示时长由 Clip.range 决定。Text 无需媒体 source；待合成 Speech 的原文与声音绑定归 Object，真实合成音频归执行 manifest，不能在制作后回写不可变版本来补 source。
- 例如 Clip A/B/C 分别引用 asset X 同一快照的 00:10–00:18、00:32–00:41、01:03–01:09；各自的全片输出位置独立指定。源窗不等于输出窗，移动 Clip 不重新裁源。
- Scene/Track/Clip/Object/Animation 的 ID 在版本内按各自类型唯一；同一实体跨版本保持 ID。新增或复制实体生成新 ID，并原子重映射内部动画、Scene 和 Transition 等引用；复制可继续共享同一 SourceSnapshot，不复制源媒体。移动/改属性不换 ID；TextPart 身份另按 §5.2 的文本派生规则处理。

### 4.3 Object

Object 负责内容、布局和表现，Clip 负责时间与轨道。

- VisualObject：layout、transform、opacity、style、effects。
- AudioObject：gain、pan 与音频 effects。
- WebObject：网页快照/视图引用及取景、相机所需的结构化参数。
- VideoObject：真实视频快照的画面与原声共用 Clip 源窗，携带 layout/fit/transform/opacity/gain/muted；背景等静音层不复制第二条原声 Clip。
- SpeechObject：`text` 是旁白原文唯一来源，另存声音绑定与合成 provenance；Scene 和分镜表引用该文本，制作后才解析成可渲染音频。
- GeneratorObject：专用于需要上游烘焙或模型生成固定媒体的对象，保留可审阅来源及参数，准备后解析为图片/视频参与合成；当前承载受控 `draw-2d`、隔离部署下的 `remotion-project`与 `image-generation` 单图请求。生命周期见 §4.3.2/§8.1.1。

每个 Object 有稳定 `object_id` 和类型 `kind`。视觉属性明确 layout box、transform origin、相对 position/scale/rotation、opacity、style/effects；音频使用 gain/pan/effects，不强套视觉 transform。`insert_audio` 可将有音频流和实测时长的可访问视频快照作为独立音轨来源。实拍幕按原速取段时，片尾舍入超出至多 0.05 秒可夹紧至实测末端，并同步校正输出刻度；起点到达末端或超出超过 0.05 秒时拒绝写入。素材绑定由 Clip.source 与版本 sources 共同确定；WebObject 的 view/元素/取景选择必须属于该快照，不另存会独立漂移的素材身份。

ASR words/segments、源窗与来源关系属于素材快照或带输入 provenance 的派生事实。原片 ASR 与 READY 配音对齐分别生成普通 caption Track 上的原生 TextObject；冻结配音素材由普通 AudioObject 引用，默认使用 dialogue 轨。服务端按真实词轴派生并校验初始 source_range，Composition 保存固定 layout/fit/transform。旧式二次裁短不在本批实现，旧自动跟拍、说话人切镜、crop_track、独立 Clip 工具、编辑器与 ClipSpec 不再承接或产生新写入。

Layout 与 Transform 不得形成双真相：layout 决定静态盒，transform 只表达相对盒的位移、缩放、旋转与透明度。相同位置不得同时由 `rect.x` 和 `transform.x` 两套值决定。

### 4.3.1 混合画面与生产来源

Scene 只组织叙事范围，不限定为“文字幕/网页幕/视频幕”，也不拥有独立执行引擎。视觉 Track 的 order 表达叠放，跨幕背景可与跨幕音乐一样不绑定单个 Scene。目标允许在同一场景组合以下内容：

| 内容 | 领域承载 | 生产方式与可编辑性 |
|---|---|---|
| 标题、字幕 | TextObject + Clip | 原生内容，可精确改字/样式/动画；已烧录进素材的字不是独立 TextObject |
| 实拍、已固定的生成/程序视频 | VideoObject + 源快照/源时间窗 | 作为媒体使用时共享布局、裁切、时间和外部动画；保留可再生产来源的创作对象另见 GeneratorObject，不承诺直接编辑烘焙视频内部元素 |
| 上传图片、已固定的生成图片、装饰图 | ImageObject + 源快照 | 作为媒体使用时来源不决定新 Object 类型 |
| 可编辑图形 MG | 原生图形/路径与 Animation | 按代表场景添加最小受支持图元，参数可编辑；不预建完整矢量设计系统 |
| 受控 2D/3D 程序画面、模型生产画面 | GeneratorObject → 固定媒体 | 保留程序/请求与参数，显式生产后参与合成；内部修改需改来源并重新生产。当前实际 producer 为 draw-2d 的受限 2D 绘图命令、隔离部署下的 remotion-project 多文件 TSX（macOS Seatbelt 或显式 Linux 隔离）与 image-generation 的 MiniMax image-01 单图请求 |

**当前能力边界**：原生 Object 已接 text/image/web/video/audio/shape；ShapeObject 支持 rect/ellipse/path 几何，MG Director 当前按需创作 rect/ellipse，多个同幕图元分轨。VideoObject 支持真实视频源窗、布局/fit、外部 transform/opacity、原声 gain/muted，已与原生标题/字幕、动态背景和音乐经过同一 CompositionVersion 合成及 Chat 局部修订。GeneratorObject 已接 `draw-2d`：Agent 编写 `render(ctx)`，受限运行为固定 MP4/PNG，最终按普通 video 参与合成；已接 `remotion-project`：Agent 编写受控多文件 TSX，在部署同时开启 API 与真实隔离 runner 时烘焙为固定 MP4/PNG；也已接 `image-generation`：保存 MiniMax `image-01` 的 16:9 单图请求，经原生图片工具授权后生成并按普通 image 参与合成。局部换源窗当前保持输出时长。Speech 已接首个 MG 固定切点旁白消费者；已接首个固定媒体 split/trim、全画幅不透明媒体 crossfade 和冻结音乐节拍吸附消费者；通用 target × move/trim/delete/time_map × ripple/source policy 已落码，原生/Web 输出时间映射与固定 Audio 显式 1× 裁取复用同一写口，Speech、Generator、VideoObject 的时长映射失败闭，验证状态见施工合同。其他模型、生成视频、通用媒体 rate 和自由 NLE 仍按施工合同分批实现。“自由 MG”不承诺任意 2D/3D 画面。

代表性出口分为两类，均须经过 Chat 设计、审阅、制作与局部修订：

1. **产品宣传/混合作品**：图片、原生文字、真实视频和网站在同一个 CompositionVersion 混合；网页可以提供真实状态、底板与元素层，视频保留原声关联，文字与图片独立修订。不能用四条彼此独立的单素材样片推定这条通过。
2. **知识讲解**：输入可以只是用户给出的知识，或明确标注的模拟知识文字稿；最终音频与 NarrationAlignment 驱动 Scene 和具体词锚动画，原生代表 Preset 负责高频文字/图形与可编辑字幕，Generator 负责解释知识的概念主视觉。真实图片/视频/网页不是必要输入；模拟知识稿是演示创作输入，不冒充真实采访、研究引用或事实来源。修改一个 Generator 不得重做未点名的旁白、字幕或其他对象。

既有“动态背景 + 中央实拍 + 独立标题/定时字幕 + 原声/音乐”出口继续有效。平台播放器按钮、账号与弹幕不属于作品内容；不能用静态网页或纯文字片通过替代混合合成能力。

视觉布局与时间编辑继续落到 Clip/Object；已有原声关联、字幕对齐等上游事实保留来源。原生对象可由后续 Inspector 编辑；生成或程序媒体只能编辑对外暴露的参数及布局/裁切等外部属性，不虚构内部元素可编辑性。

### 4.3.2 四层正交架构

| 层 | 职责与数据边界 |
| --- | --- |
| HTML/WebGL 渲染与动效内核 | 宿主按作品绝对帧定位。渲染器用 `@rookie/motion-math` 求几何与排印参数，同步提交 DOM/SVG 或显式绘制 WebGL 后完成 seek。对象身份与时间窗归属 `CompositionVersion`。 |
| FCP 多轨原子时间轴与 Word Ruler | 视觉、人声、字幕、音乐和音效独立落位。逐词激活读取作品时间的半开窗 `[start_s, end_s)`。 |
| Style System v2 | `StyleGuideV2` 记录调色、主题极性、字体轴、生图媒介、光影质感和运动曲线。`auto` 接受自动选风，`custom` 可通过 Add style 的 `reference_asset_ids` 引用素材。作品风格声明可用 `preset_id="custom"` 与自由画布色、强调色、明暗及底纹，Python 与 TypeScript 逐字段解析一致。 |
| 导演总账本、Skills 与视觉自检 | 导演结合剧情逐段决定构图、切点和字幕密度，编排时间轴与原语。总账本记录决策，Contact Sheet 与版本对照用于审片。 |

### 4.3.3 原语组合

一次文字接力可以用 Word Ruler 定入点、用字体轴与整数像素揭露排印、用共同原点衔接下一幕。任意图层均可组合几何或 SVG 蒙版、镜像平铺、方向或径向模糊。文字与 Logo 轮廓也可按弧长采成点云，通过解析 3D 粒子轨迹汇聚或消散。每个参数都从当前帧、固定输入和种子求值。


### 4.3.4 主时钟双管线（Beat Sheet）与视觉自检闭环（Eval Layer）

所有视频创作遵循同一条大道至简的剪辑循环（`备料 → 确立主时钟与节拍骨架 → 多层上轨与属性编排 → 真实预览自检 → 迭代`），仅按片型区分**主时钟（Master Clock）**：
- **旁白对齐轴（Narration-Led，如产品宣传片 / 知识科普 / 口播）**：先定讲稿并生成/对齐旁白 → 以实测句词时间轴与 `0.4–0.6s` 幕间气口为**节拍骨架（Beat Sheet）** → 围绕每句讲解编排标题、图形与 B-Roll 图文叠层与避让人声的多轨 BGM/音效；
- **节拍/音乐网格轴（Beat-Led，如无旁白预告 / 高燃快剪 / 动态文字短片）**：先定配乐或视觉节奏锚点（如 `0.0s / 1.75s / 2.85s / 5.5s`）形成**节拍骨架** → 所有视觉切镜、文字冲击、转场与多轨长短音效严格对齐节拍锚点。

自由代码与复杂多幕编排绝不“盲渲交卷”：
- **确定性前置校验**：编译器与渲染前拦截非法 props、越界时间、转场透明漏底、DOM `element_id` 缺失、音频削波与真峰值超限；
- **关键帧视觉回看闭环**：每完成关键编辑或自由代码渲染后，经 `preview_range` / `review_video` 抽取真实渲染帧（入场中段、幕内节拍点、定格态、转场中点）与音频窗口能量/掩蔽报告，由模型对照目标自行发现并修复黑屏、离屏 Canvas 丢帧、遮字、框选偏移或旁白撞车，验收通过后方进入正式交付。

`draw-2d` 已冻结以下最小语义；后续消费者按实际需求扩展，不预建函数注册平台：

| 语义 | 归属与边界 |
|---|---|
| 稳定身份与外部表现 | 沿用 object_id、Clip 输出时间与受支持的布局/变换；外部布局修订不等于修改内部画面 |
| 可再生产来源 | 不可变程序内容或可解析且有 digest 的程序引用，或模型生成请求；明确生产方式及版本，不保存会漂移的路径或“最新程序” |
| 参数、资源与输出约束 | 已声明的参数、固定参考/依赖资源、尺寸/时长/帧率等约束；不能接受一个绕过校验与权限的任意可执行函数对象 |
| 实际生产结果 | 在执行 manifest 记录实际文件、digest、来源与执行血缘；pending 不伪装成 SourceSnapshot，生成完成不回写不可变 CompositionVersion |
| 再编辑与复用 | 改来源/参数经唯一内容写口生成新版本；只重做受影响生产结果，其余已成功且输入匹配的结果复用。把既有结果当普通素材时，显式绑定其快照为 Image/VideoObject，与继续修改 Generator 来源区分 |

draw-2d 的来源字段为 `producer/code/parameters/output`，program_digest 覆盖四者的规范 JSON；output 固定完整 Composition 画布、30fps、duration_frames 与背景，单 Scene 最长 30 秒。Agent 程序只实现 `render(ctx)`，逐帧返回 rect/ellipse/polygon/line JSON 命令；独立 Node 权限进程不暴露业务数据库、调度、计费、DOM、网络或任意文件能力，限制初始化/逐帧/总执行时间、命令数与输出字节。stdout 在读取中累计，超限立即终止并回收子进程；超时、异常与取消共用同一清理路径。Pillow 光栅化、PyAV/libx264 生成 MP4 与代表帧，`video-generators/{program_digest}.json` 固定媒体、预览、输出约束和诊断；相同 digest 读取并校验既有媒体后才复用。迁移前持久化的 `runtime=drawing-v1/component-v1/image-v1` 只在 `editing/store.py:content_of` 的读取副本中映射为对应 producer；不回写历史版本，不重算其已存 content_digest，新保存内容只含 producer。

`remotion-project` 是当前受控 producer：Agent 根据真实讲稿、文案、素材与 Skill 方法编写完整 Remotion 工程，可自主组织多文件、多组件、共享 helper、Composition 注册与内部时间线。自由 component 设计把 1–6 个独立 Generator 顺序放进同一个普通 Composition；不同叙事阶段可分 Scene，连续变换也可保持一个长 Scene，每幕最长 30 秒、总长不超过 118 秒，不把多幕作品烘焙成一个不可定位来源的整体。CompositionVersion 保存每幕不可变文件集合及逐文件 digest、入口、Composition id、typed props/props_schema、固定图片资源、完整画布 30fps 输出与锁定依赖，digest 覆盖全部生产来源。用户显式 @ 的已处理 IMAGE Asset 先冻结为本人 SourceSnapshot，Director 只能逐字段回引服务端给出的资源身份；外部 SkillVersion 图片继续按包身份校验，URL、视频 Output、未声明媒体与网络资源不得进入。`staticFile` 的参数可以是字符串字面量、props、变量或计算表达式；bake 只改写临时执行副本，为直接调用注入运行时守卫，实际路径必须精确命中当前 Generator 的已声明资源，未声明路径、遍历、URL 与非字符串仍拒绝，CompositionVersion 中原始源码及 digest 不变。内联 SVG 可使用同文档 `url(#id)` 滤镜/遮罩引用；data-URI 与外部 URL 仍禁止，程序纹理由内联 SVG/普通元素生成。受控上游 runner 只允许审核后的声明 API、依赖和固定素材，禁止动态安装、未声明 import/eval、网络、业务文件、DB、调度与计费。本地 macOS 沿用 Seatbelt，Linux 可使用无网 Sidecar 或 bwrap。隔离检查及 FIFO 配置见 [渲染合同](RENDERING.md)。单 worker 的 CPU、墙钟、进程树 RSS、临时目录预算依次为 220 秒、240 秒、8 GiB 和 512 MiB。固定图片单资源 16 MiB、单组件合计 32 MiB，MP4 24 MiB、PNG 4 MiB、结果 40 MiB。普通 Chat 的代码画笔单幕限 0.5–15 秒，建议 2–8 秒。插入与修订在保存前校验整幕实际烘焙，匹配 digest 的固定媒体可复用。重要独立文字、字幕、旁白和音乐保留原生对象；图形关系必需的短标签可随代码画面烘焙，但不因此获得独立原生可编辑性。

每次入轨保存为不可变版本。空 props 与语义为空的 props_schema（包括仅含空 type/properties 的等价形态）规范化为封闭的零参数合同；受控 Generator 未给 output 时，服务端仅按所属 Composition 画布/fps/背景与 Clip 整数时间窗推导，不能精确整除为帧时仍拒绝。网页 Generator 图片只能复制准备结果中的 `fixed_resource` 完整身份，不能把 web Snapshot 与某个 view 的文件路径拼成资源。

旋转轨道消费者已验证 Agent 原创三轨道、几何符号及差速/反向运动；初版与 `speed_multiplier` 修订各有独立 program digest 和精确预览，固定媒体与原生 Text/Image 同版合成，重试准备复用同一固定媒体而不重新创作。该出口是 run-less 领域消费者证据，不代表正式 Chat 计费旅程已通过。

image-generation 当前只声明 `producer/prompt/provider/model/parameters/output`，首个消费者固定 provider=`minimax`、model=`image-01`、16:9 单图，不暴露种子、参考图或任意供应商参数。设计与修订只保存请求；授权图片生成缺失固定媒体时先在对应执行键持久化 `submitted` 标记，再发出一次非幂等生成 POST。MiniMax 同步 image-01 接口未文档化幂等键、客户端请求 ID 或历史结果查询；传输/响应解析失败，或恢复时只读到 submitted 而没有固定媒体，均按“结果未确认”失败闭，不自动再次提交，不把未知供应商消费记成 0 或 1 张。该标记只保证同一执行键的恢复不盲重放，不承诺供应商恰好一次执行；用户明确重新生成须绑定新的原生调用，按该请求重新取得费用授权。

图片生成成功后，Agent 从媒体回执取得所属项目、固定 SourceSnapshot、实际尺寸和 digest，再决定是否绑定到内容。供应商未知时按原记录核对。

Generator 的内部画面只在声明的参数、源程序或模型请求层面可修改，修改后须重新生产；不会自动获得文字/路径等原生对象的逐项可编辑性。最终 video-spec 把固定结果编译为普通 muted video 或静态 image 与合成属性，不含生成任务、程序、prompt 或模型调用。能保留来源不保证第三方模型再次生成完全相同的像素，固定结果本身才是可靠复用依据。

### 4.4 Transition

```text
Transition
├── transition_id
├── from_clip_id / to_clip_id
├── kind
├── duration
├── alignment
└── easing / params
```

Transition 属于同一 Track 上相邻 Clips 的编辑关系；单 Object 的 fade、slide、zoom 仍是 Animation。居中转场支持 crossfade（默认）、whip_pan、wipe_reveal、zoom_through 和 iris_focus。相邻片段须同轨、全画幅 cover 且不透明，可用固定 image/web/video 或不透明自定义视觉组件；切点、总长与外部视觉 transform/opacity 约束保持一致。编译围绕切点扩展两侧覆盖窗，视频使用真实前后 source handles，余量不足明确冲突；VideoObject 内原声同时交叉淡化，独立文字和音乐不连带。独立 AudioClip 淡化和透明层转场仍待实现。

## 5. Animation 与 TextPart

### 5.1 统一属性动画

```text
Animation
├── animation_id
├── target_object_id
├── property
└── keyframes[{ at, value, easing }]
```

Animation 存在所属 Clip 内并随 Clip 移动、复制和删除；target 必须指向该 Clip 内的 Object 或其派生 TextPart，不允许悬空引用其他 Clip。

| 用户效果 | 属性 |
|---|---|
| fade in / fade out | `opacity` |
| zoom in / zoom out / push / pull | `transform.scale` |
| rotate | `transform.rotation` |
| slide in from / slide out to | `transform.position` |
| 音量淡入淡出 | `audio.gain` |
| 路径描画 / 手绘下划线 | `path.reveal`（仅 ShapeObject.path，0→1） |
| 网页推近与取景运动 | WebObject 的结构化取景/transform 属性 |

基础是**关键帧 + 每段 easing**，不是单一贝塞尔：

- `linear`、`cubic-bezier`、`hold` 是基础枚举；easing 归前一关键帧到后一关键帧的插值段，hold 保持前值直到后一关键帧时跳变，不等于整段都瞬时完成；`text.color` / `text.stroke_color` 只支持 hold，未声明 easing 时默认 hold，显式其他插值仍拒绝；
- 多段关键帧表达“先变大、迅速回缩一点、再稳定”等 overshoot；
- 现有 spring 行为可先作为受支持 easing 或确定性烘焙输入保留，不在首批强行重写；
- AnimationPreset 只在实例化时展开为属性和关键帧，Renderer 不查 Preset 注册表。

Chat 的 set_keyframe 从所选版本按 Clip、Animation 和局部整数 tick 定位，仅写整对象已有缩放或位移点的值。服务端保留其余点、easing 与其他动画，通过 UpdateClip 和版本 CAS 提交。OxValue 验收中两次调用顺序保存为 v16、v17，实际内容差异限于同一对象的两个水平位移值，六段旁白及固定源引用逐项相同。[版本差异与来源](tasks/agent-editor-evidence/iteration-7/journeys.json)

插值求值还须冻结首关键帧之前、末关键帧之后与 Clip 边界的行为，重复时间键与非法目标/属性明确拒绝；按 §6.5 的共享 fixtures 对照 Preview/Render。首批只提供实际使用的属性与 easing，不预建通用动画编辑器。

Effect 描述模糊、颜色等处理；Animation 描述属性随时间如何变化。两者可组合，但不合并概念。

### 5.2 TextObject 与派生 TextPart

TextObject 是 VisualObject，整块文字与视频、图片共享 transform/opacity/animation。

```text
TextObject
└── TextPart[]            由当前文本与排版确定性派生
    ├── part_id
    ├── kind = line | word | grapheme | span
    ├── text_range
    └── layout_range
```

- TextPart 可被 Animation 定点或按 stagger 批量展开；逐字动画不需要逐字独立 Track。
- 完整 TextObject 一次排版，保留 grapheme、字距、换行和文本编辑语义。
- TextPart 默认不独立持久化内容，不成为独立 Clip。
- 只有用户需要独立位置、独立内容或长期单独编辑时，才通过 `detach_text_parts` 提升为独立 TextObject/TextClip。
- 文本变更后重新派生；无法可靠映射的旧动画明确报冲突，不静默套到错误字符。
- 首批实现当前 MG 所需 line/word/grapheme 与 stagger，不做每字符自由编辑器。

## 6. 时间、FPS、BPM 与音频

### 6.1 三个时间域

| 时间域 | 使用位置 |
|---|---|
| **Output time** | Scene.range、Clip.range、Transition |
| **Source time** | 视频、音频、网页动态素材的 source_range 与 BeatGrid |
| **Clip-local time** | Animation keyframes；随 Clip 移动 |

同名字段不得跨时间域换义。Clip 在输出时间移动时，源区间不变、内部动画随动；Scene 移动只带动明确归属的 Clips。

有时间轴的源素材还须明确源窗到输出窗的播放映射。默认 1×；源不足不能静默循环、冻结末帧、拉伸或截断。非 1× 仅在有显式参数且 adapter 支持时开放，不支持即冲突；本轮不要求实现通用变速引擎。旁白有界适配按 §6.4 的独立制作政策处理，不改变已审阅切点。

### 6.2 时间表示与帧

- 采用 OTIO 风格 `RationalTime` / `TimeRange` 思想；实现使用整数 ticks + rate，不以裸 float 秒作为核心真相。
- `settings.fps` 是有理数，支持 24、25、30、30000/1001、60；当前 30fps 无损映射。
- `settings.timebase` 与 fps 分家；Timecode 只是显示格式，不另存第二时间。
- 帧号、总帧数和 Renderer 所需整数帧由唯一量化座推导，Python/TS/替代 Renderer 共用 golden fixtures。
- 当前 120s 等限制先作为制作政策保留，不写成永久 schema 限制。
- `sample_rate`、声道与音频格式属于 settings/spec，不由视频 fps 代替。

### 6.3 BPM 与 BeatGrid

- `bpm` 是音乐素材的名义速度，可空；BeatGrid 是源时间节拍，可空。程序化 ScoreSpec 直接生成 `origin=authored` 的整数源 ticks/样本网格；库曲或 AI 生成曲经音频分析得到的网格标为 `origin=estimated`，二者不得混称。
- 音乐 Clip 的 source_range 决定 BeatGrid 如何映射到输出时间。
- 有真实 BeatGrid 时优先吸附真实节拍；只有 BPM 时才按均匀拍长推导。
- snap 后统一量化到输出时间/帧；不得由 API 与 Renderer 各自 round。当前 snap_cut 读取该版本音乐 SourceSnapshot.meta.beat_grid，将源时间节拍经音乐 source_range 映射到输出时间，在显式容差内吸附所选相邻切点；BPM 仅在无真实 beats 时按均匀拍长推导，无两者则明确不吸附。总长、独立文字和音乐不自动 ripple。
- 没有音乐不伪造 BPM；BPM 不代替 fps，也不自动改变所有 Object 动画。
- 库曲经权限校验和素材准备固定为音频快照。程序化配乐与旁白可由 MediaJob 生产，再经原生编辑工具落轨。配乐与音色候选支持用户试听选卡，音效库检索直接返回配方或实录参数，普通编辑轮的可见范围、轨道角色和试听证据见 [声音合同](MUSIC_ARCHITECTURE.md)。

### 6.4 旁白、字幕与固定切点

旁白有两种合法时序来源，最后都进入同一 CompositionVersion、ExportJob、video-spec 与交付链：

- **固定切点 MG**：保留当前设计先审阅 Scene/Clip 切点、制作时 TTS 在显式政策的 1.0–1.35× 有界语速内适配的方式；每条 SpeechClip 至多两次付费合成、`fit_margin=1.08`，`max_tts_characters` 按剩余需求报价并绑定本次授权。原速原件可跨 Chat 复用，加速适配只属原请求；已提交但结果未确认的供应商请求不自动重放，已固定音频的字幕下载可单独恢复。不得借用其他 Scene 帧数、移动切点、改旁白原文、静默截断或交付缺失旁白的成片。
- **源对齐知识讲解**：先确定最终讲稿与最终音频，再完成完整句/词对齐，最后生成依赖这些事实的 Scene、Clip 与 Animation。已有录音直接使用其固定 AUDIO SourceSnapshot；TTS 先经现有报价、制作意图、守卫线和 VideoNarration 未知结果保护准备原速音频，再冻结为音频快照。最终分镜保存后，produce 不重新合成、不重新对齐，也不靠限速改变已审阅的词锚。

字幕可由旁白派生，记录源 SpeechObject、文本版本与对齐 provenance；用户手改后标记独立编辑，不再被旁白重生成静默覆盖。字幕同步刷新是显式编辑。视频与其原声分离到视觉/音频 Clip 时记录关联；split/trim/move 明确同步范围，不能只移动画面留下旧音轨，也不能强制连带用户已解除关联的声音。

#### 6.4.1 NarrationAlignment：完整句/词对齐、语义与词锚

`NarrationAlignment` 是最终音频与精确讲稿的派生事实，不是作品根，也不是可独立修改的 timestamps 文件。每行属于一个 owner，引用固定 `audio_snapshot_id`，保存 `text_digest`、`audio_digest`、`algorithm`、`normalization_version`、`provider/model`、`source_timebase`、`timing_digest`、`content_digest`、lease/error 与状态。Worker 认领 PENDING 并写入 PROCESSING。全部句子对齐后直接进入 READY，含 review_required 的结果保留为 ALIGNED，失败进入 FAILED。字幕固定对齐 ID 和内容摘要。

完整 payload 至少保留以下结构；字段使用整数源时间 ticks，文本范围是对原始讲稿的半开 Unicode scalar offsets，禁止裸 float 秒成为下游真相：

```text
NarrationAlignment.payload
├── source_timebase
├── duration_ticks
└── sentences[]
    ├── sentence_id
    ├── text                       原始句子，不是 ASR 改写稿
    ├── text_start / text_end
    ├── start_tick / end_tick
    ├── match                      直接锚点覆盖率，不是置信度或实测误差
    ├── status                     aligned | review_required
    ├── words[]
    │   ├── word_id
    │   ├── text                   原始讲稿 token
    │   ├── text_start / text_end
    │   ├── start_tick / end_tick
    │   └── timing                 anchored | interpolated
    └── semantics                  可选的逐句信息
        ├── role                   definition | process | comparison | evidence | example | summary | transition
        ├── weight                 main | sub
        ├── entities[]
        ├── needs[]                native_text | diagram | real_media | data | generator
        └── emphasis_word_ids[]    必须引用本句真实 word_id
```

CJK 可以逐字成 token，连续 Latin/digit run 可以整词成 token；标点与空白仍由原始句子和 text ranges 完整保留，任何文本位置都必须能确定性映射到相邻发声 token 或明确的零时长边界。归一化只用于匹配，永不覆盖原始讲稿。插值必须显式可见；低覆盖、零全局锚点、文本/audio digest 漂移、非单调时间或越出真实音频时长必须进入 review_required 或 FAILED，不能静默折叠成零时长后继续制作。

句词时间轴可直接生成字幕。所有句子均为 aligned 才能进入 READY；讲稿、音频或算法变化需要创建新行。

`SpeechObject` 增加可空 `alignment={alignment_id, content_digest}`；源对齐 SpeechClip 同时绑定真实音频 SourceSnapshot/source_range。`Animation` 增加可空 `NarrationAnchor`，保存 alignment 引用及 sentence/word/text_range 来源。设计时由服务端把锚点解算成 Clip-local 整数 keyframes，video-spec 只携带最终帧值；renderer 不读取 NarrationAlignment。锚点解算必须支持指定 sentence、word_id 或 text_range + occurrence，缺失、歧义、跨句或超窗明确报错，禁止“找不到就返回 0”。

讲稿、音频或 source_range 改变会使旧对齐/锚点失效：编辑操作定位目标 Speech Clip；源对齐 Speech 的文本或媒体变化先准备新 NarrationAlignment，再生成新 CompositionVersion 并重解算受影响动画，未点名的对象保持 id 与内容。确定性时间平移按现有时间映射移动锚点 provenance；不支持保持语义的 Speech time_map/rate 继续失败闭。

`timestamps`、`timing`、`beats` 和语义表都可以从 READY NarrationAlignment + CompositionVersion 生成只读 DTO、调试 JSON 或交付导出，**这些内容必须完整保留，但不获得第二份独立编辑权**。唯一可编辑讲稿仍是 SpeechObject.text，唯一创作结构仍是 CompositionVersion。

### 6.5 A 阶段必须冻结的求值合同

A 的最小纵向样片开工前，给出纯函数与 golden fixtures，冻结：时间范围 `[start, end)`、各时间域单位、量化/舍入与时长换算、视觉 Track order 方向及唯一性。同轨非转场重叠首版拒绝；需要叠放时使用不同 Track。

Transition 明确输出覆盖窗、前后 source handles 与余量不足行为；首版无足够余量就拒绝，不偷改时长。当前 split_clip/trim_clip 通过唯一内容写口保留选定输出子区间：固定媒体源窗按同一帧映射同步，VideoObject 内原声一起移动；显式 linked_group_id 的固定媒体随同拆分/裁短，独立 Clip 不连带。左段保留身份，右段重映射 clip/object/animation 与内部关联；局部动画（含 TextPart stagger）按既有帧求值采样并重新定基，保持可见帧值，动画可继续修改。无 ripple；待生产 Speech 和 Generator 内部媒体切分不在该消费者范围。同一 Object/属性的重叠动画首版拒绝，TextPart 与父对象的变换按声明的层级组合。

字体文件与 digest、文本切分、grapheme/word/line 寻址及排版实现版本必须可追溯。Preview/Render 用相同资源与一致求值；不同实现通过中文、英文、换行和 Emoji fixtures 对照，不能只验证时间插值。

### 6.6 编辑目标、时间变换与联动

Composition 的持续修订使用一套与 Skill、模板和具体影片无关的时间编辑代数。自然语言中的“整片改为 30 秒”“第三章缩短后前移后续内容”“删除这一幕并收拢”都编译为目标集合上的通用操作，不新增 `retime_composition`、官网片专用分支或按目标秒数写死的操作。

**时间线总长**永远是所有 Tracks、所有 Clips 的 `max(clip.range.end)`，包括 `scene_id=null` 的跨幕音乐和其他全局 Clip；不读取 Skill 的目标时长、Scene 的最后结束时间或 Clip 数组顺序作为总长。

**编辑目标 `target`** 可解算为 Clip、Scene、Track、显式选择集或整个 Timeline。服务端把目标解析为本版稳定实体 id；“当前一幕”“后续内容”必须有结构边界，不能用时间相交猜测归属，也不能用 Chat 最新产物代替目标。整个 Timeline 只是最大目标集合，不拥有另一套编辑器。

**基础时间操作**共享同一目标与联动解析：

| 操作 | 统一语义 |
|---|---|
| `move` | 平移输出时间；源窗不变，Clip-local 动画随动 |
| `trim` | 保留输出子区间；固定媒体按显式 source policy 映射，默认不 ripple |
| `split` | 在输出切点拆分；按 §4.2 保留/重映射身份与关联 |
| `delete` | 删除目标；`lift` 留空与 `ripple` 收拢必须显式区分 |
| `time_map` | 对目标输出范围应用 `t′ = a × t + b`（`a > 0`）；Transition duration 与 TextPart stagger 按 `a` 缩放，Clip-local keyframe 在所属 Clip 的输出网格量化后重新定基，不叠加输出平移 `b` |
| `rate` | 改变动态媒体的 Source→Output 播放映射；与输出时间映射分开，仅在显式参数和 adapter 能力同时存在时开放 |

`time_map` 是通用时间变换，不等于媒体变速。静态网页、Text/Image/Shape 等原生内容保持 Object、布局、属性值和来源不变，只改时间坐标；动画 keyframe 的 `at` 先随所属 Clip 映射到输出网格，量化后减去新 Clip start，使局部 0 与末尾 keyframe 分别对齐 0 和新 Clip 时长，`b` 不成为局部延迟；TextPart stagger 只按 `a` 更新，`value` 不按属性名特判。动态媒体必须逐 Clip 明确 source policy：1× 裁取、显式 `rate`，或不支持即拒绝。Music 等跨幕 AudioClip 也在目标集合内，不能因不属于 Scene 被遗漏。Speech、待生产 Generator 和其他不能保持已审阅语义的内容失败闭，不静默截断、变速或重新创作。确定性媒体能力拒绝与可修复参数错误分型：前者零新版、零制作并结束本回合修订循环，回复真实版本与时长。

**联动策略与基础操作正交**：

- `ripple=none|forward`：是否把操作边界之后的下游内容同步平移；默认不隐式 ripple。下游范围按 Track/Clip 结构确定，遇到重叠、Transition、跨组关联或无法保持约束时整批拒绝，不建设磁吸时间线。forward 只平移下游，不拉伸保留 Scene、延长结尾或重裁全局音频来消除音乐-only 尾部；用户点名的范围已保存后即停止，额外时间或美学调整等下一条用户消息。
- 关联只来自 `scene_id`、显式 `linked_group_id` 和已登记的声画关系；时间相交本身不构成关联。
- Scene 被编辑或其成员被整体变换时，Scene.range 与成员使用同一时间映射；Scene 不拥有第二套局部时间线。
- 所有 ops 先在同一候选版本完成映射，再由唯一量化座统一取整，避免逐 Clip 累计舍入误差。

每次修订仍只经 原生编辑工具与 `apply_composition_edits` 原子产生一个 CompositionVersion；保留未改实体 id、SourceSnapshot 与 `skill_provenance`，不调用 Director redraft。任一目标或媒体不支持时零新版、零部分写入。通用操作不等于承诺所有媒体能力；操作语义共享，Object/adapter 的能力矩阵独立裁决。

## 7. Skill、VideoTemplate、Preset、PromptTemplate

### 7.1 创作包和预填内容

- **PromptTemplate**：Home/ composer 的可见预填；UI 不需要出现“配方”一词，不自动发送或执行。
- **VideoTemplate**：Scene/Track/Clip/Object/Animation 的参数化结构、内容槽位、有界 repeat 与变体。
- **Preset**：局部动画、字幕、文字样式或音频参数。
- **Skill**：版本化创作包，组合 instructions、VideoTemplate、Presets、输入要求、能力要求与示例。

VideoTemplate/Preset 实例化后展开进 CompositionVersion；之后修改 Skill 或 Template 不暗中改变旧作品，Renderer 也不依赖 Skill 仍存在。

内部视频 Skill 保存创作方法、参考资源与固定来源；`promo-video` 使用部署方选定的 Shotcraft 版本，不读取仓库自研 Promo 模板。Preset 只在原生对象不足以表达画面或用户明确选择时展开，音乐与配音以普通 AudioObject 落轨并参与时间内核。用户明确关闭声音不得被默认值重开；公开上架仍要求实际画面与声音均完成验收。


### 7.2 `promo-video` 使用部署方固定 Shotcraft

发布目录为 `<MANAGED_SKILL_ROOT>/promo-video/<version>/`，当前目录版本由 `MANAGED_SKILL_VERSIONS` 选择，已绑定作品沿用自己的版本引用。部署方内部完成安装和注册，用户不安装包，不恢复仓库自研 Promo，也不增加新的 Skill 商店或自助安装路径。

通用 PackageReader 按需读取方法、镜头卡、Gallery 变体和实际存在的预览；它们是创作证据，不是运行期镜头注册表。宿主负责采集、grounding、素材权限、估价、授权、TTS、存储、渲染与失败恢复，作品经原生时间线编辑工具调用唯一内容写口保存。固定 VideoTemplate 若被其他现役 Skill 使用，只能确定性展开到同一 CompositionVersion，不能形成第二生产链。

### 7.3 外部 Skill 持久化与加载

- 当前产品边界：内置包随应用部署，由内部注册和使用，不开放用户自助安装。外部 SkillVersion 链只用于内部登记、测试与历史 provenance，不承诺 Claude Code / Codex 插件运行时兼容，也不把用户导入列为当前验收欠账。
- 用户 Skill 按 owner 隔离，SkillVersion 不可变；保存原始 instructions、references、声明输入、能力报告、Strict/Adaptive policy 与 `source_uri/source_revision/source_hash`。原始外部包无需改名或内容改写即可导入；旧作品不随后续 SkillVersion 改变。
- **Strict** 只固定导入审阅时明确声明的必要输入、场景数、时长与 Generator producer；这些确定性字段无法满足时给出具体冲突。参考 demo 的词数、示例文案和坐标不自动成为 Strict 产品规则。**Adaptive** 只允许在声明边界内由 Agent 适配，实际故事板、程序与参数随结果呈现。这里不发明通用约束求解器、第二套模板 DSL 或通用插件平台。
- 唯一创作链为：SkillVersion → 有界选择 instructions/references 并作为不可信创作输入注入现有设计/Generator Agent → 普通原生编辑或受控 Generator 来源 → 预览与原生编辑修订 → `apply_composition_edits` → 固定生产与 Output。不得新增第二意图入口、第二作品内容写口或第二生产链。
- 外部 `scripts/` 不自动执行，`allowed-tools` 只是未授权依赖声明。外部内容不能覆盖系统、grounding、素材权限、报价和授权；Generator 仍无业务数据库、调度、计费、任意网络或任意文件能力。
- 渐进读取预算是整个 SkillPackageSession 的共享上限：24 次包读取、16 次 Director 生成（初稿、schema repair、grounding repair 合计）、240 秒 Director 创作墙钟（前置素材采集与 CapturePlan 不计入，嵌套修复不重置）、240k 文本字符、24 个 demo、4 个预览媒体与 16MiB 媒体字节；嵌套修复不刷新计数，缓存媒体不重复计费，媒体在 I/O 前做容量预检。当前绑定 SkillVersion 的 PNG/JPEG/WebP 预览可返回服务端推导的 `{path,snapshot_id,snapshot_digest,content_type}`；Director 只能逐字段回引该身份。设计写口再次读取并校验真实字节，以 owner + SkillVersion/路径/digest 锚注册 asset-less 图片 SourceSnapshot，再发出普通 `bind_source`；跨 owner、跨版本、路径/digest/MIME 替换或任意 owner 快照都不能成为组件资源。
- 首版不做市场、团队共享、多 Skill 自由叠加，也不从自己的 CompositionVersion 形成或保存 Skill。固定源码适配器只作合同测试夹具，不是产品加载实现；产品加载链不得按包名、镜头名、仓库 URL、commit 或 digest 分支。
- C 的真实外部消费者为 [video-shotcraft](https://github.com/Vincentwei1021/video-shotcraft)：固定源 commit，原始包完成通用导入与 SkillVersion 持久化，再选一个未参与固定适配的 held-out 镜头，用新产品文案经真实 Agent 创作、预览、修订与 run-less 精确版本 Output 验证。可只支持明确声明的镜头与能力范围，不声称兼容整个镜头库；正式 Chat 用户旅程归 C2/C5 验收。

### 7.4 Skill 调用与 Home 入口

- Composer 接受自然语言、附件和 @ 引用。Home 样片绑定的参考随首条消息提交，服务端核验版本与访问权限。
- **一等模板（`CompositionTemplate`）与 Composition 级脱敏**。所有者通过 `POST /api/v1/templates`（底层复用 `templatize_composition` 审计与脱敏流水线；遗留 `POST /api/v1/skills/templatize` 仍作历史 `SkillVersion` 兼容保留）提交 `composition_version_id`。默认审核全部保留资产（白名单覆盖 Wave B 公开贴纸留用、一等 `ProgramObject` 源码 SHA-256 与内联资产 UUID 重写及 `AdjustmentObject` 放行），缺权返回 422 与逐 Clip 的 `blocking_issues`。固化后存入 `composition_templates` 表，包含单源 `template_composition`、跨页关联 `source_group`、按画页分组的 `pages` 语义摘要与可选公开 `sample_text`。
- **首页模板芯片与同台展示。** 有已发布模板时，模板既汇总在 `Templates` 独立标签，也按自身 `section` 与 `featured` 正常同台出现在 `Discover` 和所属品类货架中（卡片右上角带 `Template` 徽章）。点击模板卡的 `Use template` 在 Composer 底栏上传按钮右侧挂载带缩略图的模板芯片并透传 `ChatRequest.template_id`（保留用户已上传照片，支持零正文直接发送）；Agent 通过 `ask_user(input_kind="upload")` 补齐照片后，由原生工具 `instantiate_template` 并发核验模板资产 SHA-256 并一击克隆替换成可编辑版本。普通样片卡的 `Make a similar video`（拍同款）挂载参考片芯片。两种入口共用[起手话预填规则](RECIPES.md)。
- 在 `apps/api` 下运行 `uv run python scripts/templatize_composition.py --owner-id UUID --composition-version-id UUID --out-dir DIR`，得到 `blueprint.json`、`demo_video_spec.json` 与 `assets/`。图片用编号 PNG，视频用同图的 PyAV 无声定帧 MP4 承载原源窗和变速。加 `--render` 可通过本地 Render 导出 `demo.mp4`。
- 动态文字以节拍/音乐网格作为主时钟（不强加旁白），可组合画风、排印动效与节拍音效。文字目录提供 10 套现役样式。纯观点、金句或宣发文案即可独立成片，严禁虚构引证/数据或仅为纯色抽象背景调用付费 `generate_image`。用 `insert_text.items` 给各段文字指定时间窗、字号、字重与位置，再用 `animate_object` 设置入场关键帧。每个文字片段均可单独编辑。首稿使用 Agent 选定的原生文字/图形、配色、对齐与运动；不按 Skill 身份覆盖为固定深色舞台、第二幕关键词染色、末幕打字机或固定点击音。Preset 只在用户明确选择时展开，不自动混用 word/grapheme 层级。段落数不等于固定 Scene 数；既有版本保持不可变，新设计按当前方法生成。
- 每个不可变 CompositionVersion 记录本次写入采用的 Skill。时间线工具在提交时保存当前轮的内建或外部 Skill 引用及创作状态。未加载新 Skill 的修订继承基线版本的来源。包内方法、幕纲与镜头卡只是按需读取的创作证据，不是另一套模型提交协议；Prompt 不复制包注册表。
- Home 的叠图、构图与裁剪示例只预填可编辑文字，保留卡片绑定的参考版本。Agent 依据目标和素材自主判断，可从内置及本人导入的方法目录按需加载 Skill；显式选择锁定版本。公开展示某种 Skill 的实际成片时，须能追溯素材、版本、授权与交付，并实际检验所声称的画面、音乐、音效或旁白。

- 新 opening 只消费用户提交的 request.skill，服务端核验版本和访问权。未选择时，Agent 直接使用原生工具。历史版本保留创建时的 provenance。
- Strict/Adaptive 只约束首版设计。空时间线与已有片段的版本都使用原生编辑工具。制作完成由既有 delivery 正文 + Output 卡收口，不自动打开 Workbench/Inspector 或固定追加下一步建议；后续创作与修订动作仍回到普通 Chat。

## 8. Chat、原生工具与正式导出

Agent 在普通 Chat 中读取素材、创建作品、检查时间线并执行所需编辑。每次已提交的编辑都有不可变版本。局部预览使用确切版本和时间窗；Agent 根据观察决定是否再改。旁白、配乐、图片按需通过 MediaJob 固定后，由编辑工具插入。正式导出固定已预览的版本和 video-spec，ExportJob 校验 MP4 并提交 Output。审片和交付分别使用 review_video 与 deliver_video。

### 8.1.1 生成媒体与程序化画面的生产边界（draw-2d / remotion-project / image-generation 已接）

- 内容版本用 GeneratorObject 保存可审阅的程序或模型请求，语义见 §4.3.2。draw-2d 与隔离部署下的 remotion-project 都可以保存程序来源并烘焙。§4.3.2 的局部调速样本验证了领域层的再生产，完整 Chat 参数续改仍待验。Generator 的代码与诊断只围绕目标 Clip，不与整片共享一份巨型 JSON；完成后的 Generator Clip 属于作品版本，重要原生文字、字幕和音频不随之烘焙失去身份。
- 预览与生产始终使用相同源码、完整画布、fps 与时间窗，并标明对应 program_digest；修改后不得沿用旧预览冒充新版。保存 CompositionVersion 后，可在正式导出 前准备有界的本地程序预览并读取真实代表帧；模型媒体仍按授权与费用规则执行。预览失败只诊断对应 Generator，不要求重交其他 Scene/Track/Clip。
- 预览和纠错复用现有有界 agent/harness，冻结实际尝试次数、资源与费用上限；不新建开放式自主循环或通用 look 平台。运行器缺失、容量、超时、内存/临时空间、传输与缓存完整性错误不当作源码修复，也不降级成截图、静态图或短循环。首个程序消费者须给出可播放短预览或动态序列、执行诊断及 Agent 可读取的代表画面；模型无法看图时如实声明并接受用户视觉反馈。
- 生成输入须固定用户素材/参考、请求参数、供应商及模型版本（可获得时）、程序与依赖资源身份、尺寸/时长等输出约束；相关费用与授权进入 MediaJob。image-generation 的设计/修订只保存请求，报价按本次缺失图片数计算，授权制作才真实生成。供应商私有参数留在 provider 边界，不进入通用 VideoObject。
- 本地受控的程序生产与导入外部 Skill 脚本分开：外部 scripts/ 不因引入程序画面而获得执行权限。代码画面运行须隔离可用能力、依赖、时间/资源与外部访问；只围绕实际样例建立最小执行边界，不开发通用插件平台。
- 生成成功后将实际媒体、资源 digest 与请求/执行血缘固定在执行 manifest，编译为 renderer 可消费的资源；不得回写原不可变版本。后续版本只在来源 digest 与同一 Composition/Object 的固定执行结果匹配时复用；把既有结果当独立素材时，经正常内容写口显式绑定其快照。
- 准备/渲染重试复用已成功结果，不重新随机采样或更换模型/程序。用户明确重新生成属于新的制作请求与执行身份，若改变内容要求则先形成新内容版本；失败保持已有作品与成片，不伪造可交付结果。
- 程序化生产可以输出烘焙媒体，不把 React/Three.js/回调注入 video-spec。需要精确内部编辑的内容优先采用支持的原生图元；两条路径共享最终合成与交付，但不能声称编辑粒度等价。

### 8.1.2 创作与上下文

Skill 的方法、项目来源及用户约束与当前作品共同进入普通 Chat 工具循环。官网创作可以先读取真实 PNG 和品牌依据，随后准备 Brief。当前轮只开放适用于实际作品的工具。创作参数的权限、来源、范围与费用由 handler 独立验证。预览、媒体与编辑完成后的下一轮使用确切的版本和原生回执。

### 8.2 执行身份

原生 call ID 区分工具调用。编辑请求依靠版本 CAS 和请求指纹；媒体与导出各由一条 Job 和原消息回执负责。重型工作领取、续租与提交在同一个 Job 身份下仲裁。授权、Stop、供应商结果待核对及余额结算见 [费用合同](BILLING.md)。

### 8.3 Prompt 与 validator 分座

当前 Chat 使用原生工具 schema，见 [CHAT_ARCHITECTURE](CHAT_ARCHITECTURE.md)。下列 Director 草稿协议记录此前专用生产实现的边界，不能作为新 Agent 首稿的提交格式。

- Chat prompt：对话、工具选择、呈现和授权规则。
- Skill instructions：创作方法与风格判断。
- Director schema：当前支持的创意内容/槽位、精确脚本与 `visual_description`；`video/draw_2d_director` 承载 draw-2d 的受控来源/参数，`video/remotion_project_director` 承载 1–6 幕完整作品的受控多文件 TSX、固定图片与原生旁白拆分，`video/aligned_narration_director` 在真实对齐时间窗内选择至多一个 draw-2d 或 remotion-project 主视觉，`video/generated_image_director` 承载首个 image-generation 背景请求与独立标题。模板槽位不是永久创作边界，散文字段 null 读容忍；修码反馈只携带当前源码与世界诊断，不携带 assistant 言语草稿。
- VideoTemplate：声明式结构，不携带 assistant 言语草稿。
- Project validator：身份、来源、grounding、时间、布局、容量和完整草稿闭包。
- Director 结构修正只暴露报错的顶层字段；代码保留已通过字段、组装修正结果并再次完整校验，不要求模型重写整份分镜。可选快捷文字/图层的 null 或空字符串按空数组读取，实际文字与素材身份不据此补造。原生文字层按自己的入场与阅读时间窗校验，不把所有层再合并成整幕段落重复计时；快捷文字按整幕校验。
- 只有用户明确要求逐字或精确文案时才投影 `verbatim_copy`；普通简报不由模型自造全局逐字限制。确有逐字要求时保持全文与顺序；否则允许忠实翻译或概括。改编文案以 `copy_evidence` 关联实际屏幕文字、已绑定 snapshot_id 与冻结原文 quote，引用来源随版本绑定、对应关系写入版本 provenance；代码校验来源身份、引文存在和屏幕文字对应，不用原文子串匹配判断翻译，也不宣称已完成语义忠实度自动审查。产品事实、数字、单位与交互结果仍不得编造。一次语义校验汇总时间、来源、动画、文案证据、镜头实现及显式要求的全部诊断，再进入唯一修正机会。
- `scene_count / target_seconds / aspect / background` 仅在用户明确固定时进入硬约束。首稿 wire 只开放这些已固定字段并限定为实际值；续接和保存由服务端从当前用户原话、user-stated Brief 或草稿的 `user_constraints` 恢复，绕开精简 wire 的提交仍由执行门拒绝。未指定时使用服务端默认值或正常创作自由度，助手自己的提案和默认画幅不升级为用户要求。无固定总时长、无旁白的新宣传片首稿由代码按阅读下限单调扩展原生时间边界，所有后续入场/离场同步顺延，保留原有先后和重叠关系；不改内容与固定媒体源窗，不对已保存设计自动重定时，30 秒单幕与 118 秒总容量保持校验。
- 正式导出检查当前授权、确切版本、可验证预览、来源与费用。
- video-spec schema：Renderer 输入合法性与能力边界。

一部法只在一个座位说；工具观察只返回世界事实与指回规则座位，不携带可转述的 assistant 文案。

### 8.4 代码位置

工具注册与执行在 `apps/api/app/chat/editor.py`。内容提交复用 `app/editing/store.py::apply_composition_edits`；媒体回执在 `app/chat/editor_media.py`；后台执行在 `app/pipeline/media_jobs.py` 和 `export_jobs.py`。分镜展示 ACK 记录于 `pending_brief.video_presentation`。

### 8.5 独立审片与复验

独立审片统一绑定 `low` 推理深度（退出后恢复主导演原档位）。画面证据的 `picture_source` 区分服务端同版预览与固定 Output 的实际解码。服务端比对不证明用户在网页播过，`workbench_playback_verified` 保持 false。网页另以相同版本、摘要、来源和帧号核验沙箱播放器。仅有检测值时须说明未实听。

[审片工具](../apps/api/app/tools/video/review.py)沿用同一 ToolLoop。每次只审一部作品的一个目标。用[批准稿读口](#批准稿与工程版本)校验归属与身份。仅发送当时生效的批准文档、获批视觉参考、用户历史与主动问答、改动与保留原话、委托和阶段范围。未批准保持未知。导演邀请语、未选提案、账本与制作自评不参与要求判定。当前请求单列，不能改写历史。没有承诺记录的草稿与旧 Output 可参考同会话、该版本祖先链（含该版）上最近四条实际产生编辑的用户原话，不据此补批准。素材从该版绑定或认可文档引用的快照按 ID、摘要和权限读取，有界展示来源文字和使用关系。缺失或截断须显式区分。素材绑定不证明入画。

**获批风格帧与实际镜头对照**　[视觉证据](../apps/api/app/tools/video/review_style.py)只读该版 `commitments.approved.frames`，整稿未附图时读独立认可的 `style.frames`。不搜索最新提案。复用 D 的 `presented_frame` 和 `png_bytes`，复核归属、绘制输入与来源、呈交消息、作品与提案基版、帧回执和原图摘要（不依赖前端 `/visible` 观测事件）。历史 Output 同样按原版回查，不能以当前工程头部判断旧图失效。每次审片至多取首尾两张，单张长边不超过 1280 且不超过 2 MiB 时发送原 PNG，否则缩到长边不超过 704 的 PNG。缺失、无权、摘要失配或不支持图片标 `unavailable`，超出预算标 `omitted`，不拿旧图替代。无图普通工程不附参考。报告缓存身份包含原图与实发图摘要及可用状态，复用前重核。图像字节不写入报告。

- 原有请求先送影片证据，后送 R 编号的认可参考。来源清单只提供素材与使用关系。实际 F 编号、时点、页序与视频范围不计入参考图。`evidence_scope.style_references` 给出文档帧序号、认可消息、摘要、附件位置和候选镜头。按共享快照、画面文字、图注及语音词轴查找剪后位置，预计秒数只作弱线索。补帧共享原有四点预算，局部审片不扩大时窗。不另起模型请求。
- `style_comparisons` 记录延续、偏移、未知或用户后续明确放弃。需以实际 F 帧说明同一叙事任务和可见差异，允许合理的运动、景别和节奏变化。时间或素材相同不足以确认对应，不按像素相似度判分。依据参考图的缺陷须带 `style_id` 并匹配偏移结论的实际帧。只有实质违约才能要求返工。无可靠对应、只有视频而无对应实帧、缺图或漏答均保留未知。C 已撤下的引用不再取图。若原版记录仍含图，用户随后明确放弃该方向，则由审片模型引用该版认可之后的用户消息及原话，服务端核对顺序与原文，语义仍需模型判断。

- **草稿**　按所选工程的当前版本与摘要读取。全片预览缓存限本轮同版本，含媒体、实际时间、像素诊断和四总线窗口。局部和高清点查不能写成全片缓存。草稿 `at_seconds` 只核指定的 1–4 点。全片可按[证据选择](../apps/api/app/tools/video/review_evidence.py)在同一请求补一组最多四张高清图，优先上轮问题与新位置、修改范围外变化、获批参考候选位置、关键语词前中后与转场。记录请求和实际返回的时间。视频附件的供应商取帧未知，不给计划时点虚构 F 编号。
- **历史**　仅用户选定的已完成 Output。核原执行 spec、摘要、版本与归属，解码其实际 MP4。默认各执行场景稳态抽样，按获批参考、词轴或转场可补最多四个时点，拼成 3×3 分页。指定 `at_seconds` 仅查指定位置，显式空数组保留区间逐图抽样。`motion_scene_id` 与时点互斥，按执行 spec 的一个确切场景从首帧到最后可执行帧约 2 fps、最多 16 张有序帧。报告保存在 `quality.content_review`，含实际时间、帧、页、存储摘要、节奏、耗时、限制与范围。复用匹配报告版本 6、检查器版本、Output、执行摘要、文件散列、依据与执行证据散列、采样模式及可用证据。缺失采样元数据或 `refresh=true` 重新审。失败保留前次报告。
- **可观测范围**　`evidence_scope` 记录实发附件和可听能力。F 编号来自真实采样，clip/object 仅保留活动项。VIDEO 代表视频附件中的时窗，不能证明逐帧连续。工程文字、转写、固定对齐词与插值分列，不能替代听感。草稿四总线 masking 只提示风险。历史 `output-checks-v1` 全流解码第一音轨，检查流存在、RMS、峰值、削波比例，按声音预期判断静音与低电平。重复帧、平坦画面仅为候选。历史审片发送图片和检测值，没有可听音频。听感、完整同步和未覆盖的运动仍待独立播放核验。
- **判断与收敛**　对照来源和约定，分别评正确性、批准稿兑现及观众感受。仅证据确凿的 `correctness` 硬错误进入 `hard_defects` 并阻断；普通演出手法偏差及 `<0.5s` 字幕高亮微差降为 `director_upgrades`（至多 3 条关键建议），偏好不触发返工。每轮每支作品最多两次整片独立审片：首轮可直接通过，必要时集中精修一轮并复核新版；二审硬伤清零时强制返回 `ready`。达到审片上限后，若仍有确证硬缺陷，定点修正并经最新版 `preview()` 核验后即可直接 `export_video()`，不再循环触发第三审。正式交付仍经 `render_probe` 及原有硬检查。

首批修复一个问题仅证明闭环成立。声明的内容质检出口还须覆盖实际影片的文字可读性/遮挡、内容与要求一致性、运动与镜头衔接，以及适用的声音/音画同步；可组合确定性检测、关键帧、短片与必要试听，逐项说明结果和未检查范围。重要文案的句首/句尾被画布裁掉就是可观察问题，运镜或入场动画的“电影感”不能豁免；装饰/背景裁切与应阅读文字必须分开，按钮文字与控件间距也属于画面检查。用户要求配乐时，即使执行 spec 未声明音频预期，全流静音仍是不满足要求。尚缺媒体理解或音频能力的项目继续登记，不能把未检查缩写为通过；不要求对每帧运行模型。

当前增加两类确定性复核：网页镜头必须对照 CapturePlan 的 state/element/artifact，检查真实 after/selected 状态、同布局 before/after、底板与切片套合、字体图片加载和输出锐度，不能用装饰性选框冒充真实功能状态；源对齐旁白必须抽检具体词锚动画的实际帧、镜尾保护带和最终音画偏移，SFX 另记录音源峰值、输出管线偏移、integrated LUFS/true peak 与必要的交叉相关。确定性观察与主观听感/审美建议继续分列。

## 9. 素材快照与多轮上下文

同一套取证适用于名字、链接、上传、粘贴、@ 引用和混合材料。区分主体、事实依据、允许入片的原片和仅供参考的风格。保留用户逐轮原话与素材出处，优先给出有画面依据的推荐。对象不清、重要事实冲突或缺不可替代材料时集中澄清。

**画面连续性**　`inspect_source_frames` 只传无覆盖的等比缩图，最长边 960 像素，快照与解码时点放在图片旁。联系表的时间在独立标注区。新一批图先完整进入下一请求，同轮旧抽帧按最近快照各留一张，最多四个来源，旧样本的数据 URL 合计不超过 2 MiB。历史恢复另受四份媒体、16 MiB 总预算约束，同一取帧来源最多一张。回执保留快照、摘要和实际采样秒，媒体省略仅表示当前缺少像素。相同取点可用 `recheck_reason` 说明新问题重新查证。新窗口和新版本单独读取。原始回执、样图及导演手记的证据效力不同。

**词轴与剪法**　按选定录音快照读 `material_reads(layer="words")`。新转写标注 ASR，既有来源未标时为 `unspecified`。对齐未完成不能提供落点，插值须标作推算。原速录音词首不能证明重音。恒速片段中，先与取用区间求交，成片时间为片段起点加上源时间与入点之差除以倍率。实际工程以 `project_word_timings` 为准。提案里没有选定版本、可用词轴或剪法时，写相对动作和预计时长。

当前 `page_readings` 的 consult-first 继续作为网页读取缓存；新架构不以重复缓存代替素材身份。

1. **SourceSnapshot**：以 asset_id/canonical URL、content digest、captured_at、manifest/transcript/views 与不可变存储键固定一次内容。refresh 产生新快照，旧 CompositionVersion 不变。
2. **版本绑定**：CompositionVersion.sources 记录实际使用的快照。提交版本时以显式 sources 为已绑定集合，把 Clip source 与 Generator resource 的真实引用补齐为绑定并覆盖为服务端 digest；“被引用”不等于“已绑定”。后续修订不从聊天历史猜 URL、截图、素材时长或文本版本。
3. **MaterialDigest**：Chat 上下文确定性列出已有素材、读取/采集状态、当前版本绑定和可更新事实；不全文重复注入。
4. **读取复用**：同回合、同 canonical read key、同快照复用 Observation；设计装配器直接读取已绑定 manifest，不要求模型为导演再次调用 `get_web_page`。
5. **显式刷新**：只有用户明确请求或选择新快照才更新绑定；新旧 digest 不同必须呈现，不静默替换。
6. **派生品牌理解**：`analyze_brand` 读取同一不可变 SourceSnapshot 的 citable lines 和实际 PNG media inputs，经共享 Agent harness 形成 BrandProfile，再由独立短事务写入 ProjectBrief.creative_state。原始 Snapshot 永不被 BrandProfile 覆盖；CSS 未确认的字体只能写视觉相似推断，失败不保存档案，模型不直接写数据库。

**素材证据的读取合同**　视频轮次从 `project_evidence.assets[]` 开始。每条记录以 `asset_id` 标识，带名称、类型、处理状态和项目或个人库范围，已有内容指纹时一并提供。同名、同文、同 URL 都不能证明是同一素材或同一版本。`opening_attachments` 保留当次新增附件顺序，`inherited_attachments` 表示问答续用原件，`mentioned_assets` 表示显式 @，`reference_role=showcase_reference` 标识参考片。三者可以重叠。已通过所有者校验但当前项目不可读的 @ 素材只保留 ID 和 `unavailable_in_project`。已固定的媒体通过 `fixed_media` 等记录关联 `snapshot_id`。权威来源和当前有效性默认 `unknown`，交由模型结合用户要求和各版内容判断。

- 首屏最多 24 项，溢出优先明确引用。每份文字最多 800 字符，按有文本的份数均分 6,000 字符预算。`evidence` 带 `status`、原文层 `layer`、`text`、全文 `text_sha256`、`offset`、`total_chars`、`truncated` 和可选 `next_offset`。原文取转写或提取文本，音视频缺转写时可退到该来源的词轴并标层。修订稿、派生分析各自独立。区分处理中、失败、缺文、因预算省略及转到快照读取。摘要不代表逐字稿。
- `prepare_video_materials(material_asset_ids=[…])` 固定所选媒体并返回 `resources[]`。音视频原文每份最多 1,200 字符，合计最多 12,000 字符。独立音频可含音频特征和词数，`audio_available_to_model=false`。短视频（≤60 秒）带采样联系表和至多 96 词的时间信息，长视频取代表帧，具体时点用 `inspect_source_frames`。只有实际递交连续视频、有声轨且 Provider 支持时才标记可听。图片按尺寸限制递交，网页提供可引用行与所选视图，文档走 `reference_documents`，共享 12,000 字符正文预算。
- 同一工具另有两种独立只读模式。用 `asset_offset=0` 分页列项目素材，跟随 `next_asset_offset`。用 `material_reads=[{"asset_id":"…","offset":800,"text_sha256":"…"},{"snapshot_id":"…","layer":"words"}]` 一次展开至多 4 条，每条指定一个来源。默认 `original` 取当前资产或指定快照原文，每条最多 3,000 字符。`edited` 和 `page` 只接受资产，分别读修订稿与已渲染 PDF 页图。`words` 只接受快照，每次最多 96 词，使用源秒。偏移按字符、页或词从 0 起算，用相应的 `next_offset` 继续。续读文本回传完整哈希可拒绝跨版本拼接。
- 目录只列当前项目。按 ID 读取须符合所有者和项目范围，个人库只按明确选择的 ID 读取。音视频快照固定自身的原文与词轴，旧快照缺原文时仅可从自身词轴恢复。新转写不得回填历史版本。具体实现见 [素材投影](../apps/api/app/tools/material_evidence.py) 与 [按需读取](../apps/api/app/tools/video/preparation.py)。

### 9.1 全局素材库与跨 Chat @ 引用

资产库与 `@` 菜单共用本人可复用的项目素材、永久库素材和已交付成片，默认隐藏内部抠像、抽帧、提案帧与拍同款参考片。浏览和搜索只读索引。首页把所选素材作为附件，发送时与本地暂存文件一起挂载，非模板参考片占一个附件名额。项目内从素材库选择时立即挂载。

- `POST /api/v1/projects/{project_id}/assets/from-existing` 校验目标项目及源 Asset 或 Output 的归属。同项目 Asset 直接复用。其他项目的文件、永久库文件和确切交付的 MP4 在同桶复制到目标项目目录，图片、视频和音频同步生成目标项目 SourceSnapshot。附件与正文素材引用都使用目标 Asset ID。同一来源重试沿用已有挂载。删除原项目或永久库原件不会删除目标副本。

- `@asset` 解算为用户有权使用的具体 SourceSnapshot；`@output` 钉确切 Output 与其 CompositionVersion，不能自动跳到该作品最新版。
- 在资产库选成片作为素材时固定所选 Output 的 MP4。对话内原有的 `@output` 继续钉住对应版本，续改解算到同一 Composition 的确切 base_ref。歧义通过 Chat 询问。
- 若被引用 Output 已不是 Composition 当前版本，展示差异并让用户明确采用当前版还是基于所指旧版修订；后者必须针对当前 head 做一次显式条件提交，不能静默覆盖其他 Chat 的修改。首版不建设通用分支/合并引擎。
- 素材、作品、版本与 Output 权限均由服务端校验；跨 Chat 同 owner 可引用，跨 owner 不因知道 UUID 或 URL 而获得权限。
- origin Chat 与当前执行 Chat 分开记录；Job、确认回执、费用和新 Output 属于当前执行上下文，作品内容引用保持稳定。
- 删除、归档、权限撤回与快照保留的策略必须一致；引用失效要明确失败，不偷偷换成“最新素材”。

### 9.2 网页理解与镜头素材采集（两阶段）

网页采集分为两个用途明确的阶段，均沿用 Asset → SourceSnapshot、现有网络/权限/资源约束与不可变版本绑定：

1. **初始侦察**：用户给出 URL 后，现有 `capture_page(url)` 继续生成结构化正文、2× 整页图、视口图和候选元素，用于产品理解与方向讨论。普通 `get_web_page` 仍沿用 `page_readings` / 服务器 HTML 读取及 6000 字符上限，不等同于制作采集。正文仍有界，SourceSnapshot manifest 在根级冻结 `body_truncated`；状态信息不进入可引用产品正文。
2. **通用最终采集**：`capture_web` 的唯一公开输入是 `CaptureRequest`。模型只提供源 URL/不可变快照、同 origin route、viewport、states、targets 与 outputs，不接触 shot_id、arc、内部 artifact role、required 或配对 id。output 只有 `page / elements / blank_plate`；page 不接受目标，elements 恰好一个目标，blank plate 可共同移除一个或多个目标。动作仍只有 `click/fill/hover/scroll/wait`，且只能定位单元素 target。服务端绑定侦察 selector 和 digest，机械生成相关 state/scale 的 populated baseline、几何与同状态血缘，再经既有 WEB_PAGE Asset 队列执行。CapturePlan 仅是内部 worker/provenance 格式，不是模型协议。

最终采集必须满足：

- 每个状态从 fresh credential-free context 独立 replay 并 settle，随后重新采集页面高度、目标 `css_box/full_css_box`、正文和截断事实；不得复用交互前坐标。动作完成后暂停页面 JS/canvas 时钟。禁止登录、凭证、购买、删除、表单提交、跨站导航和无界等待；所有请求继续经过 `_PolicyProxy` 与 per-hop 策略。
- target 默认必须解析到恰好一个元素；`all=true` 按稳定阅读序采集，单 target 与单请求成员总量至多 32，outputs 至多 16、实际视图至多 64，采集图片总量沿用 60MiB 有界预算。每个成员显式保存 `member_id`、member digest、文本、selector 与几何，消费者不得依赖隐含数组下标猜测身份。
- blank plate 在同一 state/scale 一次隐藏全部指定目标，以 `visibility:hidden` 保持布局，截图后统一恢复。普通 elements 输出保留目标矩形内的真实不透明像素；`transparent=true` 才隔离目标、清除背景并以 `omit_background` 取得 RGBA。透明纹理继续无缩放放入配对视口大小的全透明画布，形成固定图片资源；原始紧裁切保留血缘。
- **部分成功是一等结果**：每个 output、集合 member、state/scale 和写盘分别隔离失败。至少一个真实可用视图时 Asset 可 COMPLETED 并冻结不可变 SourceSnapshot；成功 views 与派生 image Snapshot 立即携带精确 `fixed_resource` 供 design 使用。零可用视图、浏览器不可用或入口 SSRF 仍诚实 FAILED。
- Asset meta 与 Snapshot provenance 保存全部有界 `capture_issues`，至少含 state/output 和可知的 target/member/error；返回同时带真实成功图片、`media_files/media_omitted`、精确 context keys、issue 数量与截断事实。即时投影只保留通用 output 血缘和必要目标几何，完整 manifest 继续经 context key 装配。
- 同 digest 的 PENDING/PROCESSING 或有视图的 COMPLETED 部分结果直接复用，不因缺 peer 或配对不完整自动 reset 重跑。补救必须修改 target/state/output 形成新请求；旧 Snapshot 和已保存 CompositionVersion 不变。
- Generator 同一 `RemotionProjectSource.resources` 可携带至多 64 个固定图片，以容纳页面、共同空底板与 26 卡集；单资源 16MiB、总量 32MiB、权限和 digest 校验不变，不拆 Generator 绕过预算。

既有 WebObject、Composition 校验与 `web_shots` 继续读取冻结 views；具体镜头只消费真实存在的资源，不能把其他 output 的成功说成失败 output 已补齐。功能状态必须来自真实动作结果，合成光标、选框和文字不得冒充功能响应。`page_script` 与任意 JavaScript 不属于当前协议，归后续独立批次。

网页取景的领域操作使用 `focus_web`：模型只给 Clip 与冻结元素 id，服务端经 grounding 重算相机关键帧，不转写相机数值，也不重新采集或重设计其他内容。参考 video-shotcraft 的采集模板与 PageCam 方法，但不复制其任意 `page.evaluate`、过期 post-state 坐标或合成状态冒充真实状态的实现。


## 10. Chat 组件、Canvas 与 Scrub

Chat 内完成创作、分镜、修订、授权、交付和观看。项目详情按真实素材处理状态、工具活动和消息引用呈现。

Chat 内组件通过结构化 block 引用 `composition_id + composition_version_id (+ clip/object ids)`，并记录承载组件的 Chat/project_id，组件读取服务端 DTO；不把可变 spec JSON 或模型手写 HTML 当作持久真相。

- Storyboard 呈现：Markdown 创作概要、版本引用与呈现回执；
- CompositionPreview：只承载明确范围的局部 Scrub；正式完整视频由交付后的 Output 播放器承担；
- Clip/ObjectInspector：最小文字字号 Scrub 已接；完整 Inspector 后续扩展；


[Scrub Input](https://uiarc.dev/components/scrub-input) 是 Chat 内的对象属性输入，支持位置、字号、旋转和透明度等值；它不要求时间线编辑器。完整 Scrub Inspector 后置；当前最小切片只编辑当前版本的一个 TextObject 字号。P10 形态是 **Chat 内局部编辑窗口**：默认编辑一个明确的 Clip/Object，或由 Output region 的帧时间与归一化空间事实解算当前候选；预览保持影片宽高比与准确位置，可显示场景背景或干净背景。连续调整与 `onValueCommit` 都只更新本地草稿——用户点击「应用」才提交当前目标所需的一批直接 Op，携带 base_ref 经 `apply_composition_edits` 原子产生一个新版本；取消与冲突处理保留。不为 mousemove/commit 调 LLM、建版本或触发付费渲染。region 不是万能像素编辑能力，烘焙内容仍按 Generator 边界处理。Scrub 提供局部编辑视图。Chat 的 preview_range 在时长上限内可按需播放整个短片；正式 Output 仍固定于导出时的版本。

Inspector 的内容/来源、位置/尺寸、文字样式、Clip 时间与动画分组均读同一版本 DTO。局部 Apply 提交 base_ref 与直接 Op 批；只有整体替换才提交完整所属 Clip/Track。当前切片支持 Escape/取消、键盘步进、失败回滚与 base 冲突；双击复位和更多属性归完整 Inspector。旧消息卡片钉旧版本，只读历史不追随 current；继续修改旧版须走 §9.1 的显式选择与当前 head 条件提交，不静默用旧卡覆盖新版。

SFX/Music 候选与音频 Inspector 共用真实 `WaveformPlayer` 的 play/pause、seek、进度和时长；语音消息形态由圆形播放钮、确定性 bars 与单时间显示组成，已播放部分通过 clip/mask 投影真实 `audio.currentTime`。bars 可以是不解码 PCM 的确定性视觉表达，但 seed 必须绑定稳定 candidate/audio identity，live/history/remount 同形，不得随机重生成；motion 只服务视觉过渡与真实进度投影，不创造第二套音频状态机。候选阶段只解算 candidate set/member，不写 Composition；落轨后的 Inspector 以 version + audio Clip 为目标，本地试听/调值只改草稿，应用改动时携带版本基线，经 `apply_composition_edits` 保存新版本。共享播放器与草稿交互不合并 search/import/revise 的服务端语义，也不创造第二写口。

### 10.1 Chat 创作、工具过程与交付

正文、Activity、授权问题与结果都属于原 opening。消息按 seq 回放；同组调用按原生声明顺序显示。固定素材和已审阅 Output 由对应消息引用。在旧卡片播放或下载时始终使用卡片的版本或 Output 身份。字段、Stop 请求和刷新协议见 [UI 交接](tasks/agent-editor-evidence/iteration-6/ui-handoff.md)。

### 10.4 Chat 单视频交付与查看器

新产品不再有多 Output 产品目录、产物平铺、切换画廊或文案 Output。每条交付消息只展示自己的当前视频结果；Output 表只承担内部媒体文件、渲染、恢复与血缘事实，不成为多产品概念。

- **消息自有交付**：交付消息以自己的 `output_refs` 关联本次实际视频；查看器只打开该精确 Output，不提供上一项/下一项、总数、缩略导航或版本树。普通修订没有新交付时不新增视频卡。
- **单一媒体类型准入**：新交付只准入完成且文件可用的视频结果。`article / post / quote / quotes / quote_frame / carousel` 的专用生产任务、类型、字段和展示全部取消，不改为独立文案 Output 或其他隐藏产物类型；普通 Chat 仍可应请求直接写文案并以持久化 Markdown 回复，不新增专用工具或替代旅程。
- **版本与动作**：视频 DTO 由实际 CompositionVersion 与执行 spec 提供准确血缘；播放、下载、@引用与继续修改始终针对当前精确 Output，不按卡片位置或 Output 数量编造版本号。历史卡不追随 current，查看历史不触发恢复、重新制作或付费；旧版修订继续遵守 §9.1。
- **Chat 与 Canvas 分离**：新 Composition 项目只在全页 Chat 完成创作、修订、交付与播放，不自动 reveal Canvas 或切换侧栏。Canvas 近期不开放，仅保留素材/手动节点的基础 CRUD 和交互底座，不作为本轮验收项；旧产物投影、传统任务节点与 Clip 专用节点退役。
- **历史与回放**：按持久化交付引用读取对应视频，不聚合为画廊，不仅凭活跃 outputs 列表或邻接消息猜归属。归档、失败、未完成或内部类型的行不进入新视频卡；目标失效时明确显示不可用，不替换为最新版。刷新/重连保持消息、Output 身份与去重。
- **关闭与可访问性**：关闭恢复打开前的聊天滚动位置与触发焦点；保留键盘、移动端、双主题与 reduced-motion。共享查看器的实现可以复用现有 Dialog 与媒体原语，但不再承担多产物导航职责。

## 11. video-spec 与 Renderer 替换

### 11.1 契约

`video-spec` 是 CompositionVersion 的不可变渲染编译产物：

- 只含 JSON、量化时间、Tracks/Clips/Objects、Animations/Transitions、样式、音频参数和已解析素材 URL；
- 不含 React、Remotion、DOM、任意 CSS、回调或 Renderer 私有参数；该限制针对最终合成契约，不禁止上游显式、受控的程序化画面生产。新增原生图形需同步 schema、编译、adapter 能力与预览语义；烘焙媒体则按图片/视频资源消费；
- 不含 Project/Skill 权限与数据库读取需求；provenance digest 仅作身份事实；
- Renderer 不读 DB、不知用户/Project/Skill，不决定内容；
- preview、首次渲染、重试和交付 probe 使用同一家族语义。

### 11.2 Adapter 与预览

`packages/video-spec` 及纯时间/插值求值不得 import Remotion。原生 HTML 编译器与自定义 TSX adapter 均消费同一 video-spec。

服务端以 CDP 驱动 Chromium 逐帧导出。Live Workbench 根据版本的 `supports_html_runtime` 与 `content_digest` 加载沙箱 iframe。含自定义 TSX 的版本按窗口读取分镜预览。

商业许可要求把替代实现作为真实约束；具体授权条款另按官方文本与采购判断核对。每个 adapter 必须声明能力，不支持的文字分割、网页相机、Bezier、Transition 或音频能力明确失败，不静默降级。

代表性验收至少覆盖：网页相机、整体与逐字动画、多段 scale + Bezier、Scene 边界、字幕、音乐压拍、旁白、多个时间点帧对照和真实音轨检查。架构隔离不等于替代实现零成本。

### 11.3 时间点查看与 Scrub 预览（目标，按消费者实施）

成片查看按真实文件取帧；Scrub 从对应 CompositionVersion 与固定素材加载目标对象，在指定时间点用现有时间/动画求值和同一 adapter 预览。编排真相仍在内容版本中，不从 MP4 像素重建，也不另存一套 Scene 快照。

从某份 Output 打开查看或编辑预览时，同时解算其内容版本与执行 manifest，使用该次制作固定的媒体；同一内容版本可有多次重生成结果，仅凭 version_id 不能确定实际画面。进入当前版本或另一制作结果时明确切换，不按最新复用指针悄悄替换所指 Output 的资源。尚无交付的设计预览使用该版本已解析的固定素材，并如实表示尚未生成的部分。

当前最小用例钉明确版本、content digest、目标 TextObject 与现有字号属性；本地输入更新草稿，Apply 才产生新版本。Scrub 只编译明确 Scene/Clip 时间窗或独立 Object，窗口内 Clip 的媒体源和动画按现有 `slice_clip` 保留帧语义；整片目标直接拒绝。独立 Object 不保留场景其他对象，也不声称验证了完整布局。预览保留影片画幅与对象自身准确位置，本地输入更新草稿，点击“应用”才经既有内容写口产生一个新版本；取消不写入，动画驱动属性明确编辑作用域。复用现有版本/权限/冲突处理，不为拖动添加 LLM 调用或制作请求。

按目标属性实现足够准确的预览，并与实际渲染对照。不预建全对象求值 DTO、独立帧服务、通用像素 bbox 测量或多维缓存系统；按性能证据补缓存，按第二个真实消费者提取共享代码。审片与编辑可以共用版本/时间定位，但无需在 B 阶段一次实现两者的全部接口。

## 12. 领域归属

`app/editing` 维护 Composition、版本和来源。技能包解释创作方法。`app/chat` 组装上下文、执行原生工具并持久化消息。Worker 分别处理素材、旁白对齐、MediaJob、ExportJob、Publication、付款告警及 staging 清理。Renderer 消费 video-spec。目录与入口见 [模块架构](MODULE_ARCHITECTURE.md)。

## 13. 替换与数据边界

- 不迁移旧 FilmStoryboard、film-spec、ClipSpec 或旧文案内容到新作品模型，不保留旧 Film/Clip 的兼容执行层。保留新 CompositionVersion、源素材、用户消息、Job 回执与账本与真实来源关系。
- 初始选段以真实 ASR 词轴和冻结来源确定 source_range，画面使用固定 layout/fit/transform。旧式二次裁短不在本批实现；未来的视口或视频裁剪能力须从当前对象模型独立建设，不恢复旧 operations。
- 原片 ASR 与 READY NarrationAlignment 分别提供普通 TextObject 的时间来源。冻结 TTS 音频带来源和 digest，由普通 AudioObject 使用；dialogue/music 只是轨道用途，放置、增益与混音走通用时间内核。手改 independent 字幕不被重派生覆盖。SRT、旧翻译/双语协议与旧 dub_clip 行为不属于本批必交。
- `operations`、`journeys`、`exploration_rows`、`graph_islands` 及对应外键列只经新 Alembic migration 废弃。该历史迁移为 `g7d4a1c9e2f6`，历史迁移保留。

- 对公开发布中的外部操作，保留 Publication 和关联 Output 至平台结果核清。
- ASR words、可引用原句、来源关系和仍有消费者的图片构图锚点保留。视频视觉 speaker_map 生成、自动跟拍、说话人切镜与 crop_track 退出；OpenCV/YuNet 按现役图片消费者保留。
- P8/P9 的实际旅程、UUID 验收脚本边界、恢复证据及未通过项见施工合同对应批次。它们不关闭 P6+P7 的主观视听、Remotion 许可、部署或公开发布。

## 14. Prohibited Behaviors

- 禁把 Project 与单部影片身份合并，禁用“Chat 最新产物”隐式替代 Composition/版本；禁再引入 Work / WorkDocument、Sequence 或独立 Timeline 作品根。
- 禁把 Scene/Track/Clip/TextPart 展开成执行图节点，或让 Canvas 成为版本真相。
- 禁让 `visual_description` 描述不存在的元素/动画，或在视觉修改后保留失实摘要。
- 禁把每个字符默认持久化为独立 Clip，禁文本变更后静默错配动画。
- 禁让 Skill 执行任意脚本、授予工具权限、绕过 grounding/授权/计费或拥有第二执行链。
- 禁让 Renderer 概念进入通用 Track/Clip/Object、VideoTemplate 或 video-spec；唯一例外是受控 GeneratorObject 的不可变生产来源，`remotion-project` 可保存 Agent 编写的完整工程，现役生产只经声明 runner 上游烘焙，最终 spec 仍只含普通媒体。
- 音效来源可扩展，固定音频沿用现有 Clip、video-spec 和交付链，禁用确定性模拟 bars 冒充真实音频分析或真实播放进度；共享波形播放器不携带录音器、随机重生成波形或第二内容写口。
- 禁以“未来可替换”为由把 PreviewAdapter、能力矩阵和替代实现验收省略。
- 禁建设旧 Film 数据迁移层；也不得借“不迁移数据”提前删除仍需对照的当前实现。
- 禁把 Recipe 改名后仍暗含执行；PromptTemplate 永远只是可见预填。
- 禁把一次性完整 Composition 当作所有首稿的唯一模型协议；禁用 `fresh_design`、整片重交或全量参数回放处理局部错误。完整实体写入不是恢复构造 Op 的理由。
- 禁为条件工具投影新增平行阶段状态机、AuthoringSession 作品根或第二套生产链；模型不可见不代替执行端权限与状态校验。
- 禁把完整成片动态预览当作制作前审阅能力；禁按动画/媒体特征自动附整片 spec。局部 Scrub 不能冒充正式 Output、完整场景验收或制作授权。

## 15. 新链必须承接的产品语义与验收缺口

本节是有效影片需求的当前归位，不保存旧实现方案。混合内容与生成/程序化生产的目标边界见 §4.3.1–§4.3.2、§8.1.1；当前实现与分批出口归施工合同，不因列入目标就声称可用。旧 Film 任务与专属实现测试退出不代表能力已完成；A 最小基座与部分 B 主链已有证据，剩余目标与未验证能力不能因为其余测试通过而宣称生产就绪。

- **输入与意图**：网页源、文字源、图片源与真实视频源走同一作品链；产品宣传必须在同一版本混合四类输入，知识讲解可以只输入知识文字稿并由最终旁白和词锚驱动，不能用四条单素材样片替代。模拟知识稿仅作演示创作输入，不冒充真实事实来源，也不要求补真实证据素材。用户原文、创作要求、生成稿区分来源。未决定逐字展示还是改编时问最影响方向的一题，不一次收齐参数；明确委托/明确方向直接设计。零原文但有创作要求的自由 MG 合法，不伪造来源。verbatim 模式每段恰好一次、按原文顺序、零改写增删，换行不丢字；容量不足点名段落/差额/处置，不无限缩字硬塞。
- **用户约束与技术政策**：用户要求、agent 选择和默认值分别记录来源。当前 120s/3600帧等仍运行的政策只作旧链事实；新链以设置/制作政策冻结，139s 若不支持就明确拒绝，不截断。画幅变体、字体枚举/vendor 字体、网页录屏与声音选择/试听的需求继续保留；不建设旧 set_aspect/指纹迁移兼容路径。
- **音频三态**：未指定/明确关闭/明确选定分开；优先遵从用户选择或关闭要求，其次继承既有版本的声音。历史 Persona 皮肤默认值仅属于仍消费它的入口。voice_id、实际音乐 track/resource 与参数须在版本/执行输入固定，mood 不是曲目身份。复用 hash 包含归一化文字、已解 voice、语言、合成配置/模型，保留原速原件；运行适配另算，成功准备可恢复。
- **试听后置边界**：用户要求先听时给真实可播放样例并等待，优先现有资源，否则显式短样例成本；不预生成全库或整片旁白。试听选择与成片同配置，重开已有旁白不强迫整片重设计。声音目录/试听 UI 后续排期，不伪装本批已完成。
- **安全采集与 grounding**：capture/SSRF、章节/视图/元素身份与引用校验留代码；网页屏上事实引用可解析，旁白可复述但不编造事实。element focus 由已识别元素盒推导，不盲猜坐标；最终采集只执行 CapturePlan 的有界动作，交互后重测状态与坐标，不用合成状态冒充功能事实。当前有限同 host 子页采集沿已有 policy（最多3个子页、过滤 login/blog/legal、不递归外站）。Chrome 不可用要诚实缺截图/能力，不能伪造视图；录屏不等于截图推拉，不默认支持登录、系统声音或复杂操作。
- **独立视觉与字幕**：默认字幕 ON、旁白默认 OFF，显式开关与既有版本继承必须可读、可编辑；无旁白不等于无字幕/音乐。新建字幕优先继承当前 `settings.style` 的 `caption_style`，未设风格时默认采用 `clean_broadcast`（`background: null`、700 亮白字、3px 深色护边与柔影），绝不自动叠加满宽黑底矩形；新增文字/对齐字幕轨用 `insert_text`，修订内容、位置或切换文字样式用 `edit_text`。字幕最后 cue、文字最后入场/停留必须落入实际执行窗。纯 slide 不混入 opacity/blur/rise，单文字淡出不影响背景或兄弟对象；presence 的 absent/null/0 各有含义。逐字/逐行间隔量化累计偏差须按最终落点呈现，不拿单值误差冒充整段误差。
- **局部修改**：只改末幕时前幕保持；clear grouping、切换文字组织单位时显式重算/清除旧 timing，禁止旧字符节奏静默套成行节奏。超窗明确冲突，不截短/重排素材。严格样例：30fps、开始0.3s、间隔0.5s、时长0.4s，两行分别 f9→f21、f24→f36，第二行 f24 前不可见；以真实动态帧验证，不能锁旧字段名/公式。
- **有界设计**：共享墙钟与调用硬上限贯穿初稿、局部写入、预览与多模态降级，嵌套重试不刷新；局部错误只修目标范围，无进展诚实终止、旧版保留，失败不伪装成已保存作品或假 busy。旧固定 worker fallback、30fps唯一格式与三段宏 DAG 不继承为新实现义务。
- **B 真实旅程**：网页/MG 双源；首稿完整呈现→下一轮制作；普通修订与改完直接做；auto/ask、费用/制作意图、copy drift/unmet condition；跨 Chat @ 与过期引用；声音/音乐/原声独立试听、字幕开关/极短cue、完整章节标题/reveal可读性；8幕仅改末幕严格slide；真实断网/停止/迟到/60s无回复、刷新与WorkSegment/交付卡。现有on_row_append未接线/显示与执行一致性缺口需在canonical payload新链验证，不沿旧例外继续打补丁。
- **A/B 新覆盖缺口**：Composition原子版本/请求幂等/跨Chat权限，三时间域与切分/转场，TextPart/字体排版，renderer-neutral spec、实际音轨与动态对照，导出版本和执行manifest、重试计费都必须新建合同覆盖。旧 Film-only测试退役后这些项目仍明确未验证，不要求旧接口重绿，也不以删测减少失败数报通过。
- **共享能力保留**：配音身份/有界适配、provider完成语义、通用配置/计量与授权/执行fencing守卫继续有效，按真实模块归测试。ASR 选段、原生字幕、普通 AudioObject 配音与共享素材继续使用当前 Composition；独立 Clip 编辑器、ClipSpec 与旧 operations 不再运行。


### 用户可见剪辑术语

Chat 正文、进度说明、询问与选项、界面文案采用专业剪辑常用词汇，参考 [Final Cut Pro 导入媒体](https://support.apple.com/zh-cn/guide/final-cut-pro/verd0e77425/mac)及[添加音乐和声音](https://support.apple.com/zh-cn/guide/final-cut-pro/ver549f1ed1/mac)。媒体准备称“导入素材/导入音乐”，复用称“使用已导入素材”；只有已保存的编辑实际包含该音频片段，才称“已添加到时间线”。标题、字幕、旁白、转场、关键帧、渲染、导出和保存版本各按真实行为使用，不把标题泛称为语音字幕，也不把保存草稿说成导出成片。

SourceSnapshot、snapshot_id、digest、冻结、绑定、Composition、Generator 保留内部数据及工具协议的精确语义，不直接作为用户操作名称。用户主动询问实现或诊断时可以解释。此规则在共享发言模板中维护，适用于 promo 及其他 Chat 入口；不重命名持久化字段、不修改资源身份与复用合同。
