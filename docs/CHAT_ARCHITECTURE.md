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

每步模型输出先暂存正文并保持 `Thinking` / 工作手记处于 live 状态，不提前猜终答、不闪现假 `Worked`。非终结工具名首包确定过程说明；遇到 `ask_user` 时不提前吐 `partial`，等参数校验通过且问题卡落库后原子收起为 `Worked` 并按顺序打字机播完引言后弹出 `QuestionDock`。ID 检查扫描 24 字符尾窗，保留跨包的未完成标识符。受支持的 Markdown 工作台链接保留原目标。

过程说明由 Agent 自主决定，单行至多 50 字且禁止泄露内部参数校验/自愈或审片返工噪音。连续调用合并为末尾同一个 action_run，明细按调用排序；调用结束等待模型时该行转为 thinking，下一段说明将它封口。`turn_projection` 自动静默折叠轮内已自愈的非计费内部工具失败（包括跨段或换工具自愈，原始明细保留在 `activity_forensics`），仅对付费/导出回执失败及整轮未恢复的末端失败展示错误态；`review_video` 仅通过工具链与状态行呈现进度，不产生独立回执卡。长制作可使用 update_steps，首步写实际制作动作。

## 4. 页面与交互

每轮按用户消息、工作手记、交付、回复顺序渲染。opening 入库即显示 Thinking 并开始计时。无工具调用的纯文字直答在落定后直接移除 Thinking 并播正文（不留空壳 Worked）。有工具调用的大 Turn 直播中 Steps 位于完成项下方、活跃行上方，且末尾总保留活跃状态行或 Thinking；整轮最终回复或 `ask_user` 落定时，才将整份工作手记用 460ms 网格折叠动画收进 Worked。展开后先读 Steps 摘要，再读原顺序的手记与回执。

直播中的 WorkFold 保留首句、问题引言和创作判断，中英文常规动作预告按措辞保守收起。TurnView 和 SSE 保留全部原文，展开 Worked 可回看。

默认 ask_user 以 framing 收尾并显示 QuestionDock（移动端在 QuestionDock 展开期间收起底部输入框避免挤压，折叠或提交后恢复；桌面端保持 QuestionDock 与输入框上下并存）；问题项支持多态 `input_kind: "choice" | "upload"`——选项附带 `audio_ref`（音乐或音色）时由服务端鉴权注水 `audio: {kind, id, url, duration_seconds}` 在选项行内单活试听拍板，而 `input_kind="upload"` 在 `QuestionDock` / `DecisionCard` 中渲染 AffectUI Clean `Dropzone`（切页保活已上传文件列表），用户直接批量上传素材后随问答一并提交为项目 `Asset` 并自动注入新开场轮的 `attachments`。提交后，新一轮以 AnsweredQuestion 开始。inline=true 和付费确认的答案写入原轮 inline_ask 并继续执行。积分授权走现有报价与结算流程。仅完成的 final 回复在打字机显示全部正文后渲染 MessageActionBar。AssistantText 负责流式 Markdown、表格横滚与无边框强调色轻量工作台链接（历史 `#workbench:storyboard/<vid>` 链接自动归一路由到统一视频详情视图；`#workbench:document/<id>` 路由到右侧 `<MarkdownArtifactView>` 审阅编导脚本与分镜方案）。当 `answer(awaiting_approval=true, document={title, subtitle, content})` 呈交完整编导脚本与分镜方案时，服务端将其持久化为 `Message.blocks` 内的 `director_script` 块并将正文里的 `#workbench:document/current` 重写为确切 `doc_id`（缺链接时自动补全），同时在多轮历史回灌给模型；前端无额外卡片或多余按钮，仅由无 UI 同步组件注册文档并在桌面端新回合自动于右侧滑开 `<MarkdownArtifactView>` 审阅栏，用户通过正文行内蓝字文档链接随时重开并在对话中自然回复拍板或提修改意见。

ThreadScreen 使用 MessageScroller、TurnMinimap 和 Workbench，输入框沿用 MentionEditor 与 Home 共享的 Composer 原语。Home 画廊点击 Demo「拍同款」时挂载 Reference 视频芯片（保持 `probe_reference_video` 真实参考能力）并将输入框 `placeholder` 动态切换为该 Demo 的真实提示词；点击模板卡片「Use template」时在输入框顶部 `AssetChips` 挂载带海报缩略图与 `Template` 标签的一等模板芯片（不插入行内 mention 胶囊，切换模板时保留用户已上传照片，支持零正文直接发送并透传 `ChatRequest.template_id`）；模型选择器底部通过 `/api/v1/catalog/composer-models` 返回的 `output_credits_per_million`（经 `credits_at_ratio` 与 `credits.per_cost_usd` 统一换算）展示每百万输出 token 的积分成本。

## 5. Stop、继续与断线

Stop 在客户端立即冻结活跃行、Steps 和已绘出的正文。POST /api/v1/chat/turns/{id}/stop 在 opening 行锁内截取服务端正文、冻结工作、关闭待决确认并取消关联作业。最新中断轮保留 Steps 外显，之后的新轮将其收进 Worked。继续执行先锁定中断的 opening，再从已有事实恢复。

**三级熔断与优雅收口（取代一刀切硬截断）**：`intent_router` 开启单工具熔断器（`per_tool_breaker=True`）。单个非终结工具重复失败时仅暂停该工具本身并提醒模型换路、调用 `ask_user` 或推进审片/导出，绝不误杀整轮；仅在多工具熔断（≥3 个）或预算进入红区（剩余 ≤60s / 末轮）时切入带独立 60s 宽限期的收口轮（工具表结构性收窄为仅 `[ask_user]` 或 `[]`），保证模型产出人话级导演交代或补料提问。若本轮已完成成片交付（`_editor_delivery`），结算永远优先按 `completed=True` 交付收口，绝不被超时兜底文案覆写。

上游内容安全拦截以普通本地化助手正文收尾。opening 在行锁内转为 `refused`，投影为 completed，工具帧正常收口。该轮没有错误卡或重试入口，整轮从后续模型对话、工具上下文与压缩摘要中排除。

重连到 GET /api/v1/chat/conversations/{id}/events?after_seq=N。订阅与数据库快照配合补齐掉线期间的变化，reducer 依稳定 ID、修订序号及字符偏移应用更新。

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
