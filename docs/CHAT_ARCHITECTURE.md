# Chat、Turn 与工具循环

## 1. 一次请求如何抵达页面

```mermaid
flowchart TD
    C[Home / Chat 共享输入] --> O[保存 user opening]
    O --> L[ToolLoop]
    L --> R[RoundSpeech 判别并脱敏]
    L --> T[工具执行与脱敏回执]
    R --> M[(Message / seq)]
    T --> M
    T --> J[ExportJob / Output]
    M --> P[turn_projection]
    J --> P
    P --> H[历史 turns]
    P --> S[SSE 增量]
    H --> D[threadReducer]
    S --> D
    D --> V[TurnView]
    V --> W[WorkFold · Steps · 工具明细]
    V --> F[交付 · 最终回复]
    D --> Q[Composer 上方的 QuestionDock]
    Q -->|收尾交权| O
    Q -->|轨内确认或付费授权| L
```

### 1.1 端到端制片与续改主流程图（现行）

```mermaid
flowchart TD
    U["一句话发起 / 附链接与素材"] --> E["主动联网检索与取证<br/>search_web · read_web_page · prepare_video_materials"]
    E --> Q{"核心切口 / 视觉世界 / 声音氛围待定？"}
    Q -->|是| A["ask_user 带着具体镜头与推荐讨论<br/>（开场宽题拆切口×视觉，定向后再定声画）"] --> P
    Q -->|否| P["并发试排 5 张风格帧（含 L1 color_telemetry 色彩审计）<br/>+ submit_proposal 编导稿（可选 arc_beats 0ms 情绪蓝图体检）<br/>左侧导演阐述 + 3D 分镜轨 · 右侧分幕稿与可收折情绪蓝图"]
    P --> R{"用户反馈"}
    R -->|改方向/改图| P
    R -->|回复「可以」等自然批准| M["同批 freeze_director_ledger（自动继承 emotion_valence）<br/>+ configure_timeline（OKLCH 色板与 tone_cool/tone_warm @theme）<br/>+ 四原语批量落轨（update_steps 同步推进）"]
    M --> V1["一次无参整片 preview()<br/>产出 L1 60 帧 OKLab + 24×24 Foote SSM + color_telemetry"]
    V1 --> RV1["独立审片 review_video<br/>（情绪/色域遥测仅归 upgrade 软建议，绝不误判 blocked）"]
    RV1 -->|硬伤清零| EX["默认自动 export_video() 交付 MP4"]
    RV1 -->|有硬伤/高收益改善| FIX["集中精修 1 轮 → preview() → 二审收敛"] --> EX
    EX --> D["统一 Markdown 内联视频播放器 + LiveBench 双平面总谱<br/>（文稿 | 情绪蓝图切换 · 2D 偏差向量 @mention 精准返修）"]
    D -->|续改如「去掉字幕底色」或点击偏差矢量| ED["status=edit 隐藏决策工具<br/>直通 set_subtitles / 局部修改 → 局部预览 → 重导出"]
    D -->|任意节点回溯| RW["回溯到此节点（Confirm Undo Dialog）<br/>软标 retracted + 可选切回时间线 + 原文回填"]
```

