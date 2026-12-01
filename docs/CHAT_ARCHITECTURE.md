# Chat、Turn 与 Tool Loop 架构及 UI 数据契约

> **现行法（2026-11-30）** · 任何修改 Chat 对话流、Turn 生命周期、Tool Loop 开口节奏、SSE 协议、Stop 逻辑或前端活动折叠 UI 的开发，**动手前必读本文**与 [Agent 执行架构](AGENT_ARCHITECTURE.md)。

用户在同一 Chat 提交目标与素材，Agent 经原生工具读取、编排、预览、精修并交付不可变 `CompositionVersion` 与 `Output`。`POST /api/v1/chat` 校验所有者后落库用户消息作为本次大轮的 **opening**；后续工具调用、`ask_user` 回答续行、授权、Stop 与后台异步交付全部指回这个身份。

---

## 1. 端到端 Turn / Tool Loop / UI 呈现主流程图

```mermaid
flowchart TD
    U["用户发送消息 / 官网 / 上传资料与实拍<br/>(POST /api/v1/chat · 携带 reasoning_effort)"] --> O["落库 opening User Message<br/>生成 turn_id & run_id · 绑定 bind_reasoning_effort"]
    O -- 首次创作 --> L1["通用多源摸底 (五面一体 · Fixed Tool Prefix)<br/>prepare_video_materials (媒体→SourceSnapshot / 文档→只读参考文本)<br/>+ search_music / inspect_source_frames (实拍看帧与坐标网格)<br/>+ 按需 analyze_brand / probe_reference_video (官网事实或参考视频采样证据)"]

    L1 --> D{"Agent 自主判断是否需要导演拍板?<br/>(不按官网/资料/Vlog写死 switch-case)"}
    D -- 有关键分叉 --> B1["第 ① 拍开口 (通用 Agentic turn_rhythm)<br/>2–3 句交代真实材料洞察与剪辑设想 (无 ActionBar)<br/>随后调用 ask_user → Fold 1 封口为「工作了 Xm Ys >」"]
    B1 --> W["等待用户在 QuestionDock 提交答案<br/>(POST /chat/messages/{id}/answer · 携带 reasoning_effort)"]
    W --> C["后端继承原 opening 的 turn_id 与同一 run_id<br/>自动扣除用户等待耗时 · 无缝续接 Tool Loop<br/>(正文后独立 ask_user 原地切「思考中… Xs」，待承接语/Steps/首个工具到达再封口为「工作了 Xs >」独立问答折叠；真·中途轨内 ask_user 维持原折续跑)"]

    D -- 意图明确直剪 --> K
    C -- 首次定向且路线图尚无进行中或已完成步骤 --> C1["拍板后开工承接 (iteration=0 · allow_opening_interim_prose=True)<br/>放行 1 句自然剪辑师口吻开工提示 (无 ActionBar · 不占导出前配额)"]
    C -- 路线图已有进行中或已完成步骤 --> J["中途补问作答，沿原步骤静默续行"]
    J --> M
    C1 --> K["规划与路由 (业务层白名单强制 quiet_interim=True)<br/>load_skill (含 vlog-editing / 升级版 talking-head-video 等 7 大 Skill)<br/>+ freeze_director_ledger → update_steps / update_focus → StepsPlanCard"]

    K --> M["双主时钟 + 素材编排 (需要空镜时 search_stock_media → import_stock_media；唯一内容写口 apply_composition_edits)<br/>旁白驱动 / 节拍驱动 · search_blocks/color_grades/voices/text_presets<br/>→ create_video (FirstShot 与 MotionBlockShot 统一真实 TTS 合成/统一 voice_id/对齐字幕 + 19 原生块/TSX)<br/>+ 画中画(insert_visual/update_visual) / 层序(set_layer_order) / 关键帧(animate_object)<br/>+ 蒙版(set_mask) / 变速(set_clip_speed+atempo) / 调色(set_color_grade)"]
    M --> P["自检与局部精修 (静默执行 · set_step_status 逐项打勾 · 同批次 _batch_commit 读头前推)<br/>preview_range (批量 2–3 个短窗 · pending_media 精确点名 clip_id[kind]) → inspect_timeline/inspect_clip + generate_sfx；已交付版本可用 compare_video_frames 并排取证<br/>(PLAN_READ_TOOLS 白名单与 read_conversation_context 全静默；MediaJob 过程回执不泄露气泡、不切碎 Worked)"]

    P --> B2["第 ② 拍开口 (唯一允许的 mid-turn interim prose)<br/>MAX_INTERIM_PROSES_PER_TURN = 1<br/>1 句利落交代审片通过/开导 → Fold 2 封口为「工作了 Xm Ys >」"]
    B2 -- 按现有导出费用授权 --> E["export_video 创建 ExportJob → 渲染上传 → 校验同一份 MP4"]
    E -- 通过 --> F["结算并沿原回执附上成片 → 导演结合实帧给出下一步及一句话回复示例"]
    E -- 硬缺陷或无法完成检查 --> G["原回执保存缺陷与可取关键帧 → 释放预占 → Agent 说明修法"]
    G -- 用户要求修复 --> U

    F -- 新的修改请求 --> U
    O -- 已有作品 --> R{"Agent 根据本次请求自主判断<br/>inspect_timeline / inspect_clip (含圆角/变速/蒙版/调色/全属性关键帧)"}
    R -- 讨论或推荐 --> A["给出具体建议"]
    R -- 需要用户选择 --> Q["2–3 句洞察 + ask_user 给出具体选项"]
    Q --> W
    C -- 已有作品续改 --> R
    R -- 要求导出且当前版本已审片 --> B2
    R -- 实际修改 --> V["唯一写口保存新版本 (update_visual / set_clip_speed / set_color_grade /<br/>set_mask / animate_object / set_layer_order 等) · 回执返回改动与时间窗"]
    V --> H["Agent 用 preview_range 选新版片段<br/>一次 ranges 展示多个可播窗口 (含 TSX 渲染 MP4 复用)"]
    H --> T["Worked 收起 → 总回复 → 可直接播放的选段"]
    T -- 继续修改或要求导出 --> U
    A -- 新请求 --> U
    H -- 本轮已要求正式交付 --> B2

    M -. "用户点击 Stop (0ms 刹车)" .-> S1["前端 0ms 即时冻结 in_progress Step → stopped 并挂回用户行<br/>封口工作折叠 + 显示固定「本轮对话已终止」(无 ActionBar)<br/>后端 POST /turns/{id}/stop 置 turn_state=cancelled · 零 LLM 调用"]
    P -. "系统触发轮次上限 / 无进展 / 异常 / 服务重启" .-> S2["后端冻结遗留 Step → stopped (含尚未落轨草稿时)<br/>已落稿按版本与回执说明已做/待做、旧成片与续改入口<br/>仅准备阶段按实际调研收尾；保存恢复状态"]
    S1 -. "用户发「继续 / continue」" .-> S3["前端自动收拢旧轮 StepsPlanCard 进 Worked 胶囊(停转圈)<br/>后端 0.1s 继承上一轮未完成 Roadmap 与 active_goal.wants_delivery (不覆写项目标题)<br/>保留已完成调研与拍板决定，按原 confirm_credits 策略从中断步骤续跑"]
    S2 -. "用户发「继续 / 重试」" .-> S3
    S3 --> M
```

