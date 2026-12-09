# Agent Editor 执行架构

> **现行法（2026-12-10）** · 本文聚焦 Agent 能力矩阵、五面一体工具架构、单源 Skill 注册表、双主时钟创作管线与系统提示词契约。完整的 **Turn / Chat / Tool Loop 状态机流程图、DB `Message.intent` 数据结构及前端折叠防回归红线** 见 [Chat、Turn 与 Tool Loop 架构](CHAT_ARCHITECTURE.md)。

用户的当前要求保存在项目会话的 opening 消息。Agent 通过原生工具读取素材与作品、修改时间线、查看预览、生成素材及交付。实际注册与调度见 `app/chat/turn_tools.py`、`app/chat/editor.py`、`app/chat/plan_turn.py` 与 `app/agents/tool_loop.py`。

## 1. 原生工具能力矩阵

| 操作 | 写入或读取 | 恢复身份 |
| --- | --- | --- |
| 首稿与即时剪辑 | 新建工程即有空时间线，全部素材获取工具只进上下文，剪辑经扁平化 `TrackEdit`（单条或 `items[1..64]` 批量原子写入，含 `trim_clip` 批量裁切/延长，并返回 `created_clips` 句柄；`remove_clip` 明确保留项目资产与快照）直接铺轨；主轨具备 ±2 帧磁性吸附防误裂轨 | project、CompositionVersion、固定素材 |
| 高级剪辑与合成 | `insert_visual` / `update_visual`（画中画、分屏、裁剪、圆角/描边/阴影、`blend_mode`、`x/y/scale/rotation`、`flip_x/y`、3D 四角透视贴屏 `corner_pin`、声画交错 J/L-Cut `audio_lead_seconds`/`audio_trail_seconds`、单层 `post_process_bypass`，插入时支持内联 `mask`/`motion_preset`/`color_grade`）、`insert_burst_montage`（按帧步进/子拍/重拍展开高频脉冲蒙太奇，支持静态图与 `strobe_every`/`strobe_fx`）、`set_visual_fx`（`invert`/`thermal`/`posterize`/`hue_rotate`/`fisheye`/`chroma_key`/`luma_key`/`mirror_tile`/`motion_blur` 与 `fx.*` 关键帧脉冲）、`extract_frame`（视频单帧定格）、`extract_subject`（端侧零积分透明前景，MODNet 人像 + IS-Net 通用非人像抠物 `subject_mode="auto"|"portrait"|"object"`、纯色剪影 `output_style="silhouette"`/`outline_px`、`subject_bbox` 与 `tight_crop`）、`track_motion`（本地 OpenCV 前后向 PyrLK 单点跟踪与 RANSAC 平面四角跟踪，直接导出 `transform.position` 或 `transform.corner_tl..bl` 关键帧）、`search_stickers`（独立创意插画与手绘涂鸦贴纸检索及透明 PNG 导入，附带编号接触表与可选白边描边，与 UI 图标分家）、`set_layer_order`、`set_mask`（几何蒙版 + `stepped_blinds`/`diagonal_wipe`/`iris_circle`/`inset_pill`/`polygon` 含 `to_points` 形变 + 自动拉帘关键帧 + 跨层 AE Track Matte `shape="matte"`/`matte_clip_id`/`matte_mode`）、`animate_object`（动效预设或全属性关键帧，自动兼容数字字符串标量，含 `text.*`/`path.reveal`/`color_grade.*`/`fx.*`/`mask.*`/`transform.corner_tl..bl`/`audio.gain`）、`set_clip_speed`（匀速 `0.25..4.0`、`reverse=true` 倒放、速度曲线预设或非单调自定义 `curve` + FFmpeg `atempo` 保调）、`set_color_grade`（纯色彩 LUT / 曝光 / 反差 / 饱和度 / 色温 / 色调 / `s_curve` / 三路分离色调，对任意 Clip 或整片生效）、`set_post_process`（全片正交相机光学与物理介质栈：`bloom`/`anamorphic_streak`/`halation`/`chromatic_aberration`/`grain`/`vignette`/`surface_texture`/`caption_scope`，与 `set_color_grade` 互不覆盖）、`insert_adjustment`（跨镜头调整层 + 羽化 `mask` 即 Power Window）、`set_transition`（13 组黄金转场含 `luma_fade` 与定向动态模糊甩镜/穿镜，实拍边界自动 edge-clamp 补余量）、`insert_scene_program`（支持场景级与 `as_clip=true` 一等 `ProgramObject` 片段，全量 `d3`/`rough`/`motionMath`/`THREE` 可用，支持 `return "<svg>..."` 直接挂载与 CSS `@keyframes` 跟随 `localFrame` 推进，传 `clip_id` 或同 `layer` + ±2 帧对齐窗口原位热更新并保活转场，入轨即 3 帧 VM 冒烟与中点空渲染审计）、`inspect_source_frames` | 原生调用、版本、结果回执 |
| 选曲与选音色协同 | `search_music` / `search_voices` 查库后统一经 `ask_user` 选项附带 `audio_ref: {kind, id}`，由服务端鉴权注水 `audio: {url, duration_seconds}` 在 `QuestionDock` 内联试听拍板，选中 ID 直接交给 `insert_audio` / `generate_voice` | 选项音频引用、消息与回执 |
| 参考片与视觉空镜 | `probe_reference_video` 读取当前项目视频快照，返回节奏、采样构成、音轨与补料边界及一张联系表；`search_stock_media` 支持按需传入 `query`、`media_type` 与 `orientation`（`landscape`/`portrait`/`square`），免 Key 优先检索 Wikimedia 归档的 Unsplash CC0 实拍摄影（兼容 `/deed.en` 与 `thumb.wikimedia.org` 限宽缩略图、按画幅与 `>=900×600` 清晰度过滤，并支持 Pexels 与 Internet Archive），并发生成带 `#0..#7` 编号的多模态视觉接触表随 `ToolObservation.images` 返回供模型看图精选；`import_stock_media` 校验许可与真实字节后落盘为项目级 `Asset` 与 `SourceSnapshot` 并自动进入后续轮次全局 `project_context` | 快照、候选集与成员、视觉接触表、许可、署名、SHA-256 |
| 预览与独立导演审片 | `preview` 负责快速渲染整片预览并同步返回 100% 确定性的宏观诊断（`layout_checks`、`av_sync_deltas`、`audio_windows`、`pacing_by_window`、`opening_music_energy`、`max_repeated_text_template_run`、`fx_visibility`、`advanced_primitives_used`、`portrait_cover_crops`、`track_anchor_drift`、`partial_occlusion`），并缓存同版本预览帧供复审复用；统一一等工具 **`review_video`** 负责独立冷眼导演审片（省略 `output_id` 审当前导出前草稿，传入 `output_id` 审已交付成片），注入整段会话用户原始需求与 Q&A 拍板档案、项目原始素材底牌与使用清单、实测诊断及审片轮次 `review_round`（`low` 推理档位、防降采样误报与最多 1 轮精修 + 1 轮复核收敛纪律），返回 `verdict`（`ready`/`needs_polish`/`blocked`）、`hard_defects` 与 `director_upgrades`，前端仅在工具链/状态行展示无独立审片回执卡 | 版本/Output、预览摘要、独立审片报告 |
| 成片逐帧对比 | `compare_video_frames` 对两个已交付 Output 的对应时刻，或同片两个时刻，按请求顺序并排抽帧。工具逐侧核验 owner、项目和钉版，由 v5 解码与 Contact Sheet 共用的无裁切单元生成带时间和身份标牌的 JPEG，静默返回实际画面 | 两侧 Output、版本、实际帧时间、页摘要 |
| 图片、旁白、音乐 | `MediaJob` 复用媒体领域实现，固定 `SourceSnapshot`，结算已有钱包 | 项目、opening、call、Job、claim_token |
| 音效合成 | `insert_sfx` 经 `apps/render` 调 `@rookie/sound-engine` v3（24 类 80 配方）零积分确定性合成 48 kHz 立体声 WAV，固定为 `SourceSnapshot`；已有作品时支持传 `place_at_seconds` / `align_peak_at_seconds` / `gain_db` 原子一步落轨至 `effect` 音频轨 | owner、project、spec_sha256、wav_digest、可选版本回执 |
| 工程设置 | `configure_timeline` 经 `apply_composition_edits` 原子保存名称、画幅、帧率、画布底色、风格与新字幕的默认预设和字体。可选择将配色应用于已有派生字幕 | 原生调用、版本、风格回执。属性已满足时返回 `unchanged` 并沿用当前版本 |
| 文字与字幕增改 | `insert_text`（直写花字/角标/双语字幕，传 `spans` 可省 `text`，完整开放 `weight`/`letter_spacing`/`line_height`/`text_transform`/`background_radius`/`background_padding` 等，或由已对齐音频/ASR 派生字幕轨）与 `edit_text`（按 `clip`/`clips`/`scenes`/`track`/`all_derived_captions` 原子编辑文案、安全区位置与预设，含 `karaoke_focus` 逐词动画自动重建与 `independent` 字幕保护） | 原生调用、版本、文字回执 |
| 模板固化与一键套版 | 一等 **`CompositionTemplate`**（`composition_templates` 表 + `/api/v1/templates` + `showcase_demos.template_id` 外键，与 `SkillVersion` 彻底解耦）保存单源脱敏 `template_composition`、审核白名单资产（含 Wave B 公开贴纸留用、`ProgramObject` 内联资产重写与 SHA-256、`AdjustmentObject` 放行）、跨页关联 `source_group`、按画页分组的 `pages` 语义摘要与可选公开示例文案 `sample_text`；项目绑定 `template_id` 后，原生写入工具 **`instantiate_template`** 并发拉取母版资产并在一击内克隆时间线、按 `source_group` / `slot_code` 批量换料、改字与可选 `font_family` 覆盖，随后直接走 `preview()` → `review_video()` → `export_video()` 一气成片（遗留 `POST /api/v1/skills/templatize` 仅作历史 SkillVersion 兼容保留） | CompositionTemplate、资产摘要、CompositionVersion |
| 正式导出与自动交付 | `ExportJob` 锁定版本，上传后用实物探针和确定性视听检查核验同一份 MP4（含每 ~0.5s 全片扫描拦截 ≥2.0s 黑屏空洞 `VIDEO_BLACK_GAP`）。通过后提交 Output 并结算，Chat 依回执自动附卡。硬缺陷拦在成功结算前，原回执记录原因与关键帧，释放全部预占。修复后的付费重导需重新授权。已交付成片可用 `review_video(output_id=...)` 定向复审 | 原 opening、版本、ExportJob、实际字节摘要、回执与费用流水 |

