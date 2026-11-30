# Batch 3 · Mid-Run Ask User、高级剪辑原语与 Vlog 首页演示（施工合同）

> **Stage 1 状态（2026-11-29，`feat/ask`，施工基线 `main@d6281314`）**：实现已落入工作树。同轨提问与刷新续跑已通过 Chromium 验证。全量验收仍有基线失败，涉及字幕、会话标题和预设库导航；线上 Prompt Cache 命中率待验证。本合同整合三项强关联施工块，并按交付收益重排落地顺序：**Stage 1 · 底座 A（执行中与修改轮 `ask_user` 同轨挂起、去独立 QA 气泡藏入 Tool Call、可选 `answer` 过稿暂停与统一 `working_context`）** → **Stage 2 · 底座 B2-A（新分支紧接推进：React / TSX + HTML + SVG 受控代码画笔，解锁并跨平台化现有 `remotion-project` 运行时，独立可交付商业大片跃升）** → **Stage 3 · 底座 B1（实拍高级剪辑原语：画中画、层序、关键帧、蒙版、变速、Top 10 参数化滤镜、视频 Motion Block 与源帧感知）+ 底座 B2-B/B3（定格与视频 Luma Matte 抠像）+ 前台 C（隐藏「模板」Tab 与首页货架/标杆成片）**。
>
> 上位架构与硬约束以 [Agent Editor 主合同](new-agent.md)、[作品模型](../VIDEO_PROJECT.md)、[渲染契约](../RENDERING.md)、[声音合同](../MUSIC_ARCHITECTURE.md)、[账本与授权](../BILLING.md) 及 [进度 §0](../PROGRESS.md) 为准。

---

## 1. 产品目标

将 Rookie 从“偏商业官网 MG 宣传片、开工前只能问一次”的创作体验，升级为**能与用户在制作中途自然协作、通过原子剪辑原语组合复杂剪辑艺术（画中画、蒙版、关键帧、抠像）的 AI 视频剪辑师**，并以 **Vlog 与高级视觉合成** 打开更广阔的创作者市场：

1. **像顶级 Agent 一样中途自然协作**：Agent 在多步骤剪辑中途遇到素材选片、定格选帧、原声/配乐取舍或明显审美分叉时，可在当前任务流内随时发起 `ask_user`；等待期间工作状态轨保持进行中（ing）观感不结算、不中断，回答后原轨无缝续跑。
2. **以少量正交原语释放高级剪辑艺术**：不造黑盒特效模板或第二套执行系统，通过升级 `insert_visual`（视频画中画/分屏）、新增 `set_layer_order`、`animate_object`（秒级全属性关键帧）、`set_mask`（声明式几何蒙版与动画）及分阶段 `extract_subject`（定格/视频主体抠像），组合出“人物穿字、定格弹出、拉帘对比转场、多机位画中画、丝滑运镜”等可随时继续自然语言精修的作品。
3. **前台心智去“模板化”、立“高级剪辑力”**：隐藏首页「模板」独立 Tab，以「Vlog 剪辑」「创意合成」「产品与演示」「观点与讲解」组织首页演示货架与填空式 Brief，并用 Rookie 真实链路产出首批高辨识度标杆成片。

---

## 2. 不可违背的架构与产品护栏

1. **单一执行架构与唯一写口**：继续沿用唯一 `ToolLoopAgent`、`apply_composition_edits` 唯一作品写口、`CompositionVersion` 不可变版本与 `video-spec` 中立契约；严禁为画中画、蒙版、抠像或 Vlog 新建独立工作流、第二套 Z-index 或不可编辑的黑盒烘焙捷径。
2. **`confirm_credits` / `confirm_execution` 与 `ask_user` 严格正交**：
   - `users.settings` 中的 `confirm_credits`、`confirm_execution`（见 `apps/api/app/platform/user_settings.py:read_confirmation_prefs`）**只控制付费生成与导出授权卡片（`media_permission`）**，绝不影响创作/剪辑决策类 `ask_user` 的可用性与触发；
   - 将积分确认设为 `auto` 不得抑制 `ask_user`；设为 `ask` 也不得把普通创作澄清误判为付费授权；
   - 用户回答 `ask_user` 或在对话中口头回复，**永不绕过**付费积分守卫线与 `media_permission` 显式授权机制（遵守 `BILLING.md` 与 `CLAUDE.md`）。
3. **持久化挂起而非挂死长连接**：`ask_user` 等待用户作答必须依赖数据库持久化状态与原 `opening_id` 续行，严禁在 API 进程内存中挂死 HTTP/SSE 连接空等用户输入；刷新页面、切 Tab 或服务重启后仍可从原 `opening` 恢复挂起状态与当前步骤。
4. **渲染双端确定性与可编辑性**：所有新增 `video-spec` 字段（`playback_rate`、`preserve_pitch`、`color_grade`、`crop`、`frame`、`mask`、`matte_source_id`、视频资源挂载及对应 `AnimatableProperty`）必须在 Python 编译器、Zod Schema、Web `@remotion/player` 与服务端 `apps/render` 保持 Py↔TS 逐帧一致，缺省值不序列化出多余 `null` 键以保证历史 `content_digest` 零漂移；所有合成结果保留图层身份，支持后续自然语言单对象续改。
5. **技法由“完备原语 + 提示词”按需组合，绝不写死为默认效果**：高级剪辑技法（画中画、蒙版、相似形匹配、瑞士网格排版、重调色、变速等）属于创作者可按需唤起的技术能力，**默认剪辑保持干净克制**，绝不把高风格化特效硬编码为所有视频的默认模板；首页 Demo 通过精细的 Hover/Use 提示词示范“如何用自然语言组合这些高级技法”。
6. **诚实样片、版权合规与测试门禁**：首页正式上架样片必须由 Rookie 真实链路制作并经视听与局部修订验证（不得用外部手剪冒充验收通过）；实拍素材与配乐须使用许可清晰可核验的开源/免版权或自拍源；施工按改动面通过 `make test-fast` / `test-chat` / `test-web` / `test-render` / `test-e2e`。
7. **守住动态上下文后置与 Prompt Cache（~93% 命中率）**：`tool_loop.py` 已将动态 `*shared`（`project_evidence`）后置于 `*round_dialogue, *tail, *feedback` 之后。一切运行时动态状态（含 `working_context`）**严格只走后置 `RoundAssembly.context`（尾段 `*shared`）**，严禁写入 `system_prompt` 或扰动前缀；已加载 Skill 复用 `ConversationContext` 历史中的 `load_skill` 结果，不在系统提示词中重复注入整篇 `SKILL.md`。

---

## 3. 底座 A · Mid-Run 与修改轮 `ask_user` 同轨挂起、过稿暂停与统一 Context 工程

### 3.1 解除现有过度限制与硬编码拦截（Backend）

