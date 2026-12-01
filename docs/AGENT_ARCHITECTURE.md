# Agent Editor 执行架构

> **现行法（2026-11-30）** · 本文聚焦 Agent 能力矩阵、风格解耦、双主时钟创作管线与系统提示词契约。完整的 **Turn / Chat / Tool Loop 状态机流程图、DB `Message.intent` 数据结构及前端折叠防回归红线** 见 [Chat、Turn 与 Tool Loop 架构](CHAT_ARCHITECTURE.md)。

用户的当前要求保存在项目会话的 opening 消息。Agent 通过原生工具读取素材与作品、修改时间线、查看预览、生成素材及交付。实际注册与调度见 `app/chat/turn_tools.py`、`app/chat/editor.py`、`app/chat/plan_turn.py` 与 `app/agents/tool_loop.py`。

## 1. 原生工具能力矩阵

| 操作 | 写入或读取 | 恢复身份 |
| --- | --- | --- |
| 首稿与即时剪辑 | `create_video` 按 `shots` 数组原序混排媒体、标题、`visual_component` 定制 TSX 幕与 19 个原生块（含支持实拍视频的 `editorial_grid_frame`）；兼容字段 `motion_blocks` 追加在数组末尾。`FirstShot.narration` 与 `MotionBlockShot.narration` 统一走真实 TTS 旁白合成、统一 `voice_id`、按实测时长自扩幕长并挂载对齐字幕（离线回退亦透传统一音色）。支持资源绑定、正交 `style_preset` / `accent_color` 与相邻原生块间 `transition_after`，整稿原子提交 v1；同批次写后读取通过 `turn._batch_commit` 前推读头覆盖 `preview_range` / `inspect_timeline` / `inspect_clip`；`insert_motion_block` 支持平滑自动扩展画布总时长（上限 180s、间隔上限 2s）；`update_motion_block` 幂等空操作返回 `ok=True`（`status="unchanged"`）不误触熔断；`apply_composition_edits` 校验 head 和 digest，保存新的 `CompositionVersion` | 原生调用、版本、结果回执 |
| 高级实拍剪辑与合成 | `insert_visual` / `update_visual`（画中画、分屏、裁剪、圆角/描边/阴影、`blend_mode` 混合模式、`flip_x/y` 镜像）、`set_layer_order`（单轨 `Track.order` 层序）、`set_mask`（6 种几何蒙版 + 羽化/反选/擦除入场关键帧）、`animate_object`（秒级全属性关键帧）、`set_clip_speed`（`0.25..4.0` 变速 + FFmpeg `atempo` 链保调）、`set_color_grade`（Top 10 电影/胶片级参数化调色 + 局部覆写）、`inspect_source_frames`（归一化坐标网格源帧取证）；全部由 `inspect_timeline` / `inspect_clip` 完整投影，支持「圆角改大、慢放调回 0.75x、滤镜淡一点」式自然语言微调 | 原生调用、版本、结果回执 |
| 参考片与视觉空镜 | `probe_reference_video` 读取当前项目视频快照，返回节奏、采样构成、音轨与补料边界及一张联系表；`search_stock_media` 记录候选，`import_stock_media` 根据候选固定真实字节。Pexels 使用自身许可并需密钥，Commons 与 Internet Archive 仅接受可验证的 CC0、公版或 CC-BY | 快照、候选集与成员、许可、署名、SHA-256 |
| 预览与视觉自检 | `preview_range` 读取指定版本和窗口（支持 `ranges` 批量 2–3 个 4–6s 关键短窗）的真实样帧、`audio_windows` 响度与 `masking_warnings`；遇未就绪媒体返回 `pending_media` 并精确点名阻塞窗口的 `clip_id[kind]` | 版本、范围、预览摘要 |
| 图片、旁白、音乐 | `MediaJob` 复用媒体领域实现，固定 `SourceSnapshot`，结算已有钱包 | 项目、opening、call、Job、claim_token |
| 音效合成 | `generate_sfx` 经 `apps/render` 调 `@repurposer/sound-engine` v3（24 类 80 配方）零积分确定性合成 48 kHz 立体声 WAV，固定为 `SourceSnapshot`；已有作品时支持传 `place_at_seconds` / `align_peak_at_seconds` / `gain_db` 原子一步落轨至 `effect` 音频轨 | owner、project、spec_sha256、wav_digest、可选版本回执 |
| 整片风格换装 | `set_composition_style` 经 `apply_composition_edits` 原子切换 `settings.style`（4 套正交风格预设：`institutional_dark` / `swiss_paper` / `vox_editorial` / `kinetic_anime`）、画布底色、Motion Block 继承与派生字幕（保护 `independent` 字幕与全部音频轨不动） | 原生调用、版本、风格回执 |
| 文字与字幕增改 | `insert_text`（直写花字/角标/双语字幕或由已对齐音频/ASR 生成派生字幕轨）与 `edit_text`（按 `clip`/`track`/`all_derived_captions` 原子编辑文案、安全区位置与 10 套行业预设，含 `karaoke_focus` 逐词动画自动重建与 `independent` 字幕/音频轨保护） | 原生调用、版本、文字回执 |
| 模板固化与换料 | `save_composition_as_skill` 脱敏提取 `slot_blueprint_v1`（含 `blueprint.style`，并下发 `skill_saved` 回执提供「编号槽位宣传片」快捷预览入口）；`instantiate_skill_blueprint` 按槽位与可选 `style_preset`/`accent_color` 跨风格换料并原子提交新版本；独立 Slot 宣传片工具（`app/skills/slot_preview.py`、`/api/v1/skills/*`、`scripts/render_slot_preview.py`、`SlotPreviewDialog.tsx`）支持全 18 块 `[01]..[N]` 预览、4 风格切换与 1080p MP4 导出 | SkillVersion、blueprint digest、CompositionVersion |
| 正式导出与自动交付 | `export_video` 锁定版本、创建 `ExportJob`，Renderer 上传并核对真实字节与流信息后，同事务提交 `Output`、账本与持久化交付消息自动送达 Chat；`review_video` 仅用于用户显式 `@output` 审阅历史成片 | 版本、Job、对象 key、实际字节摘要、Output 引用 |