---

## 2. 核心数据结构与持久化模型

所有对话与创作状态均围绕零新增临时表的持久领域表组织（源码真值源：`apps/api/app/models/tables.py`）：

```mermaid
erDiagram
    Project ||--o{ Conversation : "1:N 独立会话"
    Project ||--o{ Asset : "项目级共享素材"
    Project ||--o{ Composition : "项目级作品"
    Project ||--o{ Output : "正式成片"
    Conversation ||--o{ Message : "按 seq 严格递增"
    Conversation ||--|| MessageSeqCounter : "原子分配 seq"
    Composition ||--o{ CompositionVersion : "不可变版本链"
    CompositionVersion ||--o{ ExportJob : "锁定版本导出"
    ExportJob ||--o| Output : "核验字节后提交"
    Message ||--o| MessageFeedback : "good/bad + 快照"
    Message ||--o| ExportJob : "receipt_id"
    Message ||--o| MediaJob : "receipt_id"
```

### 2.1 `Message` 表与 `Message.intent` JSONB 契约

会话内每条可见消息、工具执行回执、问题卡与交付卡统一落入 `messages` 表，以 `seq` 保证绝对顺序：

| 字段 / `intent` 键 | 写入方 | 含义与前端消费契约 |
| --- | --- | --- |
| `role` | `service.py` | `"user"`（用户开场/提问）或 `"assistant"`（正文、工具活动、问卡、交付、停止通知） |
| `seq` | `MessageSeqCounter` | 会话内严格递增序号；SSE 断线重连通过 `after_seq` 增量追帧 |
| `intent.turn_id` | `service.py` | 本次用户大轮唯一 ID（等于 opening User Message ID）。`ask_user` 回答续行沿用同一 `turn_id` |
| `intent.run_id` | `service.py` / `routes.py` / `editor_media.py` | **工作折叠连续性锚点**。同大轮内调研、`ask_user` 回答续行与 `export_video` 异步回执全部继承同一 `run_id` |
| `intent.turn_state` | `service.py` | `running` / `awaiting_user` / `completed` / `cancelled` / `failed`；Stop 时原子置 `cancelled` |
| `intent.type` | `service.py` / `activity.py` | 特殊行类型：`turn_stopped`（固定停止通知，前端映射 `displayRole: "turn_stopped"`）、`activity`、`question`、`delivery` 等 |
| `intent.steps` | `activity.py` | 持久化进度清单 `[{title, status}]`（`pending`/`in_progress`/`done`/`skipped`/`failed`/`stopped`）。交付时全量收清为 `done`，Stop/提前终止时将 `in_progress` 冻结为 `stopped` |
| `intent.tool_calls` / `group_id` / `call_index` / `call_id` | `tool_loop.py` / `activity.py` | 原生工具批顺序与每成员回执，刷新后与直播态 100% 同构还原 |
| `intent.output_refs` / `blocks` / `reviewed_version` | `editor_media.py` / `editor.py` | 交付卡绑定原 `Output`。范围预览按最后一次成功的 `preview_range` 保留整组窗口，每段绑定版本与内容摘要；需隔离渲染的片段复用该窗口已生成的 MP4 |
| `intent.eval_meta` | `service.py` | 轻量 Prompt / 模型 / 版本指纹（对外序列化隐藏，仅在 `message_feedback` 冻结评估快照） |