| 目标文件 | 现状限制 | 改造方案 |
| :--- | :--- | :--- |
| `apps/api/app/chat/prompts.py` | ① Line 351 隐藏路径 `names.discard("ask_user")`；② Line 492 `dialogue_wire` 裁掉 `slot`，Line 493 `not native_creation` 裁掉 `items`；③ Line 497 `authorized_media.status == "available"` 丢弃 `ask_user`；④ Line 579 非 `native_creation` 传 `opening_text` 触发 `tool_loop.py` 清空 `history_messages` | ① 制作/编辑/修改阶段全量开放 `ask_user` 的自由题与 `items` 多题数组；② 同时解除 Line 351 / 497 的过宽丢弃，**与 `export_video` 导出即自动交付对齐**（仅在“本轮已完成正式交付、仅剩最终收尾回复”的窄态限制 `ask_user`）；③ 非 `native_creation` 续跑不再借 `opening_text` 抹空 `history_messages`；④ **不额外派生冗余 `context.available_capabilities`**（模型在每轮 `tools` schema 与 `assets`/`fixed_media` 中已掌握真实能力，避免双真相源与白耗 token） |
| `apps/api/app/chat/conversation_context.py` | ① Line 88 `select_items` 写死 `if item["turn_id"] == str(current_turn): continue`，导致同 `opening_id` 挂起续跑后丢光挂起前查到的 `search_music`/`prepare_video_materials`/`load_skill` 结果；② `restore()` 在已有 `composition` 时直接返回空 `ConversationHistory()`；③ `_method_visible` 在跨轮无显式 `/skill` 时隐藏先前 `load_skill` | ① `select_items` 改为仅跳过当前内存 `ToolLoop` 已持有的 `call_id`，完整恢复同 `opening` 挂起前已落库的工具观察；② 解除 `restore()` 在已有 `composition` 时一刀切返回空的短路；③ `_method_visible` 对当前对话已激活的 `active_skills` 自动放行，直接靠历史 `load_skill` 保留方法论而不重复注入 `system_prompt` |
| `apps/api/app/chat/plan_turn.py` & `apps/api/app/models/schemas.py` | ① `BriefQuestionItem.slot` / `missing_brief_question_items` 强绑定旧 `Brief` 固定槽位；② `merged_brief.asked` 阻断基于新上下文的合法追问；③ `_stamp_turn_metadata` 无条件 `finalize_steps` 将挂起中 `in_progress` 步骤误结为 `done`；④ `already_saved_this_turn` 仅在导出回流时重建 | ① `BriefQuestionItem.slot` / `BriefAnswerItem.slot` 放开为任意合法 `topic_key: str`（缺省自动补 `item_N`），`Option` 支持可选 `value`（如透传真实 `music_id`），保留旧 `Brief` 槽位校验与回填兼容，全面放行无固定枚举自由题；② `_ask_user` 校验通过落库问题行时**单写口原子创建 1 条 `ask_user` 活动行**（`tool_name="ask_user"`、`status="active"`、`call_state="awaiting_user"`、`key="chat.activity.askUser"`、带原 `run_id`）并推送 `row.append`（不走 `ActivityProjector` 杜绝双写）；③ 挂起态与 `answer` 过稿尚有 `pending` 步骤时不把 `in_progress` 强行改为 `done`；④ 任意续跑均从 `opening.intent["editor_commits"]` 重建 `already_saved_this_turn` |
| `apps/api/app/chat/service.py` & `routes.py` & `editor_recovery.py` | ① 挂起时将 `opening.turn_state` 置 `"settled"`、`_sweep_activities` 提前结算活动行；② `_answer_stream` 每次新造 `run_id` 且 `_interim_prose_callback` 归零，必然撕裂工作轨；③ `_continue_chat_answer` 把 `opening.content` 与 `Question:` 文本脏拼接进 `reply`，污染正则且单题自由题 `bail` 不续跑、多题 `bail` 丢附件；④ `recover_interrupted_edits` 未豁免未答 `ask_user`、`stop_turn_at_visible_frontier` 未结算未答 `ask_user` | ① 待答 `ask_user` 保持 `opening.turn_state = "in_flight"`，`_sweep_activities` 跳过 `call_state == "awaiting_user"`，`recover_interrupted_edits` 豁免未答 `ask_user`（与 `media_permission` 同权，防刷新误报中断），`stop_turn_at_visible_frontier` 同步结算未答 `ask_user` 为 `bail("Stopped")` 及活动行 `cancelled`；② `answer_question` 原地更新对应 `ask_user` 活动行为 `completed` + `receipt={"kind": "ask_user", ...}` 并推 `row.update`；③ `_answer_stream` 复用问题行记录的原 `run_id`，续跑同轨时 `_interim_prose_callback` 初始走 `rail_note=True`；④ 单题与多题 `bail`（跳过按推荐）全路径续跑并继承原 `opening` 的 `mentions`/`attachments`；等待期若用户直接在输入框打字回复/改口，平稳结算原挂起 `opening`（旁路插话保留待决卡） |
| `apps/api/app/tools/video/design.py` & `editor_create.py` & `editor_media.py` & `context.py` | `asks_for_export`、`voice_generation_forbidden`、`media_generation_forbidden`、`draft_only_request`、`explicit_design_constraints` 直接正则扫描脏拼接后的 `user_text`（导致问“要不要旁白 / 做多久”反向锁死或旧开场数字覆盖新答案）；`context.py` 用 `item.get("slot")` 做键导致自由题 `slot=None` 碰撞 | ① 全部守卫与约束解析改为只读“干净的原始需求 + 结构化 `working_context.user_decisions` + 用户最新表态”（后决策覆盖先决策），**严禁正则扫描 `Question:` 正文与未选选项描述**；② `context.py` 按 `topic_key` 索引多题答案，杜绝键碰撞 |
| `apps/api/app/agents/tool_loop.py` & `apps/api/app/providers/llm/turn_trace.py` | ① `tool_loop.py` 在 `batched` 模式下跳过同批 `terminal=True` 工具，导致 `[update_steps/update_focus, ask_user]` 被拒多浪费一轮；② Per-Turn Trace 未记录 `mid_run_ask` 挂起/续跑与 `working_context` 字节数 | ① 放行“零副作用遥测工具（`update_focus`/`update_steps`）+ 1 个终结工具（`ask_user`/`answer`）”同批一次执行；② `turn_trace.py` 补充 `mid_run_ask` 挂起/续跑事件与 `working_context` 在 `context_sources` 中的字节数审计 |
| `apps/api/app/prompts/chat/video_editor.j2` | 明文禁止“确认卡后再问第二次”、禁止弹卡前调 `update_steps`、将 `answer` 限制为“仅无法恢复错误才调用” | **保留现有宣传片音画工艺不动**，仅增量升级为**能力边界内 Agentic 协作宪法**：① 由模型自主判断问不问、何时问（信息齐直接做，不做机械固定套路）；② 离散取舍（如查完曲库挑 BGM、多段实拍选片、选帧、方向/语言/时长、成片后模糊修改方案对齐）在能力边界内调 `ask_user`（选项必须来自真实工具结果/可用能力，必给 `recommended_id` 与 `default_path`，纯技术参数禁问）；③ 遇高价值长内容（如完整口播主轴文字稿或重大创作方案）需用户细读把关时，可选在正文呈稿并调用 `answer` 征求批准后再动工 |