---

## 2. 模型推理分档、四层风格解耦与双主时钟管线

- **模型推理分档与 Composer 实时切换（`app/providers/llm/base.py`、`minimax.py`、`ReasoningEffortPill.tsx`）**：
  - 视频编辑/导演轮默认开启 `thinking={"type": "adaptive"}`、`reasoning_effort="xhigh"`、`reasoning_split=True`；
  - Home 与 Chat 输入框均提供 Affect UI 风格的思考深度胶囊（`low` / `medium` / `high` / `xhigh` / `max`，默认 `xhigh`），通过 `ChatRequest.reasoning_effort` / `AnswerRequest.reasoning_effort` 透传并在服务层由 `contextvars`（`bind_reasoning_effort`）按轮生效（0 新 SQL 列）；
  - 轻量路由、`app/chat/warmup.py` 启动预热与尚未落稿的准备阶段收尾保持 `thinking=False`（`reasoning_effort="low"`）。
- **四层正交风格解耦 + 7 大内置 Skill**：
  - `analyze_brand`（`app/tools/video/brand.py`）仅返回实测纯事实 `brand_palette_facts`（`website_bg`、`accent_color`、`primary_ink`、`heading_font`、`body_font`、`theme_polarity`），**彻底移除 `recommended_presets` 硬绑定**，避免同一官网永远落入同一视觉模板；
  - 品牌 `accent_color` 与字体可跨 4 套正交 `style_preset` 自由组合，`canvas_bg` 默认由所选风格预设决定；
  - 导演提问聚焦三支柱：**视觉与体裁路线**、**语言与声画形式（旁白/字幕语种为一级决策）**、**叙事切口**；
  - 7 大内置 Skill 按用户拍板方向动态路由：`brand-promo`、`kinetic-launch`、`text-animation`、`generative-motion`、`knowledge-explainer`、`talking-head-video`（视觉化口播升级版）、`vlog-editing`（实拍 Vlog 与匹配快剪）；`prepare_video_materials` 五面一体兼容混合文档资料（PDF/PPT/文稿）与视听素材。
- **双主时钟（Beat Sheet）核心骨架（跨一切风格生效）**：
  - 无论选哪种视觉风格，高级剪辑成片的底层骨架必须严格服从二选一主时钟：
    1. **旁白驱动型（产品宣传 / 知识讲解 / 口播）**：先定通顺完整的口播文稿并经 `create_video` 一次合成/对齐旁白，以实测毫秒级词轨与 `0.4–0.6s` 幕间气口作为全片切点骨架；
    2. **节拍/音乐驱动型（无旁白快剪 / 悬念预告 / 动态文字）**：先锁定配乐与关键节拍锚点（Beat Grid），画面切点与动效卡准音乐强拍，绝不强行注入旁白。
  - 导演按节奏轴组织原生文字、蒙版、变速和关键帧。既有 Motion Block、Motion Kit 与受控 TSX 继续支持历史成片；新增动效依托 HTML 运行时与可组合的运动数学原语。人声、音乐、音效与拟音的四总线迁移及生产验收见[引擎与创作规划](tasks/nextgen-video-engine-and-creation-plan.md)。