### 2.2 思考深度档位（零 SQL 列）

- 前端 `apps/web/src/lib/reasoningEffort.ts` 将用户在 Home / Chat Composer 胶囊选择的档位（`low` / `medium` / `high` / `xhigh` / `max`，默认 `xhigh`）持久化在 `localStorage` 并跨组件同步。
- 每次发消息（`POST /api/v1/chat`）或提交 `ask_user` 答案（`POST /api/v1/chat/messages/{id}/answer`）随请求体 `reasoning_effort` 透传；后端 `app/chat/service.py` 通过 `bind_reasoning_effort`（`contextvars`）在本次请求作用域内覆盖 `settings.minimax_reasoning_effort`，不污染并发请求、不新增数据库列。

---

## 3. Tool Loop 架构与两拍确定性开口节奏

为了同时保证 **KV Prefix Cache 高命中** 与 **对话界面克制清晰**，服务端执行四条硬约束：

1. **Fixed Tool Prefix（严禁破坏）**：同一轮迭代内发给模型的 `tools=facts["tools"]` 列表与静态 System Prompt 必须保持字节级恒定；所有随轮次变化的动态状态一律追加在尾部动态 `context`（`apps/api/app/chat/prompts.py`）。
2. **动态尾部注入**：
   - `director_ledger` 读取已冻结的节奏轴、视觉锚点、逐幕用料与转场、参考片摘要；旧会话可以没有总账本。
   - `current_roadmap`：把当前已有步骤清单及状态喂回模型，保障 `set_step_status` 随阶段推进实时打勾。
   - `turn_rhythm`：按真实上下文状态触发通用开口时机（不按官网 `brand_profile` 写死场景特判）：
     - **第 ① 拍（通用创作摸底 → `ask_user` 前）**：尚无成品且尚未提问时，无论材料是官网、上传资料/图片/实拍还是纯创意，模型自主判断直接开工或先用 2–3 句简明交代真实洞察与剪辑设想，再调用 `ask_user`（绝不裸调）。
     - **首次拍板后的开工承接**。答复 `ask_user` 后，若路线图尚无 `in_progress` 或 `done` 步骤，且无需处理待决问题、媒体授权或已完成交付，首个迭代可以用一句话说明选定的调性和开工方向。该句无 ActionBar，独立于导出前配额。已有进行中或已完成步骤时，补问作答沿原路线图静默续行。
     - **第 ② 拍（`export_video` 前）**：已出现 `observed_preview` 进入精修/交付阶段时，提示局部微调全程静默，只在准备调用 `export_video` 前说 1 句利落的「定稿开导」收口话术。
   - 阶段汇报、预览或正式交付的收尾，说明当前版本值得看的镜头，给一两个可行的下一步和一句可直接回复的话。制作中的工具调用沿用静默节奏。