### 3.2 统一 `working_context`、Agentic 双原语与修改协同

采用 **0 新 SQL 表、无固定枚举（schema-less）** 的 Conversation 级上下文工程：

1. **持久化载体与并发安全**：状态存入 `Conversation.context["working_context"]`，复用 `conversation_context.py` 的 `Conversation` `FOR UPDATE KEY SHARE` 行锁读写，彻底避免与工具历史 `items` 并发写 JSONB 覆写。**所有投影严格经 `RoundAssembly.context` 后置送入尾段 `*shared`，零污染前缀缓存**。
2. **三项精简字段与优先级纪律**：
   - **`user_decisions`（全周期决策账本，服务同轮续跑与后续所有修改轮）**：每次已作答 `ask_user`（单选/多题/自由输入/跳过按推荐）以自由结构追加 `{question_id, topic_key, question, mode, option_id, label, value, description, at_version, decided_at}`；不仅服务同轮续跑，也在**后续第 2、3 轮修改轮**持续后置投影，防止修改回退；
   - **`active_goal`（目标与交付意图生命周期）**：记录当前顶层请求、`wants_delivery` 与 `delivered` 标记。**对齐最新「导出即自动交付」链路：`export_video` 自动交付成功与 `deliver_video` 均置 `delivered = True`**；且 **`active_goal.wants_delivery` 绝不凌驾于用户最新表态**——若用户中途说“先只改第 3 幕不导出”或“帮我聊聊方案”，当前用户最新语义永远覆盖旧 `active_goal`；仅在 `delivered == False` 且用户回复是对刚呈交方案/脚本的批准或推进时，自动继承交付意图；
   - **`latest_preview`（预览门禁指纹）**：记录最近一次 `preview_range` 的 `{composition_version_id, content_digest, mp4_sha256}`，跨 `ask_user` 挂起或跨轮直接满足 `export_video` 预览门禁；已加载 Skill 复用 `ConversationContext` 历史中的 `load_skill` 记录（经 `active_skills` 列表放行 `_method_visible`），不在 `system_prompt` 重复重注整篇 `SKILL.md`。
3. **双协作原语与续行自由响应策略**：
   - **`ask_user`（轨内挂起轻决策）**：挂起同一工作轨等待用户点选/跳过；用户提交答案续行后，模型完全自主选择**静音直调工具（允许零前置 prose）**、**1 句确认 + 调工具**，或在用户明确取消时**直接正文收尾**（抑制 `bare_production_feedback`）；
   - **`answer`（主动呈稿/汇报交回话筒）**：显式调用 `answer`（如呈交口播主轴稿征求批准）正常结束本轮（`opening.turn_state = "settled"`），与“裸文本漏调工具”清晰区分（后者继续由 `bare_production_feedback` 拉回正轨）。

### 3.3 等待期与回答后的前端无感连续态（Frontend）

核心改造点位于 `apps/web/src/components/chat/timeline/{types,history,activity,project,liveState}.ts`、`ActivityStream.tsx`、`ChatConversation.tsx`、`AgentThread.tsx` 与 `en.ts` / `zh.ts`：

1. **去掉独立 `AnsweredQuestion` 灰气泡，将 `ask_user` 彻底收编进 `WorkSegmentRow` 工具列表**：
   - `mapHistoryRows` 与 `AgentThread`（`handleAnswer` / `decision.committed`）不再生成聊天流内独立的右对齐灰色 `AnsweredQuestion`（`independentKind: "qa"`）气泡；历史存量问答行读容忍自动归入同 turn 的 `ask_user` 活动行；
   - 轨内 `mid_run_ask` 不再在流外吐出切裂工作轨的 `questionEcho` 气泡；
   - 新增 `AskUserReceipt`（`kind: "ask_user"`）、`TOOL_ACTIONS.ask_user`、`PRIMARY_LIVE_TOOLS.add("ask_user")` 与 `AskUserEvidence`：在工具列表内默认紧凑展示 `已向用户确认` + 选择摘要 chip（如所选音乐名），**hover（兼支持 click / focus 无障碍）展开查看完整问答明细**，遵守 Clean 语义 token 与双主题，同步补齐 `en.ts` / `zh.ts` 词条。
2. **等待作答期保持“进行中（ing）”观感且输入框可用**：
   - **`chatBusy` 与工作轨活态严格解耦**：等待用户作答期间 `chatBusy` 保持 `false`（输入框不锁死、刷新后不触发 2.5s 空轮询）；
   - `selectChatLiveState` 识别开放 fold 中处于 `status === "active" && call_state === "awaiting_user"` 的 `ask_user` 行，单独将工作轨维持在 `mode = "live_working"`、`liveWorkFoldKey = fold.rowKey`、`nowRow = askUserActivity`：上方 `StepsPlanCard` 保持展开（当前步骤脉冲 `in_progress`），下方顶栏持续显示 **`正在向用户提问…` + 持续计时**（刷新后沿原时间戳续算，绝不结算成 `Worked for Xs`），输入区上方平滑浮出 `DecisionCard`；
   - `turn.completed` / `answer.completed` 收到待答 `ask_user` 时跳过 `closeWorkSegment` 与 `settleActivities("completed")`；`handleAnswer` 续跑同轨时保留原 open fold 的 `rowKey`（不清空 `currentActivityRowKeysRef`）；
   - 只有整轮真正完成交付/给出最终答复（或显式 Stop / 终态失败）时，整个工作轨才统一结算为单条 `Worked for Xs ›`。
3. **守住既有失败恢复卡折叠与 `confirm_credits` 正交边界**：
   - 修改 `ChatConversation.tsx`、`ActivityStream.tsx` 与 `liveState.ts` 时，**完整保留既有失败恢复卡（`FailureCheckpointCard` `recovered` 折叠 / `isCheckpoint` / `isIsolatedFailure` / `isAssistantOutcome`）去重与折叠行为及全部单测绿灯**；
   - `media_permission` 付费授权卡继续作为独立高醒目确认卡（`ApprovalCard`）呈现报价与积分上限，不合并进 `ask_user` 工具行，二者互不覆盖、互不放行。

---

## 4. 底座 B · 高级剪辑原语（画中画 / 层序 / 关键帧 / 蒙版 / 抠像）与 Skills

按投入产出比与风险拆为 **3 个阶段（Phase B1 → B2 → B3）**，每阶段独立可验收、独立可出 Demo 成片。

### 4.1 Phase B1（优先落地，零新增 AI 推理成本）：画中画、层序、关键帧、蒙版、Clip 通用变速、Top 10 参数化滤镜、视频 Motion Block 与源帧感知