---

## 2. 模型推理分档、四层风格解耦与双主时钟管线

- **模型推理分档与 Composer 实时切换（`app/providers/llm/base.py`、`minimax.py`、`ReasoningEffortPill.tsx`）**：
  - 视频编辑/导演轮默认开启 `thinking={"type": "adaptive"}`、`reasoning_effort="xhigh"`、`reasoning_split=True`；
  - Home 与 Chat 输入框均提供 Affect UI 风格的思考深度胶囊（`low` / `medium` / `high` / `xhigh` / `max`，默认 `xhigh`），通过 `ChatRequest.reasoning_effort` / `AnswerRequest.reasoning_effort` 透传并在服务层由 `contextvars`（`bind_reasoning_effort`）按轮生效（0 新 SQL 列）；
  - 轻量路由、`app/chat/warmup.py` 启动预热与尚未落稿的准备阶段收尾保持 `thinking=False`（`reasoning_effort="low"`）。
- **风格与导演分工**。Reference Probe 提供带时点的证据。有实质分叉时一轮确认 1–3 项，随后冻结轻量导演总账本。Style v2 的 `auto`（Auto）与 `custom`（Add style）描述调色、字体、光照、运动曲线和参考素材；镜头、词尺、音轨与切点独立编排。作品中的 `settings.style` 可单独指定画布色、强调色、明暗与底纹。自定风格从中性基线展开，画布与卡片上的正文、次级文字和强调文字均达到 4.5∶1 对比度。
- **单源 Skill 注册表与后台工艺索引（`apps/api/app/skills/__init__.py`、`resolution.py`、`video_turn_seats.py`）**：
  - 所有内置 Skill 以 `apps/api/app/skills/<skill-id>/SKILL.md` 为唯一事实源：YAML frontmatter 的 `metadata` 声明 `version`、`visibility`（`internal` 仅注入模型 `available_skills` 表按需静默 `load_skill`、不露给前端选择器；`public` 同时进前端选择器；`explicit_only` 仅显式选中触发）及可选 `capabilities`；`resolution.py` 启动时自动从 `SKILL_REGISTRY` 发现（旧字典仅作向后兼容 fallback），用户自定义方法查询上限独立于内置 Skill 总数。
  - 每轮 `available_skills` 自动投影各 Skill `description` 前 180 字供模型静默按需 `load_skill`（含 `data-visualization-craft`、`kinetic-typography-craft`、`feed-and-talking-head-craft`、`montage-and-compositing-craft` 等 `internal` 后台工艺参考包，以及 `christmas-cinema` `v5.0.0` 等 `public` 场景导演 Skill）。面向用户严禁暴露内部 skill 名称或英文工艺 slug，只描述成片效果与剪辑动作。