3. **静默工具白名单门控（业务层硬锁，内核默认不变）**：
   - `ToolLoopAgent` 内核保持 `ChatTool.quiet_interim=False` 默认值以服务非 Chat 调用方；聊天业务层通过 `apps/api/app/chat/turn_tools.py`（`_enforce_domain_interim_whitelist`）与 `apps/api/app/chat/conversation_context.py`（`read_conversation_context`）在装配期强制执行白名单：仅 `_MILESTONE_SPEECH_EDITOR_TOOLS = {"export_video"}` 允许中途里程碑旁白，其余全部非终态工具（含新增工具、`align_recording`、`review_video`、`compare_video_frames`、候选/感知工具与 `update_steps`）自动静默，杜绝漏配打碎 `Worked` 折叠或提前耗尽配额。
   - `apps/api/app/agents/tool_loop.py` 锁定常规中途 `MAX_INTERIM_PROSES_PER_TURN = 1`（专供 `export_video` 前交底），符合首次拍板条件的续行仅在 `iteration == 0` 经 `allow_opening_interim_prose=True` 额外放行一句开工承接。
4. **Schema 驱动参数容错、同批次读头前推与幂等保护**：
   - `apps/api/app/agents/arguments.py` 在校验前统一执行 `unwrap_item_dialect` 与 `normalize_numeric_arguments`：除数值字符串外，对严格 `object` 节点（不含 `string`/数值分支的联合类型）将 JSON 对象字符串解析为 `dict` 并递归归一化（拒绝 `NaN`/`Infinity`），将可空对象 `""` 归一为 `None`（保留 `props_schema` 自动推导回退）、非空开放 `dict` `""` 归一为 `{}`，所有改写记入 `trace_argument_normalization` 审计。
   - 同一原生调用组（`current_group_id()` 一致）内写后紧跟读取时，`apps/api/app/chat/editor.py` 将 `turn._batch_commit` 读头前推统一覆盖 `preview_range`、`inspect_timeline` 与 `inspect_clip`，避免同批尾部检查把 `turn._inspected_version` 倒退回旧版本；跨组/跨轮并发编辑保护不受影响。
   - `preview_range` 遇到不可渲染的未就绪片段时保留 `"pending_media"` 前缀并精确列出 `clip_id[kind]`；`update_motion_block` 参数与现状一致时返回 `ToolObservation(ok=True, status="unchanged")`，不误触 `video_rejection_stop` 熔断。

---

## 4. 前端 Timeline 折叠、SSE 与 UI 不变量（防回归红线）

`conversation.context_usage` 单独传输主 Chat 每次模型调用的输入量（发送前按消息与工具估算，返回后按供应商 prompt tokens 校准）。Composer 按 1,000,000 tokens 显示剩余比例，回合结束时将最后一次调用的读数写入 Conversation.context，历史接口恢复读数。旧会话与压缩后的会话按静态前缀、对话及工具记录估算，并标注为估算；历史恢复预算独立配置。该事件只更新指示器。

前端聊天流采用**纯投影 + 单一原生滚动视口**架构，核心逻辑分布在 4 个模块：