#### A. Schema & 渲染扩展（`apps/api/app/editing/schemas.py` → `packages/video-spec/src/schema.ts` → `packages/video-remotion/src/Video.tsx`）
- **Clip 级通用变速**（挂载于 `Clip`，与 `temporal.py` 现有 `time_map` 数学底座统一；默认 `1.0` 时 `exclude_if` 省略，保证旧版 `content_digest` 零变化）：
  - `playback_rate?: number`（`0.25..4.0`，默认 `1.0`）、`preserve_pitch?: boolean`（默认 `true`，变速不变调）；
  - **统一语义**：
    - `VideoObject` / `AudioObject`：`output_duration = source_duration / playback_rate`；Remotion 视觉走 `<OffthreadVideo playbackRate={...}>`，服务端音频与原声走 FFmpeg `atempo` 链（支持变调开关）；
    - `Animation` / `TextObject` / `ImageObject` / `MotionBlockObject`：沿用既有 `_time_mapped_clip` 按比例缩放 `clip.range`、全部关键帧 `at` 与 `text_part.stagger`，实现视频、音频、动画一套通用变速心智；后续可按同一模型平滑扩展分段速度曲线 `speed_curve`。
- **Top 10 参数化风格滤镜预设层（复用 `visual_presets` 目录表，0 新 SQL 表）**：
  - 复用 `apps/api/app/catalog/` 体系，在 `visual_presets` 新增 `asset_kind = "color_grade"`，接入 Studio `/presets` 浏览页与 Agent 目录检索工具（`search_color_grades` / `get_color_grades`）；
  - 预置 **Top 10 精选调色预设**（`fuji_classic` 富士青绿、`kodak_warm` 柯达暖调、`cinema_teal_orange` 电影青橙、`soft_pastel` 日杂奶油、`editorial_mono` 杂志黑白、`moody_forest` 森系暗调、`clean_studio` 通透影棚、`golden_hour` 黄金时刻、`vintage_vhs` 复古胶片、`cyber_neon` 赛博霓虹）；
  - **可调参数结构**（挂载于 `CompositionSettings.color_grade` 作整片统一调色层，亦可挂于单条 `VideoObject`/`ImageObject` 作局部覆盖；作品仅存展开后的确定性参数，目录元数据不入哈希）：
    `color_grade?: { preset_id?, intensity: 0..1, exposure: -1..1, contrast: -1..1, saturation: -1..1, temperature: -1..1, tint: -1..1, vignette: 0..1, grain: 0..1 }`；
  - **可关键帧化的光学与色彩属性**：在 `AnimatableProperty` 新增 `color_grade.intensity`、`color_grade.saturation`、`filter.motion_blur`（水平/定向动感拉丝模糊，SVG `<feGaussianBlur stdDeviation="x y">`）与 `filter.bloom`（电影高光柔光/丁达尔光晕，SVG `<feColorMatrix>` + `<feGaussianBlur>` + `<feBlend mode="screen">`），全部复用 `animate_object` 驱动（覆盖「城市轻轨聚焦/颜色晕染/丁达尔高光收束」等 3–8s 爆款开场）；
  - `Video.tsx` 统一用确定性 CSS filter + SVG `<filter>` + 按帧号伪随机颗粒渲染，保证预览与导出像素一致。
- **画中画外观与裁切**（挂载于 `VideoObject` & `ImageObject`，全部可选、向后兼容）：
  - `crop?: { x: number, y: number, width: number, height: number }`（0–1 归一化源裁切，支持横转竖局部构图与分屏裁切）；
  - `frame?: { corner_radius: number, border_color?: "#RRGGBB", border_width?: number, shadow?: "none" | "soft" | "elevated" }`。
- **声明式几何蒙版**（挂载于视觉 `Object`，向后兼容）：
  - `mask?: { shape: "rect" | "circle" | "ellipse" | "pill" | "linear_wipe" | "polygon", center: [number, number], size: [number, number], corner_radius?: number, angle_deg?: number, progress?: number, feather_px?: number, invert?: boolean }`；
  - `AnimatableProperty` 新增：`mask.center`、`mask.size`、`mask.progress`、`mask.feather`；
  - `Video.tsx` 统一采用按 `clip_id` 隔离 ID 且 `userSpaceOnUse` 对齐 `layout.width × height` 的 SVG `<mask>` / `<clipPath>`（羽化用 `<feGaussianBlur>`）逐帧求值，保证 Web Player 与 Remotion 导出逐像素一致。
- **`MotionBlockObject` 扩展视频资源挂载 + 瑞士动态网格块（`editorial_grid_frame`）**：
  - 扩展 `motionBlockResourceSchema` 支持 `content_type: "video/mp4" | "video/webm"` 及可选 `source_start_frame` / `source_end_frame` / `muted` / `gain_db` / `playback_rate`，让高级排版动效块也能直接挂载动态实拍视频；
  - 新增原生块 `editorial_grid_frame`（支持 3×3 细线红点动态网格按拍点滑移、底层模糊全屏视频 + 上层清晰网格视口、磨砂半透明条与杂志风大字/注释同步重排），解决纯靠 LLM 手动对齐 10+ 独立元素关键帧必然漂移的问题。

#### B. Native Tools（注册于 `apps/api/app/chat/editor.py` & `turn_tools.py`，全部秒级参数，严禁暴露 `tick`）
1. **升级 `insert_visual`**：
   - 支持图片**与视频**固定快照（`source_id`）；视频支持 `source_start_seconds` / `source_end_seconds`、`muted`、`gain_db`、`playback_rate?`；严格区分静态图（无源窗）与视频（必填源窗）两套校验；
   - `layout_preset`: `fullscreen | pip_top_right | pip_top_left | pip_bottom_right | pip_bottom_left | split_left | split_right | split_top | split_bottom | custom`；
   - 可选 `box: { x, y, width, height }`（归一化 0–1）、`crop`、`corner_radius`、`border_color`、`border_width`、`shadow`、`layer: "above_main" | "below_captions" | "top"`。
2. **新增 `set_layer_order`**：
   - 参数：`clip_id`、`position: "above" | "below" | "to_back" | "below_captions"`、`reference_clip_id?`；
   - 服务端复用已有 `SetTrackOrder` Op（必要时拆轨），默认保护字幕轨不被意外遮挡。
3. **新增 `animate_object`（渐进替代受限的 `set_keyframe`）**：
   - 参数：`clip_id`、`property`（`transform.position` / `transform.scale` / `transform.rotation` / `opacity` / `filter.blur` / `mask.progress` / `mask.center` / `mask.size`）、`mode: "replace" | "upsert" | "clear"`、`keyframes: [{ at_seconds, value, easing: "linear" | "ease_out" | "ease_in_out" | "spring_soft" | "hold" | [x1, y1, x2, y2] }]`；
   - 服务端将片段局部秒数换算为合法整数 tick、把语义 easing 映射为标准 `cubic_bezier`，并在工具说明与回执中明确 `transform.position`（相对静态变换的偏移）与 `scale/rotation/opacity`（绝对值）的语义差异，完整保留同 Clip 其他属性动画。
4. **新增 `set_mask`**：
   - 参数：`clip_id`、`shape`（`rect | circle | ellipse | pill | linear_wipe | none`）、`center?`、`size?`、`corner_radius?`、`angle_deg?`、`feather_px?`、`invert?`、`wipe_in_seconds?`、`wipe_out_seconds?`；
   - 若传 `wipe_in_seconds` / `wipe_out_seconds`，自动编译为标准 `mask.progress` 关键帧，后续可被 `animate_object` 精修。
