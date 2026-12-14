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

无工具且没有后置校验的回合可以从首个安全片段持续发送 `reply.delta`。工具或校验尚未确定正文归属时，先暂存正文并保持 `Thinking` / 工作手记处于 live 状态，不提前猜终答、不闪现假 `Worked`。非终结工具名首包确定过程说明；遇到 `ask_user` 时不提前吐 `partial`，等参数校验通过且问题卡落库后原子收起为 `Worked` 并按顺序打字机播完引言后弹出 `QuestionDock`。ID 检查扫描 24 字符尾窗，保留跨包的未完成标识符。受支持的 Markdown 工作台链接保留原目标。

过程说明由 Agent 自主决定，单行至多 50 字且禁止泄露内部参数校验/自愈或审片返工噪音。连续调用合并为末尾同一个 action_run，明细按实际派发的调用排序。批次声明只预留行号，排队或未执行的成员不进入进行态。调用结束等待模型时该行转为 thinking，下一段说明将它封口。`turn_projection` 自动静默折叠轮内已自愈的非计费内部工具失败（仅匹配同一请求的成功重试，原始明细保留在 `activity_forensics`）。失败与取消按终态展示，不能复用进行中的动词。`review_video` 仅通过工具链与状态行呈现进度，不产生独立回执卡。多阶段制作获准开工后，由导演用 `update_steps` 建立并维护用户可见计划。项目上下文末尾的 `current_roadmap` 给出步骤和进行中的序号。进入新阶段时与首个实际工具同批更新，只勾选有回执支持的已完成步骤，重试期间保持进行中。前端不根据工具名推断阶段。

源画面抽帧回执展示素材名和实际取样时点。预览生成与独立审片分别呈现，只有审片工具报告 `review` 进度后才能显示独立审片中。编导稿里确需作答的 `unresolved` 由展示投影单列，不能把短句同意当作这些问题的答案。已声明的默认选择和可选建议留在稿内。PNG 可携带签名宽高，旧签名缺省字段保持省略。

## 4. 页面与交互

工作台总览优先提供可播放的当前视频。同版有正式文件时可直接播放，否则使用当前草稿播放器。片长与画幅来自该版工程，旁白和字幕语言说明只取对应编导稿。零秒空工程不进入目录。项目文件从当前项目可见消息的 `director_script` 读取，保留各次呈稿和原图，按文档 ID 与当前对话合并。仅浏览目录封面不会登记风格帧已阅。

「旁白与画面」按实际剪辑时间跳转。旁白取该段录音原文或已有分段文字，画面优先使用工程描述，缺失时可展示该版所用编导稿的画面构思。无法确定来源时省略相应内容。这里只帮助用户读片，不产生审片结论、审批动作或额外模型调用。

对话里单行状态摘要过长时以省略号收尾，时长和展开入口始终可见。步骤卡与状态行共用上下留白，移动端同步缩减。

切回会话时，首次读取的历史正文和工作手记直接完整呈现。已结束轮次不订阅事件。仍在进行的轮次从最新序号续接，只对新内容使用打字机。侧栏按会话标记活动，首次请求取得正式会话 ID 后释放项目临时标记，结束时清除本轮活动。

**终答和作品入口**　裸终答不能替代本轮文档。遇到漏稿，在原 ToolLoop 给出具体修正要求。下一次纠正保留助手原文供模型重用，仍须由模型提交正文、文档、对应附件与确认范围。重复空交付受已有无进展保护。认可独立呈帧仅放行完整稿。试画失败可以交文字稿，明确无附图。无效目标不能成为可点击的批准对象。

**提案与镜头引用**　导演正文、编导稿和风格帧是同一次呈交。把完整稿链接写进讲述镜头的句子，引导用户先看一处值得讨论的设计。若唯一需要修正的是帧对应的镜头引文，当前 PlanTurn 暂存尚未交付的正文。下一次 `answer` 除 `frame_quotes` 外全部参数相同时沿用这份正文，复核通过后再生成文档链接、写入消息和签署确认对象。换稿、换图、修改确认范围或未决问题时，必须使用新提案的正文。失败的尝试不进入用户历史。

**制片音频**　制作或编辑影片时，录音与配乐作为工程素材，工具回执保留快照、词轴、费用和执行状态。独立音频委托沿用 `operation` 和可播放交付，用户选声选曲沿用 `ask_user` 的试听选项。费用确认与是否交付播放器独立。Chat 直接渲染已交付的块，SSE 与历史共用同一份消息。

播放入口来自实际保存的工程版本，已交付的文件从实物回执取 Output。默认预览跟随同作品当前版本，用户指定的历史版本或文件在刷新时保持选中。仅有旧成片时不能盖住更新的草稿。承接短答沿用项目名。终答保留导演的看片建议，注明未完成的审片、复审或文件交付。新完成的制作或文件交付在 `final_reply.playback` 携带已核实的目标，桌面工作台取得对应版本后自动打开一次。历史、手机、过稿和方向讨论不抢播放器。