| 模块 | 职责 | 不可破坏的不变量 |
| --- | --- | --- |
| `apps/web/src/components/chat/timeline/activity.ts` | 将消息流与工具活动折叠为「工作了 Xm Ys >」分段 | **双形态 `ask_user` 拓扑不变量**：① 正文引导后的独立 `ask_user`（前置无其他工具）作答后**原地**从「正在向用户提问…」转为单行「思考中… Xs」（以提交时刻起算、不提前裂成两行），待开工承接正文或 `update_steps`/首个非 `ask_user` 工具到达时立即封口为独立的「工作了 Xs >」折叠（点开单独展示本次问答明细，避免超长选项溢出标题），后续承接语、`StepsPlanCard` 与制作工作轨顺位落于其下方，杜绝 `StepsPlanCard` 抢跑倒置；② 真·中途轨内 `ask_user`（同段前置已有其他工具）维持原折无感续跑并自动扣除 `askUserWaitMs`；`export_video` 沿用同一 `run_id` 避免出现重复「已工作 >」 |
| `apps/web/src/components/chat/timeline/liveState.ts` | 驱动三段式思考/工作态（`live_working` → `live_post_tool_thinking` → `settled`） | 直播期优先展示 `liveFocus`；所有工具结算后、正文吐字前平滑展示 `Thinking Xs`；终态自动清除 `liveFocus` 并收拢为无框单行 |
| `apps/web/src/components/chat/AgentThread.tsx` | SSE 订阅、QuestionDock、StepsPlanCard、Composer 与 0ms Stop 刹车 | 点 Stop 时立即调用 `pauseInProgressSteps` 将活跃步骤冻结为 `stopped` 并挂回 opening 用户行（防止卡片消失），同时本地 `appendLocalStoppedNotice` 0ms 封口工作折叠并显示固定文案，history 刷新时自动去重；非交付类异步 `MediaJob`（旁白/配乐/生图）的 `jobReceipt` 原位更新并清空过时进度文案，经 `project.ts` 的 `redundantJobStatusText` 彻底防止「正在生成旁白。」类回执泄露为独立气泡或切碎 `Worked` 折叠 |
| `apps/web/src/components/chat/ChatConversation.tsx` | 渲染消息列表、StepsPlanCard、DeliveryCard 与 `MessageActionBar` | `MessageActionBar`（复制/👍/👎）**按 `turnId` 严格隔离**：仅在每个已结束大轮的**最后一条可见助手正文**下方渲染；提问引导语（`question_framing`）、过程播报、`turn_stopped` 通知永不展示操作栏；`StepsPlanCard` 桌面与移动端上边距严格对齐 `Worked` |

### 4.1 SSE 事件协议

`POST /api/v1/chat`、`POST /api/v1/chat/messages/{id}/answer` 与 `GET /api/v1/chat/conversations/{id}/events?after_seq=N` 共享同一套帧格式：

- `turn.started`：宣告 `turn_id`、`run_id` 与 opening `seq`。
- `assistant.activity`：实时工具状态行（含 `project_tool_detail` 脱敏参数标签）、`kind="focus"`（实时阶段焦点）、`kind="steps"`（实时路线图更新，不产生冗余活动行）。
- `decision.committed`：`ask_user` / `media_permission` 决策落库确认。
- `assistant.row.append` / `assistant.row.update`：正文消息、交付卡片、异步 Job 回执增量落位与原位更新。
- `turn.completed` / `turn.failed`：回合终态结算（前端触发状态收口与钱包/工作台轻刷）。

---

## 5. 手动 Stop vs 系统提前终止（严格分流）

| 场景 | 触发路径 | Step 清单状态 | 回复生成方式 | 前端表现 |
| --- | --- | --- | --- | --- |
| **手动 Stop** | 用户点停止按钮 → `POST /turns/{id}/stop` | 所有 `in_progress` 冻结为静态 `stopped` 图标（不丢失卡片） | **零 LLM 调用**；后端直接写固定 `intent.type = "turn_stopped"`（中：「本轮对话已终止」 / 英：`"This turn has been stopped."`）；若可见前沿为空则撤回 opening | **0ms 即时刹车**，立即封口折叠并显示固定文案，无 `MessageActionBar` |
| **系统提前终止** | `no_progress` / `exhausted` / 拒绝收尾 / 崩溃恢复 | 遗留 `in_progress` 冻结为 `stopped` | 有已提交编辑时按版本及回执说明修改明细、未完成边界、已有成片和续改入口。尚处准备阶段时依据取证记录生成简短收尾，超时或失败则使用确定性说明 | 正常作为该大轮最后一条助手消息呈现 |