5. **新增 `set_clip_speed`（Clip 级通用变速）**：
   - 参数：`clip_id`、`playback_rate`（`0.25..4.0`）、`preserve_pitch?: bool`、`ripple?: bool`；
   - 对视频、音频、动画/文字/动效块统一生效，自动校验源素材可用时长边界并同步更新输出时长与关键帧刻度。
6. **新增 `set_color_grade` & 目录查询 `search_color_grades` / `get_color_grades`**：
   - 参数：`scope: "composition" | "clip"`、`clip_id?`、`preset_id?`（从 Top 10 展开基准参数）、`intensity?`、`exposure?`、`contrast?`、`saturation?`、`temperature?`、`tint?`、`vignette?`、`grain?`、`clear?: bool`；
   - 支持“一键套预设 + 任意单维参数微调”，不覆盖未点名字段。
7. **新增 `inspect_source_frames`（源视频关键帧抽帧感知）**：
   - 参数：`source_id`（已上传/准备的视频资产或快照）、`timestamps_seconds?: list[float]`（默认均匀抽 4–6 帧，受有界上限约束）；
   - 返回带归一化坐标参考的真实帧图给多模态模型，使 Agent 在剪辑前就能看清上传视频的构图、主体中心点（如圆形匹配剪辑对齐 `(0.5, 0.5)`）与废镜头位置。

#### C. Phase B1 内置 Skills（`apps/api/app/skills/`）
- **新增 `vlog-editing/SKILL.md`**：定义实拍 Vlog 剪辑方法论（先用 `inspect_source_frames` 看片选段、前 2s 视觉/声音钩子、1.5–3.0s 节奏切镜与适度变速、A-Roll 原声与 B-Roll 空镜交替 + BGM 自动闪避 `-24 ~ -26 dB`、36 条实录 Foley 与 Sound Engine 轻音效贴点、画中画/分屏空间叙事、按用户需求选用调色预设与轻字幕、遇多段实拍选片或音画取舍时使用 Mid-Run `ask_user`）。
- **升级 `talking-head-video/SKILL.md`**：从纯字幕口播升级为「视觉化口播」（ASR 去气口 + 每 4–6s 轻推镜关键帧呼吸感 + 画中画参考图/录屏浮窗 + 蒙版分屏对比 + `karaoke_focus` 逐词高亮）。

---

### 4.2 Phase B2（其中 B2-A 提前至 Stage 2 优先落地）：React / TSX + HTML + SVG 代码画笔 + 静图/定格主体抠像

#### A. 解锁并升级 `remotion-project` 为「零预烘焙 · 单棵 React 树隔离渲染」（Phase B2-A — Stage 2 核心）

普通 Chat 的首幕、插入、参数修订和失败回执均已接入，macOS Seatbelt 与 Linux ARM64 无网 Sidecar 均已实机验证。**架构演进（2026-11-29 拍板，不破不立）**：彻底废除「编辑时逐 Clip 预烘焙中间 H.264 MP4 再喂回 `<OffthreadVideo>`」的双重渲染链路，升级为**编辑态 0.2s 校验（`/component-validate`）+ 预览/导出态单棵 React 树一次隔离渲染**；同时补齐编辑工具的原子替换（`replace_clip_id`）与帧自动对齐，消除修改轮工具摩擦与重复编码损耗。运行配置见 [渲染合同](../RENDERING.md)。

- **产品边界确认**：现阶段右侧工作台只需原生 `<video>` 播放成片 + 现有屏幕框选进 Prompt，无需在浏览器 `@remotion/player` 中执行 AI 生成的 TSX；因此不再为了迁就浏览器播放器而把 AI TSX 提前烘焙成中间 MP4。
- **架构铁律：坚决不把 `remotion-project` 做成「半个 OpenFilm」**：
  - **原生活对象与代码画笔同树合并渲染**：
    1. **原生活对象层**：`TextObject`、`MotionBlockObject`、`VideoObject`、`ImageObject`、`AudioObject` 继续编译为结构化 `video-spec`，普通字幕与常规标题留在原生 `TextObject` 轨；
    2. **代码画笔直入单棵 React 树**：`GeneratorObject(producer="remotion-project")` 在 `apps/api/app/editing/schemas.py` 完整保存不可变 TSX 源码、`props` / `props_schema` 与资源绑定；编译为 `video-spec` 的声明式 `kind: "custom_component"` 节点（**`video-spec` 本身只携带 `program_digest`、`props`、`resources` 与 `background`，不携带原始 TSX 源码**）。预览（`/preview`）与导出（`/prepare-export` / `/render`）由服务端将源码随同 `component_sources` 传入隔离渲染器：宿主先经 `stageVideoSpecSources` 下载好全部远程素材，再由断网沙箱（macOS Seatbelt / Linux 无网 Sidecar / `bwrap`）把原生 Block、字幕、音轨与全部 AI TSX 组件合并进**同一棵 React 树一次渲染成片**；
    3. **直接解锁两项原生收益**：① 零中间 MP4 二次 H.264 压缩与单 Clip 预烘耗时；② 原生支持 `background: "transparent"` 透明前景动效层，直接叠加在实拍视频或网页截图之上，不再需要提前烘焙不透明黑底。
  - **4 条强制工程与创作护栏**（落地于 `insert_visual_component` / `update_visual_component`、`apps/api/app/editing/service.py` 与 `generative-motion/SKILL.md`）：
    1. **活字留原生轨，画笔专攻高表现力图形**：普通字幕、常规角标与常规标题继续留在原生 `TextObject` 轨叠加在代码画笔之上；只有文字与 SVG 遮罩/路径/粒子存在像素级融合时才放进 `remotion-project`。
    2. **文案、字号、品牌色必须参数化进 `props` + `props_schema`**：`update_visual_component` 支持轻量 `props_patch`（无需重写 TSX 源码即可精准改字/改字号/换色，100% 确定性不漂移）。
    3. **按幕/按拍模块化（单 Clip 2–8s），禁止整片单组件**：每个代码画笔 Clip 独立对应 1 个视觉幕或透明前景动效拍，修改局部时仅改该 Clip，周围音轨、字幕与其他幕纹丝不动。
    4. **工具零摩擦原子化（Phase 1）**：`insert_visual_component` 支持 `replace_clip_id`（通过 `UpdateClip` 原地替换主轨现有 Clip，**自动继承原时间窗、所属 `scene_id` 与前后相邻转场**，零裂隙、零掉转场）以及 `items` 批量一次提交多幕；服务端对 `start_seconds`/`end_seconds` 自动对齐到最近整数帧（不再因浮点秒数报 `Choose a duration aligned to a whole number of frames` 拒单）。