- **双主时钟（Beat Sheet）核心骨架（跨一切风格生效）**：
  - 无论选哪种视觉风格，高级剪辑成片的底层骨架必须严格服从二选一主时钟：
    1. **旁白驱动型（产品宣传 / 知识讲解 / 口播）**：先定通顺完整的口播文稿并经 `generate_voice` 录制、对齐，再由 `insert_audio` 放置旁白，以实测词轨与自然气口定切点，完整语句可跨镜头连读；
    2. **节拍/音乐驱动型（无旁白快剪 / 悬念预告 / 动态文字）**：先锁定配乐与关键节拍锚点（Beat Grid），画面切点与动效卡准音乐强拍，绝不强行注入旁白。
  - 导演按节奏轴组织原生文字、蒙版、调整层、变速、调色、关键帧与 HTML/SVG/Canvas2D/WebGL `SceneProgram`（含一等 `ProgramObject` 片段），全部运行在统一确定性 HTML 运行时与 `@rookie/motion-math` 原语上。人声、音乐、音效与拟音的四总线迁移及生产验收见[引擎与创作规划](tasks/nextgen-video-engine-and-creation-plan.md)。

---

## 3. 提示词组织、过程说明与本地取证 Trace

- **视频编辑系统提示词（`apps/api/app/prompts/chat/video_editor.j2`）**：`assemble_video_round` 复用 `_identity_menu.j2`、`_interaction_constitution.j2`、`_pending_question.j2` 与 `_markdown_speech.j2`，以轻量 XML 区块承载三大创作铁律：
  1. **`<workflow_spine>` 两拍直出导演流程（中英文同等生效）**：① 摸底读证并一轮 `ask_user`（1–4 题，支持 Dropzone 补料与音频试听）把方向一次问清；② 用户答完后不再额外拦停等分幕表二次审批，直接 `freeze_director_ledger` 定盘、全力制作、整片 `preview()` + `review_video()` 审片并自动 `export_video()` 交付成片（仅当用户明确要求“先看分镜脚本再剪”时才 `answer(awaiting_approval=true)` 停下）。
  2. **`<cinema_motion_taste>` 反 PPT 电影动态品位**：确立「势能过程 + 落定海报（Hero Hold）」双标尺，杜绝多幕固定左上角页眉、元素入场后钉死 3–4 秒及通篇 `crossfade` 翻页，强调速度反差、景别呼吸与空间连续性。
  3. **画面来源三级优先级（原生引擎优先，付费生成精准兜底）**：① 真实素材、资产库引用、官网高清实采与 `capture_web` 真实交互录屏、可用授权图库；② 原生代码引擎（HTML/SVG/D3/Canvas2D/WebGL + 动态排版 + 蒙版/转场/J-L Cut/光影）直出 B-roll、J/L-Cut 承接与质感画面；③ 仅当用户明确要求，或关键叙事确需真实摄影级人物/食物/自然/实物运镜且原生引擎无法胜任时，才精准调用 `generate_video` / `generate_image`（通常只做 1–3 个核心主角空镜；严禁用粗糙 2D 简笔画硬画真人实物，或拿官网丑陋页脚充当视觉主体）。
  - 工具 Schema 经 `compact_json_schema()` 去冗压缩后直传模型；动态尾部投影 `director_ledger`、`current_roadmap`、限长 12 条的紧凑 `already_saved_this_turn` 与面向全球的通用 `reply_language_rule`（严格跟随用户当前消息语种），并对旧失败工具与被覆盖的程序源码做 `observation_tail` 压缩；`tool_loop.py` 在 `soft_landing` 收尾时保留 `export_video`、`status_paired_batch` 遵守 `prose_handled` 防双发正文。
