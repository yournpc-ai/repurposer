# Agent Editor 执行架构

> **现行法（2026-12-07）** · 本文聚焦 Agent 能力矩阵、五面一体工具架构、双主时钟创作管线与系统提示词契约。完整的 **Turn / Chat / Tool Loop 状态机流程图、DB `Message.intent` 数据结构及前端折叠防回归红线** 见 [Chat、Turn 与 Tool Loop 架构](CHAT_ARCHITECTURE.md)。

用户的当前要求保存在项目会话的 opening 消息。Agent 通过原生工具读取素材与作品、修改时间线、查看预览、生成素材及交付。实际注册与调度见 `app/chat/turn_tools.py`、`app/chat/editor.py`、`app/chat/plan_turn.py` 与 `app/agents/tool_loop.py`。

## 1. 原生工具能力矩阵

| 操作 | 写入或读取 | 恢复身份 |
| --- | --- | --- |
| 首稿与即时剪辑 | 新建工程即有空时间线，全部素材获取工具只进上下文，剪辑经扁平化 `TrackEdit`（单条或 `items[1..64]` 批量原子写入，含 `trim_clip` 批量裁切/延长，并返回 `created_clips` 句柄；`remove_clip` 明确保留项目资产与快照）直接铺轨；主轨具备 ±2 帧磁性吸附防误裂轨 | project、CompositionVersion、固定素材 |
| 高级剪辑与合成 | `insert_visual` / `update_visual`（画中画、分屏、裁剪、圆角/描边/阴影、`blend_mode`、`x/y/scale/rotation`、`flip_x/y`、声画交错 J/L-Cut `audio_lead_seconds`/`audio_trail_seconds`，插入时支持内联 `mask`/`motion_preset`/`color_grade`）、`set_layer_order`、`set_mask`（6 种几何蒙版 + 自动拉帘关键帧 + 跨层 AE Track Matte `shape="matte"`/`matte_clip_id`/`matte_mode`）、`animate_object`（动效预设或全属性关键帧含 `text.*`/`path.reveal`/`color_grade.*`/`mask.*`/`audio.gain`）、`set_clip_speed`（匀速 `0.25..4.0`、速度曲线预设或自定义 `curve` + FFmpeg `atempo` 保调）、`set_color_grade`（Top 10 电影调色 + Resolve 光学 `s_curve`/`shadows_tint`/`highlights_tint`/`halation`/`chromatic_aberration`，对任意 Clip 或整片生效）、`insert_adjustment`（跨镜头调整层 + 羽化 `mask` 即 Power Window）、`set_transition`（13 组黄金转场含 `luma_fade` 与定向动态模糊甩镜/穿镜，实拍边界自动 edge-clamp 补余量）、`insert_scene_program`（支持场景级与 `as_clip=true` 一等 `ProgramObject` 片段，可选 `label` 供分幕可读标题，传 `clip_id` 或同 `layer` + ±2 帧对齐窗口即原位热更新并保活转场，入轨即 3 帧 VM 冒烟审计）、`inspect_source_frames` | 原生调用、版本、结果回执 |
| 选曲与选音色协同 | `search_music` / `search_voices` 查库后统一经 `ask_user` 选项附带 `audio_ref: {kind, id}`，由服务端鉴权注水 `audio: {url, duration_seconds}` 在 `QuestionDock` 内联试听拍板，选中 ID 直接交给 `insert_audio` / `generate_voice` | 选项音频引用、消息与回执 |
| 参考片与视觉空镜 | `probe_reference_video` 读取当前项目视频快照，返回节奏、采样构成、音轨与补料边界及一张联系表；`search_stock_media` 记录候选，`import_stock_media` 根据候选固定真实字节。Pexels 使用自身许可并需密钥，Commons 与 Internet Archive 仅接受可验证的 CC0、公版或 CC-BY | 快照、候选集与成员、许可、署名、SHA-256 |
| 预览与全片审片 | `preview` 默认渲染整片轻量 MP4 视频流（≤60s / ≤12MB，超限平滑回退标时联系表）交由主模型从头到尾亲自审片（已彻底移除独立 `video_reviewer` 子模型），同步返回 100% 确定性的 `layout_checks`、`audio_windows` 响度与 `masking_warnings`、`diagnostics`（转场数/音效数/光学调色/调整层/蒙版统计）；遇未就绪媒体返回 `pending_media` 并精确点名阻塞窗口的 `clip_id[kind]` | 版本、范围、视频/画面摘要 |
| 成片逐帧对比 | `compare_video_frames` 对两个已交付 Output 的对应时刻，或同片两个时刻，按请求顺序并排抽帧。工具逐侧核验 owner、项目和钉版，由 v5 解码与 Contact Sheet 共用的无裁切单元生成带时间和身份标牌的 JPEG，静默返回实际画面 | 两侧 Output、版本、实际帧时间、页摘要 |
| 图片、旁白、音乐 | `MediaJob` 复用媒体领域实现，固定 `SourceSnapshot`，结算已有钱包 | 项目、opening、call、Job、claim_token |
| 音效合成 | `insert_sfx` 经 `apps/render` 调 `@rookie/sound-engine` v3（24 类 80 配方）零积分确定性合成 48 kHz 立体声 WAV，固定为 `SourceSnapshot`；已有作品时支持传 `place_at_seconds` / `align_peak_at_seconds` / `gain_db` 原子一步落轨至 `effect` 音频轨 | owner、project、spec_sha256、wav_digest、可选版本回执 |
| 工程设置 | `configure_timeline` 经 `apply_composition_edits` 原子保存名称、画幅、帧率、画布底色、风格与新字幕的默认预设和字体。可选择将配色应用于已有派生字幕 | 原生调用、版本、风格回执。属性已满足时返回 `unchanged` 并沿用当前版本 |
| 文字与字幕增改 | `insert_text`（直写花字/角标/双语字幕，传 `spans` 可省 `text`，完整开放 `weight`/`letter_spacing`/`line_height`/`text_transform`/`background_radius`/`background_padding` 等，或由已对齐音频/ASR 派生字幕轨）与 `edit_text`（按 `clip`/`clips`/`scenes`/`track`/`all_derived_captions` 原子编辑文案、安全区位置与预设，含 `karaoke_focus` 逐词动画自动重建与 `independent` 字幕保护） | 原生调用、版本、文字回执 |
| 模板固化与换料 | `POST /api/v1/skills/templatize` 审核、脱敏并保存通用模板。首页按编号替换图片、视频与文本，提交后得到可编辑版本。 | SkillVersion、资产摘要、CompositionVersion |
| 正式导出与自动交付 | `ExportJob` 锁定版本，上传后用实物探针和确定性视听检查核验同一份 MP4。通过后提交 Output 并结算，Chat 依回执自动附卡。硬缺陷拦在成功结算前，原回执记录原因与关键帧，释放全部预占。修复后的付费重导需重新授权。历史成片可用 `review_video` 定向审阅 | 原 opening、版本、ExportJob、实际字节摘要、回执与费用流水 |