- **服务端隔离与校验架构（Phase 2，删除旧单 Clip 预烘焙链路）**：
  1. **编辑态毫秒级校验（`POST /component-validate`）**：`insert_visual_component` / `update_visual_component` / `create_video` 写入版本前调用 `/component-validate`（不启动 Chromium、不渲染 MP4/PNG），在毫秒级完成 Zod 契约、TypeScript AST 安全审计（`policy.ts`）与语法/导入/默认导出检查，错误以 `source_repairable=True` 秒级返回模型修复；彻底删除旧 `/component-bake`、单 Clip 预烘 MP4/PNG 及 TOS manifest 缓存。
  2. **预览/导出态单树隔离渲染（`renderIsolatedVideo`）**：当 `video-spec` 不含 `custom_component` 时走既有高速 `renderVideo` 路径；含任意 `custom_component` 时 fail-closed 要求已验活隔离后端（macOS Seatbelt / Linux 无网 Sidecar / `bwrap`）。宿主先执行 `stageVideoSpecSources`（含 `custom_component.resources`），仅将该次任务引用的已 staging 文件只读暴露给断网沙箱，沙箱内以按 Clip 隔离的 `useVideoConfig()`（返回该 Clip 精确帧数与画幅）和按 Clip 隔离的 `staticFile()` 白名单将全部组件注入 `Video.tsx` 一次渲染完成；运行时渲染异常返回 422 + `source_repairable=True` 供 Agent 精准修复。
  3. **保留并验证完整 HTML / SVG / CSS 表现力与跨平台隔离**：完整保留 `policy.ts` AST 安全审计、跨平台 Chromium 探测、有界并发排队队列与 `docker-compose.component-runner.yml` 无网 Sidecar 隔离；Per-Turn Trace 记录校验与隔离渲染诊断。

#### B. 静图 / 视频定格帧主体抠像
- **新增异步工具 `extract_subject(mode="image" | "freeze_frame")`**（复用既有 `MediaJob` 报价、授权、预占与 Worker fencing 链路）：
  - 输入：`source_id`、`mode`、`at_seconds?`（定格时间点）、`subject_hint?`；
  - 输出：带真实 Alpha 通道的不可变 PNG `SourceSnapshot`（返回 `snapshot_id`、尺寸与实测边界框），复用普通 `ImageObject` 参与叠层与关键帧动画。
- **新增 `layered-compositing/SKILL.md`**：沉淀“定格人物介绍卡（底片 `filter.blur` 关键帧 + 人物透明定格 `transform.scale` 弹入 + 侧边标签滑入 + 快门 Foley）”、“人物定格穿字转场”、“蒙版拉帘对比”等原子组合公式。

---

### 4.3 Phase B3（动态前景合成）：无绿幕视频片段主体抠像（Luma Matte）

- **扩展 `extract_subject(mode="video_clip")`**（严格设单次时长上限与显式报价授权）：
  - Worker 调用视频主体分割模型，对指定源时间窗产出同 fps、同分辨率的 **Luma Matte 黑白遮罩 MP4 `SourceSnapshot`**（规避 WebM Alpha 编解码兼容风险）；
  - `VideoObject` 增加可选 `matte_source_id`，`Video.tsx` 将源视频与 Matte 视频同帧同步渲染进 SVG `<mask>`；
  - 解锁**动态“文字穿人后”**（轨道 0 原片 + 轨道 1 可编辑大号 `TextObject` + 轨道 2 同源带 Matte 前景），后续可继续用自然语言单独修改人后文字内容、颜色或动效。
- 独立验收边界（沿用 `i8.md §4`）：单独核对边缘锯齿/溢色、时序闪烁、编解码耗时、积分计量及失败释放，验收通过后再对外开放。

---

## 5. 前台 C · 首页 Tabs 重构、Vlog 填空 Brief 与标杆 Demo 规划

### 5.1 首页 Tabs 架构（`apps/web/src/components/home/DemoGallery.tsx` & `en.ts` / `zh.ts`）

- **移除独立的「模板 (`templates`)」与旧「口播动效 (`talking-head`)」一级 Tab**；单卡按是否绑定蓝图自动区分两种交互模式（见 §5.2），两种卡片可共存于各内容分类 Tab 下，不再用独立「模板」Tab 割裂分类心智。
- **重构为 5 个一级 Tab**（如初期标杆成片少于 10 条，可先合并「产品与演示」与「观点与讲解」为 4 Tab 避免空架）：

| 一级 Tab (`id`) | 中文 / 英文 | 二级 Sub-tab | 主打场景与高级剪辑力 |
| :--- | :--- | :--- | :--- |
| `discover` | 精选 / Discover | 无 | 9:16 与 16:9 混排各品类最佳样片 |
| `vlog` | Vlog 剪辑 / Vlog | `旅拍与转场`、`日常与分屏`、`探店与人物定格` | 实拍精选 + 蒙版转场 + 多机位画中画 + 定格抠像 + 原声/Foley 混音 |
| `visual-craft` | 创意合成 / Visual Craft | `动态图形与代码艺术`、`人物穿字与分层`、`分屏与匹配快剪` | React / TSX + HTML + SVG 受控组件动态设计（形变/点阵波/3D 丝带）、瑞士动态网格、圆形匹配剪辑与抠像分层 |
| `product-promo` | 产品与演示 / Product & Demo | `官网与品牌大片`、`画中画操作演示`、`新品发布` | 网页直采 + Motion Blocks + 录屏局部放大镜蒙版 + 讲解浮窗 |
| `explainers` | 观点与讲解 / Explainers & Talks | `视觉化口播`、`概念与故事拆解` | 去停顿精剪 + 画中画参考浮窗 + `karaoke_focus` 字幕 + 动态图解 |

> **Landing 同步改版清单（随 Milestone 3 首批真实标杆成片同步落地，不提前画饼）**：
> - **Hero 主标题**：保留「探索剪辑的艺术 / Explore the art of the cut.」不变；
> - **Header `Features` 下拉 4 项（`FeatureList.tsx`）**：将第 3 项「模板一键同款」升级为「多层合成与动态设计」（画中画、蒙版、关键帧、变速与自由图形动画），第 1 项升级为「对话式协作精剪」（呼应 Mid-Run `ask_user`），第 2 项升级为「电影调色与影棚声效」；
> - **首屏 `CreationShowcase` 4 Tabs（`content.ts` + `CreationShowcase.tsx`）**：同步切换为 `Vlog 剪辑`、`创意合成`、`产品与演示`、`观点与讲解`，并将竖屏布局判定由硬编码 `item.id === "talking-head"` 改为按 `item.aspect === "9:16"` 驱动；
> - **底部 `LandingSkills`（`LandingSkills.tsx`）**：大标题升级为「从日常实拍，到每一帧的剪辑艺术。」，同步替换 4 组 3:4 氛围剧照（`vlog-1..4.webp`、`visual-craft-1..4.webp` 等）与对应入口；`CreationStory` 与 `FAQ` 保持结构不变，仅在 FAQ 示例补一句旅拍 Vlog。

### 5.2 Hover 浮层双模式契约：`Use prompt`（开放式）vs `Use template`（模板槽位填充）

首页与画廊的每张 Demo 卡片必须清晰区分**两种完全不同的复用模式**，避免把「自由发挥做一支类似的」与「一模一样换料复刻」混为一谈：