**状态与证据**　审片与导出先显示校验，发起审片请求或实际建单后再显示执行。失败只允许被对应操作的成功重试折叠，其他操作成功不能抹掉失败。费用及交付回执独立保留。

**首页与对话附件**　普通消息最多附 10 份，首页随片参考视频占一位，另可 @ 10 项。选取时先合并已有芯片并按文件键去重，整批超出提前提示。上传中或有失败项时先完成、重试或移除。服务端在创建 opening 前独立限量。首页同一批次重试沿用项目，暂存键只在所属用户和同项目内幂等挂载。素材取证仍走[目录与按需展开](VIDEO_PROJECT.md#9-素材快照与多轮上下文)。

**跳过问题**　交权型问答的下一条 opening 保留原素材访问范围，`inherited_attachment_ids` 区分沿用和本次新增。历史对话和用户气泡仅在新增时展示对应附件。原地问答仍属同一 opening。组内已经选的项照实保留，未答项标作 `muted`，工作上下文的 `mode=bail` 保留可改的建议。默认值不写作用户原话，不改变导出意图，不授予制作或费用许可。费用卡按原有批准或拒绝协议处理。

**改稿交付**　待审整稿只讨论时，用 `answer.feedback` 标明局部意见或澄清并引用原话。普通咨询仍可直接回答。改稿须提交完整文档，正文中 `current` 只在同一条消息创建新块时解析。工具循环在裸回复、收尾与 `answer` 路径检查交付。漏稿、伪目标或原文仅改空白时先反馈纠正，未通过的链接不进入直播或手记。独立更换附帧遵守原风格帧合同。补交仍失败要明示，旧稿保留为修订依据，不能据此确认新版。回看按文档 ID 打开，缺失时关闭侧栏并提示。

**风格帧随 Turn 交付**　`render_style_frame` 返回本轮候选。同一次模型循环累计三张不同的成功候选后，后续请求不再提供试排工具。默认只展示最有价值的一张，用户反馈另开一轮。试排成功后只写正文无法交图，ToolLoop 提醒用 `answer(document, frame_ids, review_scope, awaiting_approval=true)` 一并呈交。style 文档只需写镜头构想，script 附完整稿。可按序传 `frame_quotes`，服务端逐条核对文档原句。TurnView 等同一条终答正文显示完再展示图片。用户在原 Chat 直接说改图意见，下一轮从当前提案定位。历史 `proposal_frame` mention 仍可读，历史附件只供参考。

原图经项目鉴权的 `GET /api/v1/chat/projects/{project_id}/style-frames/{snapshot_id}` 读出。浏览器解码且页面及图片进入可见区后向同路径 `POST /visible`，首次时间按 opening 和图片幂等记录。该观测不代表用户看懂或批准。自动与显式批准都要求全部附图有可见记录并重新校验原图。加载失败可重试，渲染失败可以继续讨论。失效图、旧链接及局部认可都不能批准当前制作。

**共同审稿**　按[制片原则](DIRECTING.md)，写稿前值得用户定调的创意取舍和必要的事实澄清都用 `ask_user`。即使资料完备，传播对象、希望促成的行动、品牌承诺或情绪重心若会改变故事，先以真实发现、推荐理由和具体拍法邀请用户讨论。答题或跳过只确定方向，已定调不重问。完整提案用同一次 `answer(awaiting_approval=true, document={title, subtitle, content})` 收尾。正文从材料发现讲到推荐和具体取舍，自然内联 `[稿名](#workbench:document/current)`，讲清已完成内容、待确认范围、确认后的下一步。原句、括号画面与声音留在文档中。用户直接回复，无需固定口令或额外问题卡。提案和邀请由模型在同一次有效的 answer 中写出，包括重交。正文为空时退回模型，服务端不拼接话术，也不拿被拒提案覆盖本次正文。整稿认可后做预览，独立风格认可后写稿。只要文稿或仍有阻塞问题时不邀请开工。

`PlanTurn._answer` 把正文与 `director_script` 存在同一条消息，按 `awaiting_approval` 设置 `intent.review_pause`。Turn 可以为 `completed`，用户反馈另开一轮。只委托写脚本时传文档和 `awaiting_approval=false`。审稿改动保留认可部分，提交完整新文档再次等确认，旧消息仍指向旧稿。未被压缩的历史通过 `conversation_messages` 回灌原文。正文推断的等待标记无法代替文档。

**确认对象与恢复**　[creative_review.py](../apps/api/app/chat/creative_review.py) 将当前作品的确认依据保存在 opening 与呈稿消息的 `intent.creative_review`。正文推测出的 `review_pause`、Steps、`active_goal.wants_delivery` 和打开文档均不授予制作权限。呈稿在终答事务内保存，只有服务端登记的邀请能成为待确认稿。相同项目的多部作品按 @Output、运行时点选、唯一名称或作品 ID 定位。没有明确引用时，只承接能唯一确定的作品，旧版本只供回看。

- 短答由 `approves_review` 整句匹配，须紧邻已落定的同作品邀请，无其他问题、切换、附件、冲突或未决事项，且原文摘要和基线版本一致。只确认 style 后继续出稿。整稿与帧同呈并邀请整稿时按 script 一次批准。两个不同对象可连续回复同一句「可以」。
- 复杂回复交给本轮模型。用 `answer.feedback` 记局部认可、改稿或待澄清，`keep/change` 逐项核对用户原话。自然语言明确批准、跳过、声画定稿或单项操作用 `record_creative_decision` 引用本轮完整原话。整稿确认须带当前 document_id，定稿须提供用户的画面与声音依据。只认可局部不得报整稿批准。语言判断可能出错，证据核对不能证明语义理解正确。问题答案与费用授权沿用各自入口。
- `creative_review` 在模型动态输入中给出当前批准、待确认原文、用户决定、阻塞项和阶段上限。压缩摘要不参与判权。原始历史独立保存，模型侧用户原话窗口为首条与最近 11 条，另保留已摘录的逐字保留项和修改项。Stop 续做复用 opening 和已提交版本。ThreadScreen 为每次发送生成 `client_request_id`（UUID），普通消息在同会话重放同一个键时由准入锁返回原 turn_id 和冲突。首条开场仍有独立的一次性限制。无此键的不同发送无法普遍区分重试与新委托，短答只消费当前邀请。SSE 与历史仍共用 TurnView。
- 版本、附件及审片读口见[工程 §3](VIDEO_PROJECT.md#3-编导脚本时间定位与现存-scene-依赖)。

每轮按用户消息、工作手记、交付、回复顺序渲染。opening 入库即显示 Thinking 并开始计时。纯文字直答开始展示时直接移除 Thinking（不留空壳 Worked）。有工具调用的大 Turn 直播中 Steps 位于完成项下方、活跃行上方，且末尾总保留活跃状态行或 Thinking；整轮最终回复或 `ask_user` 落定时，才将整份工作手记用 460ms 网格折叠动画收进 Worked。展开后先读 Steps 摘要，再读原顺序的手记与回执。

每条工具状态行按自己的 `action_run.started_at_ms` 从零计时。同一行更新文案、重连或刷新时沿用该行起点，结束后显示该行的 `elapsed_ms`。两行之间的临时 Thinking 只显示文字。折叠后的 Worked 显示整轮的 `work.elapsed_ms`。

直播中的 WorkFold 保留首句、问题引言和创作判断，中英文常规动作预告按措辞保守收起。TurnView 和 SSE 保留全部原文，展开 Worked 可回看。

`ask_user` 有两种交互，沿用同一 QuestionDock。只有显式 `inline=true` 的中途确认和费用确认沿原轮继续。等待时工作区只显示提问状态，题面在 QuestionDock。答完原位切换到思考，新内容到达后问答折叠为可展开的记录，不生成右侧 QA。主题 slot 不决定轮次。`inline=false` 或省略时，以 framing 收尾并显示 QuestionDock（移动端在 QuestionDock 展开期间收起底部输入框避免挤压，折叠或提交后恢复；桌面端保持 QuestionDock 与输入框上下并存）；问题项支持多态 `input_kind: "choice" | "upload"`——选项附带 `audio_ref`（音乐或音色）时由服务端鉴权注水 `audio: {kind, id, url, duration_seconds}` 在选项行内单活试听拍板，而 `input_kind="upload"` 在 `QuestionDock` / `DecisionCard` 中渲染 AffectUI Clean `Dropzone`（切页保活已上传文件列表），用户直接批量上传素材后随问答一并提交为项目 `Asset` 并自动注入新开场轮的 `attachments`。只有结束原轮的问答在提交后新开一轮，以 AnsweredQuestion 开始。inline=true 和付费确认的答案写入原轮 inline_ask 并继续执行。积分授权走现有报价与结算流程。完成的 final 回复和轮末 framing 消息在打字机显示全部正文后渲染 MessageActionBar，轮内提问不单独显示操作栏。AssistantText 负责流式 Markdown、表格横滚与无边框强调色轻量工作台链接（历史 `#workbench:storyboard/<vid>` 链接自动归一路由到统一视频详情视图；`#workbench:document/<id>` 路由到右侧 `<MarkdownArtifactView>` 审阅编导脚本与分镜方案）。当 `answer` 携带 `document` 时，服务端将其持久化为 `Message.blocks` 内的 `director_script` 块并将正文里的 `#workbench:document/current` 重写为确切 `doc_id`（缺链接时自动补全），同时在多轮历史回灌给模型；前端无额外卡片或多余按钮，仅由无 UI 同步组件注册文档并在桌面端新回合自动于右侧滑开 `<MarkdownArtifactView>` 审阅栏，用户通过正文行内蓝字文档链接随时重开并在对话中自然回复拍板或提修改意见。

ThreadScreen 使用 MessageScroller、TurnMinimap 和 Workbench，输入框沿用 MentionEditor 与 Home 共享的 Composer 原语。Home 画廊点击 Demo「拍同款」时挂载 Reference 视频芯片（保持 `probe_reference_video` 真实参考能力）并将输入框 `placeholder` 动态切换为该 Demo 的真实提示词；点击模板卡片「Use template」时在输入框顶部 `AssetChips` 挂载带海报缩略图与 `Template` 标签的一等模板芯片（不插入行内 mention 胶囊，切换模板时保留用户已上传照片，支持零正文直接发送并透传 `ChatRequest.template_id`）；模型选择器底部通过 `/api/v1/catalog/composer-models` 返回的 `output_credits_per_million`（经 `credits_at_ratio` 与 `credits.per_cost_usd` 统一换算）展示每百万输出 token 的积分成本。

流式正文和手记共用 `useTypewriter`。协议使用 Unicode 码点，屏幕按字素簇展示。目标长度跟随数据更新，积压期间不重启计时。跨包的表情可以短暂等待组合，Markdown 链接目的地一次消费，工作台文档注册后再开放点击。渲染层与字数一起更新，历史和减少动态效果模式不重播。经校验只在 `turn.settled` 到达的整稿，展示动画与模型实时增量必须分开计量。

滚动跟随为读者保留插图前的正文位置。滚轮上翻、选择文字等阅读操作可以暂停跟随。只有主动跳到末尾或开始新一轮时才释放会话内旧选区，短正文加载过程触底不会吞掉插图前的阅读位置。

## 5. Stop、继续与断线

Stop 在客户端立即冻结活跃行、Steps 和已绘出的正文。POST /api/v1/chat/turns/{id}/stop 在 opening 行锁内截取服务端正文、冻结工作、关闭待决确认并取消关联作业。用户点 Stop 后立即将工作记录和步骤卡折入 Worked，回执和刷新沿用折叠状态。保留已显示的回复，并以正文告知用户已停止本轮对话。收到 turn_stopped 消息后，常规操作栏使用该消息的身份、反馈与时间。主动停止保留已保存的草稿，不追加观看链接或重试按钮。失败后的重试先锁定中断的 opening，再从已有事实恢复。

**三级熔断与优雅收口（取代一刀切硬截断）**：`intent_router` 开启单工具熔断器（`per_tool_breaker=True`）。单个非终结工具重复失败时仅暂停该工具本身并提醒模型换路、调用 `ask_user` 或推进审片/导出，绝不误杀整轮；仅在多工具熔断（≥3 个）或预算进入红区（剩余 ≤60s / 末轮）时切入带独立 60s 宽限期的收口轮（工具表结构性收窄为仅 `[ask_user]` 或 `[]`），保证模型产出人话级导演交代或补料提问。若本轮已完成成片交付（`_editor_delivery`），结算永远优先按 `completed=True` 交付收口，绝不被超时兜底文案覆写。

上游内容安全拦截以普通本地化助手正文收尾。opening 在行锁内转为 `refused`，投影为 completed，工具帧正常收口。该轮没有错误卡或重试入口，整轮从后续模型对话、工具上下文与压缩摘要中排除。

重连到 GET /api/v1/chat/conversations/{id}/events?after_seq=N。订阅与数据库快照配合补齐掉线期间的变化，reducer 依稳定 ID、修订序号及字符偏移应用更新。已收到确认且仍在进行的轮次，订阅正常 EOF 和网络异常都要从最新游标重新订阅。没有新进展时退避至最多 8 秒，终态或卸载清理计时器。恢复只读事件流，不重送创作 POST。

重试沿用原 opening。外层执行事务先取得该轮的恢复锁，再由短事务发布 `in_flight` 和修订号。旧的已编辑记录或工具批次不能让另一设备读历史时把本次重试判成孤儿。等待用户重试的空档记在 `retry_wait_ms`，与已回答的行内提问等待时间一起从实时计时和结束用时中扣除。失败后再次中断也要有可读的状态，执行中不提供第二个重试按钮。同一执行流只在关闭回调后发本轮的最终快照，旁观设备收到后同步工作台与余额。

交付分镜和草稿入口可以同时存在。带批准邀请的文档仍只呈稿。补读旧交付需要本轮终答、文档基版、审片版本和保存版本指向同一真实、有内容的工程版本，且本轮确有预览回执。读取时按项目和所有者核验，不能用最新版本代填历史。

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