---

## 2. 模型推理分档、四层风格解耦与双主时钟管线

- **模型推理分档与 Composer 实时切换（`app/providers/llm/base.py`、`minimax.py`、`ReasoningEffortPill.tsx`）**：
  - 视频编辑/导演轮默认开启 `thinking={"type": "adaptive"}`、`reasoning_effort="xhigh"`、`reasoning_split=True`；
  - Home 与 Chat 输入框均提供 Affect UI 风格的思考深度胶囊（`low` / `medium` / `high` / `xhigh` / `max`，默认 `xhigh`），通过 `ChatRequest.reasoning_effort` / `AnswerRequest.reasoning_effort` 透传并在服务层由 `contextvars`（`bind_reasoning_effort`）按轮生效（0 新 SQL 列）；
  - 轻量路由、`app/chat/warmup.py` 启动预热与尚未落稿的准备阶段收尾保持 `thinking=False`（`reasoning_effort="low"`）。
- **风格与导演分工**。Reference Probe 提供带时点的证据。有实质分叉时一轮确认 1–3 项，随后冻结轻量导演总账本。Style v2 的 `auto`（Auto）与 `custom`（Add style）描述调色、字体、光照、运动曲线和参考素材；镜头、词尺、音轨与切点独立编排。作品中的 `settings.style` 可单独指定画布色、强调色、明暗与底纹。自定风格从中性基线展开，画布与卡片上的正文、次级文字和强调文字均达到 4.5∶1 对比度。
- **后台工艺索引**。每轮的 `available_skills` 供 Agent 静默按需 `load_skill`。Agent 依据用户描述、素材和参考片决定美学，在回复中用效果和剪辑动作说明选择。品牌片从无旁白产品特写入场，发布片按音乐重拍剪蒙版和变速，字效片按词界驱动可编辑的字。生成动效用可寻帧的受控代码组织几何、相机与粒子。知识讲解让一句话跨图解与证据，Vlog 用现场声做 J/L-Cut，口播按实拍 ASR 剪停顿、用空镜盖住切口。缺素材时按许可固定 B-roll，局部精修依预览和已交付版本的同帧对比作判断。
- **双主时钟（Beat Sheet）核心骨架（跨一切风格生效）**：
  - 无论选哪种视觉风格，高级剪辑成片的底层骨架必须严格服从二选一主时钟：
    1. **旁白驱动型（产品宣传 / 知识讲解 / 口播）**：先定通顺完整的口播文稿并经 `generate_voice` 录制、对齐，再由 `insert_audio` 放置旁白，以实测词轨与自然气口定切点，完整语句可跨镜头连读；
    2. **节拍/音乐驱动型（无旁白快剪 / 悬念预告 / 动态文字）**：先锁定配乐与关键节拍锚点（Beat Grid），画面切点与动效卡准音乐强拍，绝不强行注入旁白。
  - 导演按节奏轴组织原生文字、蒙版、调整层、变速、调色、关键帧与 HTML/SVG/Canvas2D/WebGL `SceneProgram`（含一等 `ProgramObject` 片段），全部运行在统一确定性 HTML 运行时与 `@rookie/motion-math` 原语上。人声、音乐、音效与拟音的四总线迁移及生产验收见[引擎与创作规划](tasks/nextgen-video-engine-and-creation-plan.md)。