| 模式 | 定位 | 适用卡片 | Hover 按钮 | 点击后的交互行为 | 底层执行路径 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **模式 A · `Use prompt`** | **开放式制作类似的**（保留气质与技法灵感，允许自由增删幕次/改节奏/换素材） | **当前已上架的全部 Demo 均属此类**（无蓝图绑定） | `Use prompt` / `复用提示词`（轻量风味标签置顶） | 将可编辑的 2 行精细化技法 Brief（带 `MentionEditor` 的 `[必填]` / `[optional:选填]` 槽位）填入首页输入框，用户补充素材/主题后发送 | 正常进入导演 Agent 首作闭环，自由编排与精修 |
| **模式 B · `Use template`** | **确定性一模一样换料复刻**（严格保留原片结构、幕数、动效、转场与节拍，只替换内容） | 绑定 `templateReference`（`slot_blueprint_v1` 蓝图）的模板卡 | `Use template` / `套用模板` | **绝不往输入框填入提示词**，而是直接弹出**模板槽位填充弹窗（Slot-Fill Dialog）**，按编号槽位（`[01]..[N]`）引导用户上传图片/视频/Logo 与填写对应文案，一键提交 | 直接调用 `instantiate_skill_blueprint` 按槽位确定性换料成片 |

- **核心原则（针对模式 A）**：高级剪辑技法（瑞士网格、圆形匹配剪辑、日系胶片旅拍等）**不是全局默认值，而是通过精细提示词显式唤起的能力组合**。点 `Use prompt` 时，预填文本既用 `[必填]` 槽降低素材/主题输入门槛，又把关键剪辑技法写得明确、可编辑，用户可原样直发复现相近高度，也可自由删改其中任意技法。
- **Hover 轻量信息**：两种卡片 hover 除自动开声预览与对应操作按钮外，在按钮上方展示 1 行轻量风格标签（如 `9:16 · 胶片旅拍`、`16:9 · 瑞士动态网格`、`9:16 · 圆形匹配转场`；模式 B 可附轻量 `模板` 标识），不遮挡主体画面。
- **精细化技法 Brief 示例（模式 A · `Use prompt`）**（守住 `RECIPES.md` 合同：引导上传实拍素材、不暴露内部工具名或 Skill 词）：
  - **胶片旅拍 Vlog（对标视频 1）**：`把上传的实拍素材剪成一支电影感旅拍 Vlog，主题与片名：[例如：Sojourn in Nagoya / 周末京都]\n剪辑技法与观感（可选）：[optional:开场 2 秒极速闪切配叠层片名；中段用 1 个居中竖屏画中画叠加在动态背景上；按鼓点切镜并穿插局部慢动作；全片统一富士日系胶片调色，高潮做三词踩拍大字与切镜扫风音效]`
  - **瑞士动态网格大片（对标视频 2）**：`用上传的实拍镜头制作一支瑞士极简网格风格短片，关键词与短句：[例如：HORIZON / GULL / QUIET，及对应 2–3 句短诗]\n网格与视觉节奏（可选）：[optional:白底细线红点 3×3 动态网格随鼓点变形缩放视频视口；中段切换为全屏模糊暗底+中央清晰视口与半透明磨砂条，配粗体压缩红字与轻快律动鼓点]`
  - **圆形蒙版相似形匹配剪辑（对标视频 3）**：`把上传的多段带圆形主体的视频剪成高能相似形匹配快剪，画面顺序或主题：[例如：地球仪 → 吉他音孔 → 沸腾圆锅 → 瞳孔]\n转场与音效设计（可选）：[optional:先把每个圆形主体对齐到画面中心，用圆形蒙版缩放关键帧+镜头快推缩放和切点模糊衔接，并在每个切点叠扫风+重击+低音下潜三层音效]`
  - **探店/日常分屏**：`剪一支探店/日常 Vlog，主角是：[店名、好物或这一天的亮点]\n画面与声音（可选）：[optional:保留关键原声，用圆角画中画和双屏对比展示细节，套用暖调胶片滤镜、轻音乐闪避与胶囊字幕]`
  - **定格人物分层**：`把这段实拍剪出定格创意感，主题是：[想突出的人物或瞬间]\n特效偏好（可选）：[optional:关键瞬间定格抠像弹介绍卡（背景渐变虚化+人物微放大弹入+快门声），或大字穿插在人物身后]`
  - **动态设计师 Showreel（对标视频 4，Phase B2）**：`制作一段 15 秒动态图形作品集短片，品牌或核心主张：[例如：MAKE THINGS MOVE. — with intent. / 你的品牌名]\n视觉母题与节奏（可选）：[optional:黑底极简取景框开场闪切暖白纸底，依次演绎黑色多边形顶点形变+紫粉线框残影、高饱和撞色大字逐行遮罩滑入、暗底蓝橙同心点阵波纹扩散、3D 投影多色发光丝带曲线，最后定版品牌 Logo，全程配电子律动鼓点与切点扫风重击音效]`
  - **视觉化口播**：`精剪我的口播/自拍记录，这一期聊：[核心话题或观点]\n包装方式（可选）：[optional:去掉停顿和口癖，加逐词高亮字幕、重点圆角画中画参考图和每 5 秒轻微推镜]`

### 5.3 首批标杆 Demo 成片矩阵（15–25s，前 2s 强钩子，由 Rookie 真实链路产出）

| 样片 | 归属 Tab | 画幅 / 时长 | 验收必秀能力 |
| :--- | :--- | :--- | :--- |
| **1. 胶片旅拍 Vlog（对标视频 1）** | `vlog` | `16:9` 或 `9:16` · ~22s | 开场极速闪切 + 居中竖屏画中画叠动态背景 + `set_clip_speed` 局部慢放 + `fuji_classic` 调色 + 踩拍三词弹字 + Drumprints 鼓点 & 实录 Foley |
| **2. 瑞士动态网格（对标视频 2）** | `visual-craft` | `16:9` · ~18s | 支持视频源的 `editorial_grid_frame` 动效块 + 底层模糊全屏与中央清晰视口切换 + 踩拍网格变形与杂志排版 |
| **3. 圆形蒙版匹配快剪（对标视频 3）** | `visual-craft` | `9:16` · ~6–12s | `inspect_source_frames` 主体居中对齐 + `set_mask(circle)` 与 `mask.size`/`transform.scale`/`filter.blur` 关键帧 + 三层叠轨 SFX（Swoosh + Impact + Sub Drop） |
| **4. 动态设计师 Showreel（对标视频 4）** *(Phase B2)* | `visual-craft` | `16:9` · ~15s | `insert_visual_component`（React/TSX + HTML + SVG 实现多边形形变+线框残影、点阵波纹场、3D 投影发光丝带）+ 原生撞色大字排版 + 品牌定版 + 电子律动 BGM 与切点音效 |
| **5. 咖啡馆探店双屏** | `vlog` | `9:16` · ~20s | A-Roll 原声 + 圆角画中画/双屏对比 + `kodak_warm` 参数化滤镜 + BGM 自动闪避 + `cinema_glass` 胶囊字幕 |
| **6. 人物定格介绍卡** *(Phase B2)* | `visual-craft` | `9:16` · ~16s | `extract_subject(freeze_frame)` 人物抠像定格 + 背景虚化关键帧 + 侧边标签滑入 + 快门 Foley |
| **7. 视觉化口播精剪** | `explainers` | `9:16` · ~20s | ASR 去停顿 + `karaoke_focus` 逐词高亮 + 关键点圆角画中画参考图弹出 + 轻推镜关键帧 |