- 过程说明可选，每条至多 50 字且单行。RoundSpeech 按工具名首包或正文结构确定归属，在输出前保护跨包标识符和工作台链接。
- 长制作自主决定是否建立 Steps。默认 `ask_user` 收尾交权，支持多态 `input_kind: "choice" | "upload"`（当用户缺素材或套用模板缺照片时可直接下发 `UploadQuestionSpec`，在 `QuestionDock` 内嵌上传区一次性提交项目 `Asset` 并自动附入下一轮 opening）；inline 问题与付费确认在原轮续行。
- 工具参数通过 `app/agents/arguments.py` 的 Schema 校验与审计。对外参数明细由 `project_tool_detail` 投影。
- **多会话、上下文压缩与工作台投影**：
  - 同一 `Project` 支持多条独立 `Conversation`（`/projects/$id?c=<conversationId>`），支持 `POST /api/v1/chat/conversations/{id}/compact` 上下文压缩与 `message_feedback` 评估快照；
  - `GET /api/v1/projects/{id}/workbench` 聚合草稿版本、成片 `Output`、项目 `Asset`、活跃后台任务与通用模板；
  - Home 与 Chat 共用紧凑 `AssetChips`；分镜草稿卡与产物工作台去除空间方位词（兼容移动端）；右侧已彻底合并为单一「视频详情（审片与指改台）」视图（无独立分镜表 Tab）：成片与草稿播放器下方直接联动展示多轨分幕（`scenes.py` 主轨优先 + 空档补位，`storyboard.py` 投影 `ProgramObject` 标签、屏幕字、画面构成、白闪/转场、音效与顶部配乐摘要），支持点击原地跳帧、一键引用该幕修改、画内框选区域、复制脚本与下载 MP4（有旁白时支持分幕/逐字稿切换）；交付收尾统一只给单入口 `[视频详情](#workbench:output/<output_id>)`；`MessageActionBar` 仅展示在已完成且打字结束的 final 回复底部。