---

## 6. 媒体生成、授权、交付与多会话

- **媒体与权限**：素材与作品受项目所有者校验，跨项目提及不授予读写权限。`chat/editor_media.py` 在付费生成前校验 opening、项目、原生 `call_id`、参数指纹与报价；纯文字旁路插话永不自动放行付费授权；`stamp_video_presentation` 严禁将内部自检 `preview_range` 选段（`range_blocks`）附加到 `media_permission` 授权确认消息或待决提问卡上。
- **旁白与单剪**：`inspect_clip` 返回原文、声音、快照与对齐；`bind_clip_source` 绑定录音，`insert_audio` 放置独立音频，`remove_clip` 校验摘要并保护派生字幕一致性。
- **导出与历史钉版**。Worker 在首次交付前核验上传的确切字节。通过后在一个事务提交 Output 和原作业结算，Chat 依据可用回执附上成片并完成步骤。全黑、全静帧、预期有声却缺轨或全静音、严重削波及无法验证的产物进入阻断分支。原 `Message.intent.media_result` 提供结构化原因、版本和可解码的关键帧联系表，恢复时读取同一回执，费用全额释放。再次付费导出需取得新的授权。
- **对比与审阅**。`compare_video_frames` 静默对比本项目两份已交付 Output 或同片两个时间点，左右帧各带实际时间。历史交付卡固定原 Output；用户显式提及时可通过 `review_video` 获取定向内容审阅。
- **待决卡旁路插话**：存在未点击的 `ask_user` 或 `media_permission` 时，用户发送自由文本不会误取消原卡片；助手自然答复并温和拉回（`pending_disposition="none"`），仅当用户明确转向或取消时通过 `pending_disposition="skip"` 关闭旧待决卡。
- **Project 1:N Conversation & 上下文压缩**：同一项目支持多条独立会话（共享项目素材/作品/成片），支持手动 `/compact` 将已结算历史汇总到 `Conversation.context["compact_summary"]` 而不隐藏前端可读记录。

---

## 7. 关键代码地图（修改前对照）

- **路由与续行入口**：`apps/api/app/chat/routes.py`、`apps/api/app/chat/service.py`
- **上下文装配与动态尾注**：`apps/api/app/chat/plan_turn.py`、`apps/api/app/chat/prompts.py`
- **Tool Loop 与静默/停机控制**：`apps/api/app/agents/tool_loop.py`、`apps/api/app/agents/arguments.py`、`apps/api/app/chat/turn_tools.py`、`apps/api/app/chat/conversation_context.py`、`apps/api/app/chat/activity.py`、`apps/api/app/chat/editor_recovery.py`
- **视频编辑与媒体工具**：`apps/api/app/chat/editor.py`、`apps/api/app/chat/editor_create.py`、`apps/api/app/chat/editor_media.py`、`apps/api/app/tools/video/brand.py`
- **提示词与 Skill**：`apps/api/app/prompts/chat/video_editor.j2`、`apps/api/app/skills/*/SKILL.md`
- **前端对话流与折叠**：`apps/web/src/components/chat/AgentThread.tsx`、`apps/web/src/components/chat/ChatConversation.tsx`、`apps/web/src/components/chat/timeline/activity.ts`、`apps/web/src/components/chat/timeline/liveState.ts`、`apps/web/src/components/chat/timeline/project.ts`、`apps/web/src/components/chat/timeline/history.ts`
- **Composer 与思考深度**：`apps/web/src/lib/reasoningEffort.ts`、`apps/web/src/components/composer/ReasoningEffortPill.tsx`、`apps/web/src/components/composer/AssetChips.tsx`

作品对象模型、渲染协议与专业剪辑细节见 [Video Project](VIDEO_PROJECT.md) 与 [Rendering](RENDERING.md)。