---

## 3. 提示词组织、静默执行纪律与本地取证 Trace

- **视频编辑系统提示词（`apps/api/app/prompts/chat/video_editor.j2`）**：`assemble_video_round` 复用 `_identity_menu.j2`、`_interaction_constitution.j2` 与 `_markdown_speech.j2`，只承载剪辑美学、通用多源开场与导演三支柱提问、代码画笔语法与制片红线；工具 Schema 与 4 套风格 / 10 套文字预设 / 10 套参数化调色 / 19 个 Block / 80 个音效归位到 `editor.py` 与 `creative_catalog`。动态尾部投影 `director_ledger`、`current_roadmap` 和 `turn_rhythm`；工具与系统前缀在本轮迭代保持字节一致。
- **确定性开口节奏、静默白名单与 Schema 参数容错（硬门控）**：
  - 业务层白名单（`turn_tools.py:_enforce_domain_interim_whitelist` + `read_conversation_context`）统一强制除 `export_video` 外的全部非终态工具为 `quiet_interim=True`（`ToolLoopAgent` 内核默认 `quiet_interim=False` 保持不变），常规单轮 `MAX_INTERIM_PROSES_PER_TURN = 1`；
  - `app/agents/arguments.py` 在工具参数校验前执行 Schema 驱动容错（XML `<item>` 数组解包、数值字符串、严格 `object` 节点的 JSON 对象字符串解析与空串回退），保留联合类型字符串分支并记录审计轨迹；
  - 第 ① 拍在 `ask_user` 前简明说明调研事实；首次定向答复且路线图尚无 `in_progress` 或 `done` 步骤时，续行首个迭代可说一句开工承接，独立于导出前配额。`freeze_director_ledger` 静默保存拍板结果。路线图已有进行中或已完成步骤时，补问作答后静默继续制作，进度由 `StepsPlanCard` 展示。第 ② 拍在审片通过准备调用 `export_video` 前说 1 句定稿开导；交付收尾回复将 `[视频详情]` 与 `[分镜表]` 自然编织进一句人话；
  - 服务端在存在 `editor_labels` 时关闭原始 `on_delta` 防止内部 ID 泄露，对外输出经 `project_editor_reply` 脱敏；高频编辑工具经 `project_tool_detail` 投影语义化步骤标签。
- **多会话、上下文压缩与工作台投影**：
  - 同一 `Project` 支持多条独立 `Conversation`（`/projects/$id?c=<conversationId>`），支持 `POST /api/v1/chat/conversations/{id}/compact` 上下文压缩与 `message_feedback` 评估快照；
  - `GET /api/v1/projects/{id}/workbench` 聚合草稿版本、成片 `Output`、项目 `Asset`、活跃后台任务与已保存 `slot_blueprint_v1`；
  - Home 与 Chat 共用紧凑 `AssetChips`；分镜草稿卡与产物工作台去除空间方位词（兼容移动端），成片详情页聚焦「框选区域 / 分镜表 / 下载 MP4」；`MessageActionBar` 仅展示在每个已结束用户大轮（`turnId`）的最后一条可见助手正文底部。
- **本地全链路 Trace（`LLM_TRACE_PATH`）**：
  - 本地开发设置 `LLM_TRACE_PATH` 后，完整 Provider 交换写入配置 JSONL，同级 `turns/<conversation_id>/<turn_id>.jsonl` 与 `<turn_id>.summary.md` 按轮记录模板来源、上下文字节、缓存命中与工具回执（生产环境保持留空）；
  - 可用 `python scripts/clean_local_logs.py --yes` 一键清理本地 trace 并原地截断 `/tmp/rep-*.log`。

---

## 4. 后台 Worker 与边界

- 费用批准、Stop、租约与原 opening 续行仲裁由服务端执行；后台 Worker（`python -m app.worker`）分别认领素材处理、旁白对齐、`MediaJob`、`ExportJob`、社交发布及支付告警。
- 模型边界位于 `app/providers/llm`；编辑器产品合同与阶段验收见 [主合同](tasks/new-agent.md)，完整 Turn/UI 状态机与防回归契约见 [Chat 架构](CHAT_ARCHITECTURE.md)。