> **素材与音乐获取及版权边界**：
> - 严禁抓取含版权流行曲或无商用许可的社媒搬运视频；
> - 实拍视频素材来源：团队自拍或经许可核验的免版权公开库（如 Pexels / Pixabay / Coverr，留存每条素材来源 URL 与许可记录）；
> - 配乐来源：优先复用仓库既有策展曲库（Drumprints 4 首按 CC BY 4.0 保留署名 + 已核清许可的 Shotcraft 曲目，避开待复核的 `bgm-tech-house.mp3`）、经核验的 CC0/CC BY 开源配乐，或自研 `generate_music` / Sound Engine v3 + 36 条 CC0 Foley。

---

## 6. 施工顺序与逐阶段验收门禁（按商业交付收益重排）

| 阶段 | 施工内容 | 确定性门禁 | 真实浏览器 & 视听验收 |
| :--- | :--- | :--- | :--- |
| **Stage 1 · 底座 A（基于最新 `main` 新分支：Mid-Run & 修改轮 `ask_user` + `answer` 过稿 + 统一 `working_context`）** | `ask_user` 全量解绑（`prompts.py:351/492/493/497/579`、`plan_turn.py`、`schemas.py`、`video_editor.j2`，对齐 `export_video` 导出即自动交付）+ `Conversation.context["working_context"]`（经行锁持久化 `user_decisions`/`active_goal`/`latest_preview` 且仅走后置 `RoundAssembly.context` 守住 ~93% Prompt Cache；`active_goal` 服从最新用户语义；`user_decisions` 覆盖后续所有修改轮；`export_video` 与 `deliver_video` 均置 `delivered=True`）+ `conversation_context.py` 按 `call_id` 恢复同 `turn_id` 历史与放通 `load_skill` + 消灭正则扫 `Question:` 脏拼接与 `bail` 全路径续跑 + `tool_loop.py` 放行遥测+终结同批 + `ask_user` 单写口活动行/刷新豁免/Stop 结算/同 `run_id` 续跑 + 前端去独立 `AnsweredQuestion` 灰气泡改为 `WorkSegmentRow` 工具行 hover/点击展开、等待期 `chatBusy=false` 保持 `正在向用户提问…` ing 态与 `StepsPlanCard` 展开并守住失败恢复卡折叠 + `turn_trace.py` 埋点 + `confirm_credits` 正交回归 | `make test-fast`、`make test-chat`、`make test-web`（含失败恢复卡折叠单测与 EN↔ZH parity）、`make test-e2e` | Chrome 实测：① 多步执行中途（如查完曲库选 BGM）与成片后模糊修改轮均可弹出自由卡，顶栏保持 `正在向用户提问…` ing 态不出现 `Worked for Xs` 且输入框可用；② 刷新页面挂起态与步骤不丢且无误报中断；③ 回答后无独立 QA 灰气泡、问答藏在 tool call 内 hover/点击可见，后续真正用所选 `music_id` 成片且第 2/3 轮修改仍记住已拍板决定；④ 呈交口播稿 `answer` 过稿后用户批准无缝制作交付；⑤ Prompt Cache 命中率无回退、`confirm_credits` 与 `ask_user` 严格正交 |
| **Stage 2 · 底座 B2-A（React/TSX + HTML + SVG 代码画笔 · 零预烘焙单树隔离渲染）** | 废除单 Clip 预烘中间 MP4，升级为编辑态毫秒级 `/component-validate` + 预览/导出态单棵 React 树隔离渲染（macOS Seatbelt / Linux 无网 Sidecar / `bwrap`，支持 `background: "transparent"` 透明叠层）+ `insert_visual_component` 原子 `replace_clip_id`（保留相邻转场）/ 帧自动对齐 / `items` 批量写入 + `update_visual_component(props_patch=...)` + `generative-motion/SKILL.md` + Per-Turn Trace 诊断。**完成 Stage 1 + Stage 2 即达到可直接给领导演示的视觉跃升交付点** | `make test-fast`、`make test-render`、`make test-web`、`make test-chat`（含 AST 安全审计、毫秒校验、单树隔离渲染、按 Clip 隔离 `useVideoConfig`/`staticFile`、透明叠层、`replace_clip_id` 保留转场、帧自动对齐与 `props_patch` 回归） | ① 真实跑出 15 秒 React/SVG 动态设计师 Showreel 及带定制粒子/透明叠层/微交互幕的商业官网宣传片，修改轮全流程耗时控制在 2–4 分钟内；② 验证 `replace_clip_id` 原地升级不掉转场、`update_visual_component(props_patch=...)` 精准微调不漂移；③ 验证原生 `TextObject` 字幕与代码画笔同树一次渲染无二次压缩 |
| **Stage 3A · 底座 B1（Vlog 高级剪辑原语）** | `playback_rate`/`color_grade`（Top 10 目录 + 参数微调）/`crop`/`frame`/`mask` Schema + `Video.tsx` 渲染 + `MotionBlockObject` 视频源挂载与 `editorial_grid_frame` + `insert_visual` 视频 PiP + `set_layer_order` + `animate_object` + `set_mask` + `set_clip_speed` + `set_color_grade` + `inspect_source_frames` + `vlog-editing` & 升级 `talking-head-video` Skills | `make test-all`（含 Py↔TS Zod/动画/蒙版/滤镜/变速 parity 与旧 digest 零漂移） | 真实上传实拍素材走 `/api/v1/chat`，分别跑通：① 胶片旅拍 Vlog（居中画中画 + 局部变速 + `fuji_classic` 微调）；② 瑞士动态网格视频块；③ 圆形蒙版相似形匹配快剪；验证 Web Player 与 1080p MP4 逐帧对齐及单对象续改 |
| **Stage 3B · 底座 B2-B → B3 & 前台 C（抠像与首页重构）** | **B2-B**：`extract_subject(image \| freeze_frame)` + `layered-compositing` Skill；**B3**：独立启动 `extract_subject(video_clip)` Luma Matte 管线与边缘/时序/成本专项验收；**前台 C**：隐藏「模板」Tab，重构 `DemoGallery.tsx` 与 Landing，上架首批真实标杆成片 | `make test-api`、`make test-web`（含 EN↔ZH 键与槽位 parity）、`make test-e2e` | ① 核对定格/视频抠像在 Web Player 与 1080p MP4 中的透明边缘、文字穿人后可二次改字及积分台账；② Chrome 实测桌面/手机、中英、明暗、reduced-motion 下的混画幅播放与填空 Brief |