---

## 3. 提示词组织、过程说明与本地取证 Trace

- **视频编辑系统提示词（`apps/api/app/prompts/chat/video_editor.j2`）**：`assemble_video_round` 复用 `_identity_menu.j2`、`_interaction_constitution.j2`、`_pending_question.j2` 与 `_markdown_speech.j2`，只承载剪辑美学、通用多源开场与导演三支柱提问、面向任意 `Clip` 的正交组合原语与制片红线；工具 Schema 经 `compact_json_schema()` 去冗压缩后直传模型（移除 `title`/`anyOf-null` 噪声）。动态尾部投影 `director_ledger`、`current_roadmap`、限长 12 条的紧凑 `already_saved_this_turn` 与面向全球的通用 `reply_language_rule`（严格跟随用户当前消息语种，无语种硬编码），并对旧失败工具与被覆盖的程序源码做 `observation_tail` 压缩；工具与系统前缀在本轮迭代保持字节一致。
- 过程说明可选，每条至多 50 字且单行。RoundSpeech 按工具名首包或正文结构确定归属，在输出前保护跨包标识符和工作台链接。
- 长制作自主决定是否建立 Steps。默认 ask_user 收尾交权，inline 问题与付费确认在原轮续行。
- 工具参数通过 `app/agents/arguments.py` 的 Schema 校验与审计。对外参数明细由 `project_tool_detail` 投影。
- **多会话、上下文压缩与工作台投影**：
  - 同一 `Project` 支持多条独立 `Conversation`（`/projects/$id?c=<conversationId>`），支持 `POST /api/v1/chat/conversations/{id}/compact` 上下文压缩与 `message_feedback` 评估快照；
  - `GET /api/v1/projects/{id}/workbench` 聚合草稿版本、成片 `Output`、项目 `Asset`、活跃后台任务与通用模板；
  - Home 与 Chat 共用紧凑 `AssetChips`；分镜草稿卡与产物工作台去除空间方位词（兼容移动端）；右侧已彻底合并为单一「视频详情（审片与指改台）」视图（无独立分镜表 Tab）：成片与草稿播放器下方直接联动展示多轨分幕（`scenes.py` 主轨优先 + 空档补位，`storyboard.py` 投影 `ProgramObject` 标签、屏幕字、画面构成、白闪/转场、音效与顶部配乐摘要），支持点击原地跳帧、一键引用该幕修改、画内框选区域、复制脚本与下载 MP4（有旁白时支持分幕/逐字稿切换）；交付收尾统一只给单入口 `[视频详情](#workbench:output/<output_id>)`；`MessageActionBar` 仅展示在已完成且打字结束的 final 回复底部。
- **本地全链路 Trace（`LLM_TRACE_PATH`）与延迟归因铁律**：
  - 本地开发设置 `LLM_TRACE_PATH` 后，完整 Provider 交换写入配置 JSONL，同级 `turns/<conversation_id>/<turn_id>.jsonl` 与 `<turn_id>.summary.md` 按轮记录模板来源、上下文字节、缓存命中与工具回执（生产环境保持留空）；
  - **性能归因铁律（严格隔离模型思考耗时）**：审校 Trace 与优化系统性能时，**绝不可把上游 LLM 推理/思考时间计入我们的系统延迟**，严禁为了压低总墙钟时间而降低 `MINIMAX_REASONING_EFFORT` 或以硬性轮次上限逼迫模型草率交稿。工程团队只对**非模型耗时**（工具执行、网页采集、渲染、预览、导出、IO）与**因工具/代码缺陷引发的无效轮次**（如叠轨删轨、代理 Fake-IP 误杀、隐形子模型调用）负责；
  - 可用 `python scripts/clean_local_logs.py --yes` 一键清理本地 trace 并原地截断 `/tmp/rep-*.log`。

---

## 4. 后台 Worker 与边界

- 费用批准、Stop、租约与原 opening 续行仲裁由服务端执行；后台 Worker（`python -m app.worker`）分别认领素材处理、旁白对齐、`MediaJob`、`ExportJob`、社交发布及支付告警。
- 模型边界位于 `app/providers/llm`；编辑器产品合同与阶段验收见 [主合同](tasks/new-agent.md)，完整 Turn/UI 状态机与防回归契约见 [Chat 架构](CHAT_ARCHITECTURE.md)。