- **生产结构化日志、全链路 Trace 归档与一键排障**：
  - `app/observability.py` 统一配置 `api` 与 `worker` 的 `structlog` + stdlib 日志（容器默认 JSON、本地终端彩色，受 `LOG_FORMAT` / `LOG_LEVEL` 控制），自动经 `contextvars` 贯穿 `request_id`（响应头回传 `X-Request-Id`）、`user_id`、`project_id`、`conversation_id`、`turn_id`、`job_kind`、`job_id`，并在所有渲染 HTTP 调用中通过 `X-Request-Id` / `X-Project-Id` / `X-Turn-Id` / `X-Job-Id` 透传至 `apps/render/src/server.ts`（同步输出单行 JSON 渲染日志）；`docker-compose.yml` 全服务启用 `json-file` 轮转（`50m × 5`）；
  - 生产环境开启 `TURN_TRACE_STORAGE_ENABLED=true`（默认）时，`turn_trace.py` 无需本地 `LLM_TRACE_PATH` 即可在内存有界缓冲每轮脱敏事件（`prompt_assembly` / `llm_exchange` / `tool_span` / `turn_summary`，剥离密钥/签名参数/base64 字节），回合结束时异步归档至私有对象存储 `_traces/turns/{YYYY-MM-DD}/{project_id}/{turn_id}.jsonl` 并在容器日志输出 `turn_trace_finished`（含 `trace_key`）；本地开发设置 `LLM_TRACE_PATH` 后仍完整落盘本地 JSONL 与 `.summary.md`；
  - 生产排查可直接运行 `apps/api/scripts/diagnose_project.py --project-id <UUID>`（亦支持 `--turn-id` / `--user-email --latest`），一键汇总 DB 资产状态、版本链、Export/Media Job 回执、隐藏 `activity_forensics` 拒收日志、用户点踩反馈、Token/积分流水与 S3/TOS 归档的 Turn Trace；
  - **性能归因铁律（严格隔离模型思考耗时）**：审校 Trace 与优化系统性能时，**绝不可把上游 LLM 推理/思考时间计入我们的系统延迟**，严禁为了压低总墙钟时间而降低 `MINIMAX_REASONING_EFFORT` 或以硬性轮次上限逼迫模型草率交稿。工程团队只对**非模型耗时**（工具执行、网页采集、渲染、预览、导出、IO）与**因工具/代码缺陷引发的无效轮次**（如叠轨删轨、代理 Fake-IP 误杀、隐形子模型调用）负责；
  - 可用 `python scripts/clean_local_logs.py --yes` 一键清理本地 trace 并原地截断 `/tmp/rep-*.log`。

---

## 4. 后台 Worker 与边界

- 费用批准、Stop、租约与原 opening 续行仲裁由服务端执行；后台 Worker（`python -m app.worker`）分别认领素材处理、旁白对齐、`MediaJob`、`ExportJob`、社交发布及支付告警。
- 模型边界位于 `app/providers/llm`；编辑器产品合同与阶段验收见 [主合同](tasks/new-agent.md)，完整 Turn/UI 状态机与防回归契约见 [Chat 架构](CHAT_ARCHITECTURE.md)。