**视频轮次的模型输入**　`assemble_video_round` 不直接注入完整 `CURRENT PROJECT EVIDENCE`。每次请求按 [Video Project §9](VIDEO_PROJECT.md#9-素材快照与多轮上下文) 刷新用户角色的 `project_evidence`，按来源投影原文和状态。应用上下文只补充带来源的理解与提示，不再将清单首文件和独立搜出的首段文字配对。网页去重须同时核对来源与实际文本，保留不同版本和其他素材的同文证据。

`prepare_video_materials` 的当轮回执含实际媒体和文字。复用时的 `project_text` 保留来源、摘录、快照和有限网页行，去掉媒体附件及资源里的重型词轴、音频特征，标明 `media_attached=false`。快照键只能证明身份。历史受上下文预算约束，被裁掉的原文按 ID 从原素材或指定快照重读，先前视觉观察不保证跨轮仍有图像。验收检查[序列化后的 Provider 请求](../apps/api/test/chat_origin/test_material_evidence.py)，包括压缩续聊与重复取材。

## 2. TurnView 协议

每次用户发起的工作由一条 opening 标识。`opening` 持有轮级活态真理（`turn_state`、`steps`、`focus`、`resume_after_seq`），子消息行是按 `messages.seq` 追加的不可变事件与历史快照，投影层只以 `opening.intent["steps"]` 为活态主真理，子行快照永不反盖 `opening`。服务端以 `turn_id` 归组，按 `messages.seq` 顺序读取事实，将工具回执、确认、输出及反馈投影为同一份视图。已有行更新使用会话序列分配器记录修订游标。异步导出在交付回执确认后附上所属项目的 Output。

| 字段 | 含义 |
| --- | --- |
| turn_id / run_id / seq | 用户轮、执行与已投影的最大序号 |
| status | working、streaming_final、completed、stopped、awaiting_user_reply、failed |
| user | 发起时间、原文、附件、Skill 或已答问答组 |
| work | opening 的 started_at_ms、展开状态、扣除轨内等待的耗时、可选 Steps、按序排列的 note / action_run / inline_ask |
| delivery | 成片、分镜、播放选段和候选集合 |
| final_reply | final、framing、stopped 或 error 正文，带消息身份、流式状态与反馈 |
| active_dock | 待回答的问题或授权请求 |

`GET /api/v1/chat/conversations/{id}` 返回 `turns` 和上下文用量。SSE 的 `turn.started` 和 `turn.settled` 携带完整 Turn。过程事件为 `work.item.append`、`work.item.update`、`work.steps.update`、`work.collapse`、`reply.delta`、`delivery.set`、`dock.update`。每一项以稳定 ID 更新。正文增量带 Unicode 字符偏移。独立的 `conversation.context_usage` 用于输入框上下文环。

## 3. 判断正文归属

无工具且没有后置校验的回合可以从首个安全片段持续发送 `reply.delta`。工具或校验尚未确定正文归属时，先暂存正文并保持 `Thinking` / 工作手记处于 live 状态，不提前猜终答、不闪现假 `Worked`。非终结工具名首包确定过程说明；遇到 `ask_user` 时不提前吐 `partial`，等参数校验通过且问题卡落库后原子收起为 `Worked` 并展示引言与 `QuestionDock`。ID 检查扫描 24 字符尾窗，保留跨包的未完成标识符。受支持的 Markdown 工作台链接保留原目标。

过程说明由 Agent 自主决定，单行至多 50 字且禁止泄露内部参数校验/自愈或审片返工噪音。连续调用合并为末尾同一个 action_run，明细按实际派发的调用排序。批次声明只预留行号，排队或未执行的成员不进入进行态。调用结束等待模型时该行转为 thinking，下一段说明将它封口。`turn_projection` 自动静默折叠轮内已自愈的非计费内部工具失败（仅匹配同一请求的成功重试，原始明细保留在 `activity_forensics`）。失败与取消按终态展示，不能复用进行中的动词。`review_video` 仅通过工具链与状态行呈现进度，不产生独立回执卡。多阶段制作获准开工后，由导演用 `update_steps` 建立并维护用户可见计划。项目上下文末尾的 `current_roadmap` 给出步骤和进行中的序号。进入新阶段时与首个实际工具同批更新，只勾选有回执支持的已完成步骤，重试期间保持进行中。前端不根据工具名推断阶段。

源画面抽帧回执展示素材名和实际取样时点。预览生成与独立审片分别呈现，只有审片工具报告 `review` 进度后才能显示独立审片中。编导稿里确需作答的 `unresolved` 由展示投影单列，不能把短句同意当作这些问题的答案。已声明的默认选择和可选建议留在稿内。PNG 可携带签名宽高，旧签名缺省字段保持省略。

## 4. 页面与交互

**工作台首页**　无活跃 Tab 时打开右侧工作台直达 Workbench Home（不自动劫持单个素材 Tab），顶部 Tab 栏右侧提供 `+` 钮随时切回首页。Workbench Home 支持实时搜索、曲库和音色库快捷入口，按「成片与草稿 / 编导稿 / 项目素材」分组：每个 `composition_id` 只列一个作品入口（当前版本有可播 MP4 打开该文件，否则打开实时草稿），无作品归属的历史视频按文件单列，通用项目文件（音频/视频/图片/网页多图截图/PDF/Markdown/JSON 与代码文本/3D 模型）由 `FilePreviewers` 统一预览并支持引用进对话。

**作品 Tab**　`WorkbenchContext` 按 `movie:<composition_id>` 归并同一作品的链接、交付卡片与会话记录。历史版本、指定的历史导出和带时间的链接固定在目标上，其余 Tab 在工作台刷新时跟随当前版本和该版最新可播导出。从对话 Markdown 视频卡片封面或时间点链接打开时自动起播（`autoPlay` 不持久化进 `sessionStorage`）。查看旧成片时可在原 Tab 切到实时草稿，显式选择实时模式后保留该选择；实时加载失败时在原处重试。

`MovieArtifactView` 以稳定的 `artifact.key` 挂载，在 `Mp4MovieStage` 和 `LiveDraftMovieStage` 两种播放源间无缝切换（AI 改版后不卸载且保持展开态；Chat AI 施工时顶栏与总谱亮起微光扫描联动）。播放器顶栏收敛为纯净交付动作组 **`存为模板 | 下载 分享 | 发往社媒`**（桌面端显示发往社媒；存在更早版本已导出成片时不再在顶栏堆叠 `Compare` 按钮，改为静默保留键盘按住 **`B`** 键同毫秒瞬切对比上一版音画，主 `<video>` 零卸载）。默认收起态提供纯净全宽看片、悬停进度条高清帧预览、静音、可点击时间戳引用与统一「框选」入口；桌面展开态跨所有画幅（9:16 / 16:9 / 1:1）采用**双平面导演总谱（Dual-Plane Director's Score）**：上区紧贴真实画幅展示主视频 + 右侧语义栏——顶部提供极简分段切换 **`文稿 | 情绪蓝图`**（无口播纯视觉片自动切换为 **`节拍 | 情绪蓝图`**）：
- **`文稿` / `节拍` 视图**：顶部常驻与下区中脊完成信息去重的 `LiveChoreographyLens` 实时编排镜（展示去重幕名 + 真实时间窗、因果跃迁 `causal_shift`、完整无截断导演思路 `<=640` 字与 Visual Look 色板锚点），下方承接内嵌于固定留白外框（`pt-3 pb-4`、无底部遮罩裁切、当前词居于舒适区平滑居中跟随）的 Opus Clip 连续无框文稿（支持 `**关键词**` 强调、可点击 `0ms` 留白呼吸符、4px 协同锚点与单 GPU 滑动词 Tab 胶囊零闪烁；无口播片承接可收折 `VisualBeatSheetPanel` 视觉节拍表）；
- **`情绪蓝图` 视图（D3 Cinema Blueprint `#1` + `#2`）**：采用全站单源双极电影 token（`--cinema-cool: #4f8fa6` ↔ `--aui-warning: #efb44c`）呈现左右三层齐平双卡——**24×24 热力结构矩阵**（顶/左 5px 显著度加权 OKLab 主色条、Foote 转折菱形 `◆`、首尾呼应框与十字聚焦压暗）与 **情绪象限（Mood Map）**（玻璃等高线、规划虚圆 `◌` → 实测实圆 `●` 偏差矢量、右上实时主象限均分总结与悬停单幕聚焦压暗），配卡片底部外露单行图例、`ⓘ` 人话读图指南、`createPortal` 视口防裁切人话浮卡与中文化 **节奏建议**；点击任意幕点、矩阵格或建议卡直接跳播或带 2D `(Arousal, Valence)` 坐标弹出统一批注框回流 Chat；
- **下区 `CinemaMasteringDeck`（`#3` 宏观地平线）**：遵循 AffectUI 单色 Token + `--warning`（`#efb44c`），包含 `36px` 两端对齐播控中脊（左显实时情绪张力与阶段，右显 **5 维实时读数 `故事 · 动效 · 配乐 · 人声 · 呼吸`**）、**真像素 `railWidth × horizonHeight` 45° 斜纹差值情绪地平线**（Plan/Actual 严格物理隔离，悬停幕触发左右 `.wb-focus-dim-veil` 聚光压暗；0 轴落 `0ms` 真空缺口与音效瞬态针）、上沿同步星座图（`◆/○/▏`）、**单排密集横向胶片带**（`h-[48px]` `flex-nowrap`、108 帧采样池、非悬停幕同步压暗 `35%`）与右侧 **28 格母带 PPM 声场表**（居中「声场」标题、`0 / -6 / -18 / -36 dB` 刻度与像素对齐 `-6 dB` 细线、分总线多段渐变与 Broadcast Peak-Hold；全工作台清零原生灰色 `title=` 弹窗）。分镜按版本读取并由 `/storyboard` 顶层只读 `director_score` 与 `audio_mix` 提供结构化语义，词级时间优先采用校对后 `Timeline.subtitles`（含 `emphasis` 标记），缺省时回落成片词轴或口播 `meta.transcript` 词轴。画面单击定锚/拖拽拉框、文稿拖选词句（严格半开区间匹配防错位）、点击编排镜 Look 胶囊/情绪蓝图幕点/声场柱与底部地平线选段共用统一浮层批注框（回车攒单进 Composer、⌘↵ 直发，静默注入多模态与 2D 情绪上下文快照进 `mention.quote`），并与 `ThreadComposer` 双向联动渲染编号导演标记栈（`① ② ③`）。下载和公开分享绑定所选版本的成片，完整 RAM-4 与蓝图契约见 [RAM-4 情绪叙事与 D3 蓝图合同](tasks/ram4-affective-color-and-d3-blueprint.md)。

**编导稿 Tab**　各版编导稿共用一个位置，可从首页「编导稿」分组或历史消息切换。`MarkdownArtifactView` 与聊天 `AssistantText` 共用 `Streamdown` + `@streamdown/mermaid`（按需懒加载）渲染标准 GFM Markdown；当编导稿携带 `DirectorDocument.arc_beats` 时，顶部嵌入极简纯规划态横向 **`DirectorAffectiveBlueprint`** 叙事弧线导读条（严格不混入成片实测曲线或告警，并自动隐藏冗余的旧版 Mermaid 幕次流程图），点击任意幕节点平滑滚动定位至正文对应分幕段落。成片复盘的 24×24 结构矩阵、情绪象限与偏差诊断统一收口在 LiveBench 成片右侧「情绪蓝图」Tab。

左侧 Sidebar 采用 Antigravity 风格分组（`Running` / `Idle` + `Show N More` / `Show Less`，无底部「查看全部项目」），会话项右侧保持极简克制：仅在真正运行中（`working` 动效点）或卡在阻塞式问答/授权（`awaiting_input` 问号与提示点）时展示状态图标，其余静止会话统一安静显示相对时间；非激活会话后台更新时以信号蓝未读点替代相对时间（二者互斥），切走正在运行的会话时经 `handoffConversationBusy` 无缝交接给服务端状态轮询，不掉回 `Idle`。用户上传图片在消息气泡上方右对齐呈紧凑横向缩略图，点击查看原图；新建会话无骨架屏闪烁，长用户气泡首屏直出折叠态不跳动。

对话里单行状态摘要过长时以省略号收尾，时长和展开入口始终可见。步骤卡与状态行共用上下留白，移动端同步缩减。

切回会话时，首次读取的历史正文和工作手记直接完整呈现。已结束轮次不订阅事件。仍在进行的轮次从最新序号续接，仅对真流式新增量应用 Streamdown 原生词级淡入。侧栏按会话标记活动，首次请求取得正式会话 ID 后释放项目临时标记，结束时清除本轮活动。

**终答和作品入口**　裸终答不能替代本轮文档。遇到漏稿，在原 ToolLoop 给出具体修正要求。下一次纠正保留助手原文供模型重用，仍须由模型提交正文、文档、对应附件与确认范围。重复空交付受已有无进展保护。认可独立呈帧仅放行完整稿。试画失败可以交文字稿，明确无附图。无效目标不能成为可点击的批准对象。

**统一 Markdown 媒介与链接协议**　正文用 `![图注](#workbench:frame/<snapshot_id>)` 嵌入风格帧，用 `[稿名](#workbench:document/current)` 打开编导稿。成片在自然位置独立一行嵌入 `![片名](#workbench:output/<output_id>)`，点击封面即可打开作品。点评具体时刻用 `[0:14 这一拍](#workbench:output/<output_id>?t=14)`。草稿或局部续改用 `[新版预览](#workbench:version/<vid>)` 和 `[0:34 这一拍](#workbench:version/<vid>?t=34)`。两类时间链接都在同一作品 Tab 内定位。服务端校验目标归属与合法性，保留自然锚文本，漏写目标时在末尾补齐。`AssistantText` 原位渲染经核实的媒介，`TurnView` 对已内联的成片与风格帧去重，未内联时展示卡片。

**导演提案**　完整编导稿只放 `document` 供右侧 Tab 展开，聊天正文只写简短图文导读（自然落位风格帧、3–4 条要点、嵌入 `[稿名](#workbench:document/current)` 并邀拍板），绝不把完整提案全文贴进正文。

**制片音频**　制作或编辑影片时，录音与配乐作为工程素材，工具回执保留快照、词轴、费用和执行状态。独立音频委托沿用 `operation` 和可播放交付，用户选声选曲沿用 `ask_user` 的试听选项。费用确认与是否交付播放器独立。Chat 直接渲染已交付的块，SSE 与历史共用同一份消息。

播放入口来自实际保存的工程版本，已交付的文件从实物回执取 Output。默认预览跟随同作品当前版本，用户指定的历史版本或文件在刷新时保持选中。仅有旧成片时不能盖住更新的草稿。承接短答沿用项目名。终答保留导演的看片建议，注明未完成的审片、复审或文件交付。新完成的制作或文件交付在 `final_reply.playback` 携带已核实的目标，桌面工作台取得对应版本后自动打开一次。历史、手机、过稿和方向讨论不抢播放器。

**状态与证据**　审片与导出先显示校验，发起审片请求或实际建单后再显示执行。失败只允许被对应操作的成功重试折叠，其他操作成功不能抹掉失败。费用及交付回执独立保留。

**首页与对话附件**　普通消息最多附 10 份，首页随片参考视频占一位，另可 @ 10 项。选取时先合并已有芯片并按文件键去重，整批超出提前提示。上传中或有失败项时先完成、重试或移除。服务端在创建 opening 前独立限量。首页同一批次重试沿用项目，暂存键只在所属用户和同项目内幂等挂载。素材取证仍走[目录与按需展开](VIDEO_PROJECT.md#9-素材快照与多轮上下文)。

**跳过问题**　交权型问答的下一条 opening 保留原素材访问范围，`inherited_attachment_ids` 区分沿用和本次新增。历史对话和用户气泡仅在新增时展示对应附件。原地问答仍属同一 opening。组内已经选的项照实保留，未答项标作 `muted`，工作上下文的 `mode=bail` 保留可改的建议。默认值不写作用户原话，不改变导出意图，不授予制作或费用许可。费用卡按原有批准或拒绝协议处理。

**改稿交付**　待审整稿只讨论时，可直接文字回复说明意见或经 `record_creative_decision` 标明局部认可与修改项。改稿须通过非终结工具 `submit_proposal` 提交完整文档，正文中 `current` 只在同一条消息创建新块时解析。工具循环在回复与收尾路径检查交付；漏稿、伪目标或原文仅改空白时先反馈纠正，未通过的链接不进入直播或手记。独立更换附帧遵守原风格帧合同。补交仍失败要明示，旧稿保留为修订依据，不能据此确认新版。回看按文档 ID 打开，缺失时关闭侧栏并提示。

**风格帧随 Turn 交付**　`render_style_frames(width, height, style?, look_id?, subtitle_style?, frames=[1..6])` 仅在开工前试排，单次调用并发生成全片 5 个关键时刻的风格帧（局部重绘只传受影响的 1–2 帧），支持可选 `look_id` 自动贯通策展视觉参考的 L1 色板 / 调色 / 光学栈与默认字幕字体、同源 L1 字幕预览（`subtitle_lines`/`subtitle_style`）且画布四角默认保持纯净留白。`intent` 用不超过 120 字的单行短标题，回执同时返回 `markdown_embed`（`![图注](#workbench:frame/<snapshot_id>)`）。提案通过 `submit_proposal(document, frame_ids, review_scope, awaiting_approval=true)` 附本轮成功回执，style 附镜头构想，script 附完整稿，随后在正文自然位置连续内联嵌入多帧（前端自动聚合为 3D CoverFlow 导演分镜轨）并邀请拍板，未内联时 TurnView 在正文后兜底显示原比例图片。用户在原 Chat 直接提改图意见，历史 `proposal_frame` 只供参考。

原图经项目鉴权的 `GET /api/v1/chat/projects/{project_id}/style-frames/{snapshot_id}` 读出。确认时核对附图归属和文件完整性。加载失败可重试，渲染失败可以继续讨论。失效图、旧链接及局部认可都不能批准当前制作。

**共同审稿**　按[制片原则](DIRECTING.md)，写稿前值得用户定调的创意取舍和必要的事实澄清都用 `ask_user`。即使资料完备，传播对象、希望促成的行动、品牌承诺或情绪重心若会改变故事，先以真实发现、推荐理由和具体拍法邀请用户讨论。答题或跳过只确定方向，已定调不重问。完整提案通过非终结工具 `submit_proposal(awaiting_approval=true, document={title, subtitle, content})` 入库，随后在同一轮正文写出简短导读并邀请拍板。原句、括号画面与声音留在文档中。用户直接回复，无需固定口令或额外问题卡。正文为空时退回模型，服务端不拼接话术，也不拿被拒提案覆盖本次正文。独立风格认可后写稿。整稿认可后默认制作、预览、审片并自动导出成片，明确只要草稿或先别导出时停在网页草稿。扣费沿用用户全局偏好。只要文稿或仍有阻塞问题时不邀请开工。

`submit_proposal` 将 `director_script` 与正文持久化在同轮终答消息上，按 `awaiting_approval` 设置 `intent.review_pause`。Turn 可以为 `completed`，用户反馈另开一轮。只委托写脚本时传文档和 `awaiting_approval=false`。审稿改动保留认可部分，提交完整新文档再次等确认，旧消息仍指向旧稿。未被压缩的历史通过 `conversation_messages` 回灌原文。正文推断的等待标记无法代替文档。

**确认对象与恢复**　[creative_review.py](../apps/api/app/chat/creative_review.py) 将当前作品的确认依据保存在 opening 与呈稿消息的 `intent.creative_review`。正文推测出的 `review_pause`、Steps、`active_goal.wants_delivery` 和打开文档均不授予制作权限。呈稿在终答事务内保存，只有服务端登记的邀请能成为待确认稿。相同项目的多部作品按 @Output、运行时点选、唯一名称或作品 ID 定位。没有明确引用时，只承接能唯一确定的作品，旧版本只供回看。

- 短答由 `approves_review` 整句匹配，须紧邻已落定的同作品邀请，无其他问题、切换、附件、冲突或未决事项，且原文摘要和基线版本一致。只确认 style 后继续出稿。整稿与帧同呈并邀请整稿时按 script 一次批准。两个不同对象可连续回复同一句「可以」。
- 复杂回复交给本轮模型。自然语言明确批准、跳过、声画定稿、局部修改决议或单项操作用 `record_creative_decision` 引用本轮完整原话；需要解除待答问题时按需调用 `resolve_pending_question`。已有可编辑作品的续改轮（`status="edit"` 且无待审提案）直接隐藏 `record_creative_decision` 且禁止 `revise` 降级剪辑权限，避免续改自锁。整稿确认须带当前 document_id，定稿须提供用户的画面与声音依据。只认可局部不得报整稿批准。问题答案与费用授权沿用各自入口。
- `creative_review` 在模型动态输入中给出当前批准、待确认原文、用户决定、阻塞项和阶段上限。压缩摘要不参与判权。原始历史独立保存，模型侧用户原话窗口为首条与最近 11 条，另保留已摘录的逐字保留项和修改项。Stop 续做复用 opening 和已提交版本。ThreadScreen 为每次发送生成 `client_request_id`（UUID），普通消息在同会话重放同一个键时由准入锁返回原 turn_id 和冲突。首条开场仍有独立的一次性限制。无此键的不同发送无法普遍区分重试与新委托，短答只消费当前邀请。SSE 与历史仍共用 TurnView。
- 版本、附件及审片读口见[工程 §3](VIDEO_PROJECT.md#3-编导脚本时间定位与现存-scene-依赖)。

每轮按用户消息、工作手记、交付、回复顺序渲染。opening 入库即显示 Thinking 并开始计时。纯文字直答开始展示时直接移除 Thinking（不留空壳 Worked）。有工具调用的大 Turn 直播中 Steps 位于完成项下方、活跃行上方，且末尾总保留活跃状态行或 Thinking；整轮最终回复或 `ask_user` 落定时，才将整份工作手记用 460ms 网格折叠动画收进 Worked。展开后先读 Steps 摘要，再读原顺序的手记与回执。

每条工具状态行按自己的 `action_run.started_at_ms` 从零计时（`formatElapsed` 跟随界面语言输出 `1m 0s` / `1分 0秒`）。同一行更新文案、重连或刷新时沿用该行起点，结束后显示该行的 `elapsed_ms`。两行之间的临时 Thinking 只显示文字。折叠后的 Worked 显示整轮的 `work.elapsed_ms`。

直播中的 WorkFold 保留首句、问题引言和创作判断，中英文常规动作预告按措辞保守收起。TurnView 和 SSE 保留全部原文，展开 Worked 可回看。

`ask_user` 有两种交互，沿用同一 QuestionDock。只有显式 `inline=true` 的中途确认和费用确认沿原轮继续（Cloud 与 Desktop CLI `cli:agy` 均支持同源 `inline=true` 续跑）。等待时工作区只显示提问状态，题面在 QuestionDock。答完原位切换到思考，新内容到达后问答折叠为可展开的记录，不生成右侧 QA。主题 slot 不决定轮次。`inline=false` 或省略时，以 framing 收尾并显示 QuestionDock（移动端在 QuestionDock 展开期间收起底部输入框避免挤压，折叠或提交后恢复；桌面端保持 QuestionDock 与输入框上下并存）；问题项支持多态 `input_kind: "choice" | "upload" | "look" | "music" | "voice"`——视觉参考选卡隔离为独立 `look` 项（严禁与 `choice`/`music`/`voice` 混塞 `look_ref`/`audio_ref`；服务端校验 `look_ref` 并注水本地 3:2 样图与真实色板点，在 `QuestionDock` / `DecisionCard` 中以纯 AffectUI 单色网格渲染 2–3 张样卡，下方平等呈现标准「由导演为你原创全新视觉世界」动作行，选定后下轮自动注入完整 L1/L2 配方至上下文，跳过/原创不绑定 `look_id`）；选曲与选声线隔离为独立 `music` / `voice` 波形项（严禁向普通 `choice` 混塞 `audio_ref`；选曲通常由 2–3 首现成曲库试听 +「定制原创配乐（正式制作时消耗额外生成积分）」+「无配乐」组成 3–5 项；选声线将 2–3 条反差鲜明的声线示例与「无旁白」合并为 3–4 项，前端自动在末尾补上原生编号「用我自己的声音」行，点击即内联展开 `VoiceCloneRecorderCard`；服务端统一鉴权注水直连 TOS 或 `/api/v1/voices/{id}/audio` 的 `audio: {kind, id, url, start_seconds, duration_seconds, peaks}` 渲染 48 柱可拖拽波形单活试听），而 `input_kind="upload"` 在 `QuestionDock` / `DecisionCard` 中渲染 AffectUI Clean `Dropzone`（切页保活已上传文件列表），用户直接批量上传素材后随问答一并提交为项目 `Asset` 并自动注入新开场轮的 `attachments`。只有结束原轮的问答在提交后新开一轮，以 AnsweredQuestion 开始。inline=true 和付费确认的答案写入原轮 inline_ask 并继续执行。积分授权走现有报价与结算流程。完成的 final 回复和轮末 framing 消息在流式结束后渲染 MessageActionBar，轮内提问不单独显示操作栏。AssistantText 负责流式 Markdown、表格横滚与无边框强调色轻量工作台链接（历史 `#workbench:storyboard/<vid>` 链接自动归一路由到统一视频详情视图；`#workbench:document/<id>` 路由到右侧 `<MarkdownArtifactView>` 审阅编导脚本与分镜方案）。当 `answer` 携带 `document` 时，服务端将其持久化为 `Message.blocks` 内的 `director_script` 块并将正文里的 `#workbench:document/current` 重写为确切 `doc_id`（缺链接时自动补全），同时在多轮历史回灌给模型；前端无额外卡片或多余按钮，仅由无 UI 同步组件注册文档并在桌面端新回合自动于右侧滑开 `<MarkdownArtifactView>` 审阅栏，用户通过正文行内蓝字文档链接随时重开并在对话中自然回复拍板或提修改意见。

ThreadScreen 使用 MessageScroller、TurnMinimap 和 Workbench，输入框沿用 MentionEditor 与 Home 共享的 Composer 原语。每条会话独立持久化各自的 `chat_model` 与 `reasoning_effort`（后端随会话历史返回最近一次用户轮次模型偏好，切换会话时精准还原，避免多会话并发测试时被最后一次全局模型选择覆盖）。`/home` 叠扇与 `/discover` 画廊在 Composer 顶部附件区挂载带封面缩略图的参考片或模板卡片（与上传素材同带，底栏保持纯控制区），按[样片预填规则](RECIPES.md)填入可编辑的起手话。「拍同款」随首条消息附上可供 `probe_reference_video` 读取的视频，「套用模板」保留已上传素材并传递模板标识。模型选择器底部通过 `/api/v1/catalog/composer-models` 返回的 `output_credits_per_million`（经 `credits_for_usd` 与单一环境变量 `CREDITS_COST_MULTIPLIER` 统一换算）展示每百万输出 token 的积分成本。

流式正文直接交给 `AssistantText` 的 `Streamdown` 原生词/字级 `blurIn`（150ms `ease-out`，零额外前端打字机定时器），未写完的 Markdown 链接目标在流式期间静默隐藏；整块到达的手记与结轮回复以同款纯 GPU `blurIn` 级联入场直出，不阻塞 `StepsPlanCard`、`QuestionDock` 或操作栏。长用户消息气泡超过 152px 时自动折叠并经 `mask-image` 渐隐配下方独立 `More` 行，点击在 `max-height` 与完整高度间切换。协议使用 Unicode 码点，`data-visible-chars` 如实上报当前可见字符数以支撑 Stop 截断，历史和减少动态效果模式不重播入场动效。

滚动跟随为读者保留插图前的正文位置。滚轮上翻、选择文字等阅读操作可以暂停跟随。只有主动跳到末尾或开始新一轮时才释放会话内旧选区，短正文加载过程触底不会吞掉插图前的阅读位置。

## 5. Stop、继续与断线

Stop 在客户端立即冻结活跃行、Steps 和已绘出的正文。POST /api/v1/chat/turns/{id}/stop 在 opening 行锁内截取服务端正文、冻结工作、关闭待决确认并取消关联作业。用户点 Stop 后立即将工作记录和步骤卡折入 Worked（含尚无工具调用的纯思考阶段也统一显示 `Worked for Xs`，不再显示 `Elapsed`），回执和刷新沿用折叠状态。`ThreadScreen.execute` 在主动中止（`controller.signal.aborted`）或服务端已确认接收（`acknowledged`）时返回 `true`，绝不把已发送的文字与附件退回输入框（仅发前真失败如额度不足或断网未送达时保留草稿）。保留已显示的回复，并以正文告知用户已停止本轮对话。收到 turn_stopped 消息后，常规操作栏使用该消息的身份、反馈与时间。主动停止保留已保存的草稿，不追加观看链接或重试按钮。失败后的重试先锁定中断的 opening，再从已有事实恢复。

**熔断与收口**　`intent_router` 开启 `per_tool_breaker`。单个工具重复失败时仅暂停该工具，多工具熔断或预算接近用尽时进入收口轮。已有时间线写入时，只保留可用的 `export_video` 和 `ask_user`，也可直接用正文说明进展，不能拿脚本代替视频。已有成片回执优先，超时文案不覆盖交付。

上游内容安全拦截以普通本地化助手正文收尾。opening 在行锁内转为 `refused`，投影为 completed，工具帧正常收口。该轮没有错误卡或重试入口，整轮从后续模型对话、工具上下文与压缩摘要中排除。

重连到 GET /api/v1/chat/conversations/{id}/events?after_seq=N。订阅与数据库快照配合补齐掉线期间的变化，reducer 依稳定 ID、修订序号及字符偏移应用更新。已收到确认且仍在进行的轮次，订阅正常 EOF 和网络异常都要从最新游标重新订阅。没有新进展时退避至最多 8 秒，终态或卸载清理计时器。恢复只读事件流，不重送创作 POST。

重试沿用原 opening。外层执行事务先取得该轮的恢复锁，再由短事务发布 `in_flight` 和修订号。旧的已编辑记录或工具批次不能让另一设备读历史时把本次重试判成孤儿。等待用户重试的空档记在 `retry_wait_ms`，与已回答的行内提问等待时间一起从实时计时和结束用时中扣除。失败后再次中断也要有可读的状态，执行中不提供第二个重试按钮。同一执行流只在关闭回调后发本轮的最终快照，旁观设备收到后同步工作台与余额。

交付分镜和草稿入口可以同时存在。带批准邀请的文档仍只呈稿。补读旧交付需要本轮终答、文档基版、审片版本和保存版本指向同一真实、有内容的工程版本，且本轮确有预览回执。读取时按项目和所有者核验，不能用最新版本代填历史。

**回溯到此节点**　用户选定一条 opening，`GET .../turns/{turn_id}/rewind-preview` 预览从该条起的对话、编导稿、时间线与已扣费产物。`POST .../turns/{turn_id}/rewind` 在锁内复核执行状态与作业。仍在制作时返回 409。确认后整段消息标记为 `retracted`，移除对应工具上下文和覆盖该段的摘要。聊天、创意审核、侧栏和工作台稿件只读未撤回消息。默认沿本次编辑记录恢复作品指针，取消勾选时保留当前时间线。版本、素材、成片和扣费记录保留。下次编辑从当前指针续写，版本号从该作品历史最大值递增。原文回填并聚焦输入框，等待用户发送。

## 6. 验证入口

make test-fast 检查投影与工具合同，make test-web 检查渲染和语言键，make test-chat 经 ASGI 和一次性 PostgreSQL 覆盖对话、授权和异步交付。浏览器场景见 test_turn_blocks.py。

## 7. 代码地图

| 文件（仓库根目录起） | 职责 |
| --- | --- |
| apps/api/app/agents/tool_loop.py | 轮内分流与跨包字符保护 |
| apps/api/app/chat/turn_projection.py | 领域事实、TurnView 与增量 |
| apps/api/app/chat/service.py | 消息修订、问答归属、Stop 和事务 |
| apps/api/app/chat/routes.py | 执行、订阅、历史和 HTTP 权限 |
| apps/web/src/components/chat/store/threadReducer.ts | 历史、增量、Stop |
| apps/web/src/components/chat/ThreadScreen.tsx | 请求、滚动、Dock 与 Workbench |
| apps/web/src/components/chat/TurnView.tsx | 业务叶组件与最终正文 |
| apps/web/src/components/chat/WorkFold.tsx | 展开、折叠、Steps 与工作手记 |
