# Agent Editor 执行架构

> **现行法（2026-12-22）** · 本文聚焦 Agent 能力矩阵、五面一体工具架构、单源 Skill 注册表、双主时钟创作管线与系统提示词契约。完整的 **Turn / Chat / Tool Loop 状态机流程图、DB `Message.intent` 数据结构及前端折叠防回归红线** 见 [Chat、Turn 与 Tool Loop 架构](CHAT_ARCHITECTURE.md)。

用户的当前要求保存在项目会话的 opening 消息。Agent 通过原生工具读取素材与作品、修改时间线、查看预览、生成素材及交付。实际注册与调度见 `app/chat/turn_tools.py`、`app/chat/editor.py`、`app/chat/plan_turn.py` 与 `app/agents/tool_loop.py`。

## 1. 原生工具能力矩阵

| 操作 | 写入或读取 | 恢复身份 |
| --- | --- | --- |
| 提案试排 | [风格帧](VIDEO_PROJECT.md#批准稿与工程版本)在开工前用 `render_style_frames(width, height, style?, frames=[1..6])` 在单次调用内并发试排 1–6 个按 `at_seconds` 递增的关键时刻帧（默认全片 5 帧：开场/铺垫/核心机制/高潮反差/终局落点，优先用固定实图，支持批级与单帧 `style` 透传浅/暖主题色板）。由非终结工具 `submit_proposal` 带有序 `frame_ids` 与 `document` 呈交，正文连续内联的多帧由前端自动聚合为 3D CoverFlow 导演分镜轨（点侧卡切换、点主卡进 `MediaLightbox` 审 1080p 原图）。获批后上下文提供代表帧的时点、图注和素材引用，按需 `read_style_frame` 取原图与绘制输入。 |
| 创作确认 | [过稿协议](CHAT_ARCHITECTURE.md#4-页面与交互)由 `PlanTurn.execute` 在正式操作前检查。未获批可取证和构思，普通新片不能冻结执行账本、设计音色、生成配音或素材、套版、写轨、整片预览审片或导出。独立请求按指定操作执行。失败/中断轮次的已提交决策安全继承（`decision_committed=True`、幂等重申与续跑不触发二次审批），答完 `ask_user` 后的首拍拦截零工具空头预告。已有工程局改沿用原稿，过期引用阻断写入 | [作品、消息和版本依据](VIDEO_PROJECT.md#批准稿与工程版本)，付费另核 |
| 首稿与即时剪辑 | 新建工程即有空时间线，全部素材获取工具只进上下文，剪辑经扁平化 `TrackEdit`（单条或 `items[1..64]` 批量原子写入，含 `trim_clip` 批量裁切/延长，并返回 `created_clips` 句柄；`remove_clip` 明确保留项目资产与快照；`insert_audio` 批内自动先落人声/音效再铺音乐底床）直接铺轨；主轨具备 ±2 帧磁性吸附防误裂轨 | project、CompositionVersion、固定素材 |
| 高级剪辑与合成 | `insert_visual` / `update_visual`（画中画、分屏、裁剪、圆角/描边/阴影、贴合内容 `device_frame`、`blend_mode`、`x/y/z/scale/rotation`、通用 `blur_px`、`flip_x/y`、3D 四角透视贴屏 `corner_pin`、声画交错 J/L-Cut `audio_lead_seconds`/`audio_trail_seconds`、单层 `post_process_bypass`，插入时支持内联 `mask`/`motion_preset`/`color_grade`）、`insert_burst_montage`（按帧步进/子拍/重拍展开高频脉冲蒙太奇，支持静态图与 `strobe_every`/`strobe_fx`）、`set_visual_fx`（`invert`/`thermal`/`posterize`/`hue_rotate`/`fisheye`/`chroma_key`/`luma_key`/`mirror_tile`/`motion_blur`/`gradient_map`+`gradient_map_mix` 与 `fx.*` 关键帧脉冲）、`set_camera`（虚拟摄像机推拉/旋转/3D 倾角/`camera.z` 空间穿行/`wiggle`，2D 平面下 `camera.pan` 夹紧防露黑边，真 3D 舞台下解锁自由纵深穿镜）、`extract_frame`（视频单帧定格）、`extract_subject`（端侧零积分透明前景，支持单条或 `items` 批量并发，MODNet 人像 + IS-Net 通用非人像抠物 `subject_mode="auto"|"portrait"|"object"`、纯色剪影 `output_style="silhouette"`/`outline_px`、`subject_bbox` 与 `tight_crop`）、`track_motion`（本地 OpenCV 前后向 PyrLK 单点跟踪与 RANSAC 平面四角跟踪，直接导出 `transform.position` 或 `transform.corner_tl..bl` 关键帧）、`search_stickers`（独立创意插画与手绘涂鸦贴纸检索及透明 PNG 导入，附带编号接触表与可选白边描边，与 UI 图标分家）、`set_layer_order`、`set_mask`（几何蒙版 + `stepped_blinds`/`diagonal_wipe`/`iris_circle`/`inset_pill`/`polygon` 含 `to_points` 形变 + 自动拉帘关键帧 + 跨层 AE Track Matte `shape="matte"`/`matte_clip_id`/`matte_mode`）、`animate_object`（动效预设或全属性关键帧，自动兼容数字字符串标量，含 `transform.z`/`filter.blur`/`text.*`/`color_grade.*`/`fx.*`/`mask.*`/`transform.corner_tl..bl`/`audio.gain`）、`set_clip_speed`（匀速 `0.25..4.0`、`reverse=true` 倒放、速度曲线预设或非单调自定义 `curve` + FFmpeg `atempo` 保调）、`set_color_grade`（纯色彩 LUT / 曝光 / 反差 / 饱和度 / 色温 / 色调 / `s_curve` / 三路分离色调，对任意 Clip 或整片生效）、`set_post_process`（全片正交相机光学与物理介质栈：`bloom`/`anamorphic_streak`/`halation`/`chromatic_aberration`/`grain`/`vignette`/`surface_texture`/`caption_scope`，与 `set_color_grade` 互不覆盖）、`insert_adjustment`（跨镜头调整层 + 羽化 `mask` 即 Power Window）、`set_transition`（13 组黄金转场含 `luma_fade` 与定向动态模糊甩镜/穿镜，实拍边界自动 edge-clamp 补余量）、`insert_program`（单一全能 HTML `ProgramObject` 舞台，彻底移除 `program_kind` 四分与 `ShapeObject`，同一 `<div>` 内自由混排 DOM/CSS/离线 Tailwind CSS v4 `@theme`/内联 `<svg>`（全量 `d3`/`rough`）/`<canvas>` 2D 与 WebGL Three.js（`ctx.libs.THREE`/`ctx.libs.RoomEnvironment`/`ctx.getThreeRenderer()`/`ctx.createStudioEnv(renderer)` 按 AST 自动识别 `heavy_3d`），提供轻量 `ctx.spring`/`ctx.mixColor`/`ctx.keyframes` 与 `asset_ids`（≤24）/ `video_slots`（≤6），支持 `blur_px`、`transform.z`、`parent_clip_id` 与 CSS `@keyframes` 跟随 `localFrame` 推进，入轨经 AST 静态检查 + 常驻真 Chrome 池 3 帧冒烟及 `<canvas>` 非纯黑像素探针审计）、`inspect_source_frames` | 原生调用、版本、结果回执 |
| 选曲与选音色协同 | `search_music` / `search_voices` 查库后统一经独立 `input_kind="music"` / `input_kind="voice"` 的 `ask_user` 选项附带 `audio_ref: {kind, id}`，由服务端鉴权注水 `audio: {url, duration_seconds}` 在 `QuestionDock` 内联试听拍板，选中 ID 直接交给 `insert_audio` / `generate_voice` | 选项音频引用、消息与回执 |
| 素材取证与展开 | 首轮从 `project_evidence.assets[]` 比对独立来源。沿用 `prepare_video_materials`，用 `material_asset_ids` 固定媒体（PDF 自动物化并缓存前 2 页 `page_snapshots` 为 `SourceSnapshot`），用 `material_reads` 单独展开原文、修订、词轴或 PDF 页图，用 `asset_offset` 单独翻目录；网页抓取支持任意 `viewport`（`360–1920 × 480–1920`），状态页仅在录制交互状态时启用虚拟时钟并统一毫秒单位，品牌分析子调用收敛为 `low` 思考深度。转写、音频特征与模型实际可听性分开。预算与权限见 [Video Project §9](VIDEO_PROJECT.md#9-素材快照与多轮上下文) | asset_id、snapshot_id、文本层、全文哈希与读取区间 |
| 参考片与视觉空镜 | `probe_reference_video` 读取当前项目视频快照，返回节奏、采样构成、音轨与补料边界及一张联系表；`search_stock_media` 支持按需传入 `query`、`media_type` 与 `orientation`（`landscape`/`portrait`/`square`），免 Key 优先检索 Wikimedia 归档的 Unsplash CC0 实拍摄影（兼容 `/deed.en` 与 `thumb.wikimedia.org` 限宽缩略图、按画幅与 `>=900×600` 清晰度过滤，并支持 Pexels 与 Internet Archive），并发生成带 `#0..#7` 编号的多模态视觉接触表随 `ToolObservation.images` 返回供模型看图精选；`import_stock_media` 校验许可与真实字节后落盘为项目级 `Asset` 与 `SourceSnapshot` 并自动进入后续轮次全局 `project_context` | 快照、候选集与成员、视觉接触表、许可、署名、SHA-256 |
| 预览与独立导演审片 | 首次合批落轨后只调一次无参整片 `preview()`，`review_video()` 复用同版缓存（`batchable=True`，批处理优先级自动排在写轨与 `preview` 之后；疑点补帧传 `picture_only=True` 跳过重复混音），独立审片继承当前会话思考深度，同时采集每帧只读 `dom_telemetry`（小字/裁切/文字重叠/前景占比）与 PyAV `motion_energy_telemetry`（静帧发呆窗口/近似空白/闪切）引导补帧，并在视频流模式下同步附清晰接触表。无论整片审片还是 `review_video(at_seconds=...)` 定点复核，拿到最新版实帧证据即同步更新导出预览版本。对照实帧、用户要求和批准稿，区分硬伤、创作建议、偏好与未知。 | [版本与证据范围](VIDEO_PROJECT.md#85-独立审片与复验) |
| 成片逐帧对比 | `compare_video_frames` 对两个已交付 Output 的对应时刻，或同片两个时刻，按请求顺序并排抽帧。工具逐侧核验 owner、项目和钉版，由 v5 解码与 Contact Sheet 共用的无裁切单元生成带时间和身份标牌的 JPEG，静默返回实际画面 | 两侧 Output、版本、实际帧时间、页摘要 |
| 图片、旁白、音乐 | `MediaJob` 复用媒体领域实现，固定 `SourceSnapshot`，结算已有钱包 | 项目、opening、call、Job、claim_token |
| 音效合成 | `insert_sfx` 经 `apps/render` 调 `@rookie/sound-engine` v3（24 类 80 配方）零积分确定性合成 48 kHz 立体声 WAV，固定为 `SourceSnapshot`；已有作品时支持传 `place_at_seconds` / `align_peak_at_seconds` / `gain_db` 原子一步落轨至 `effect` 音频轨 | owner、project、spec_sha256、wav_digest、可选版本回执 |
| 工程设置 | `configure_timeline` 经 `apply_composition_edits` 原子保存名称、画幅（含 `16:9` / `9:16` / `1:1` / 原生 `3:4`）、帧率、画布底色、风格与新字幕的默认预设和字体。可选择将配色应用于已有派生字幕 | 原生调用、版本、风格回执。属性已满足时返回 `unchanged` 并沿用当前版本 |
| 文字与字幕增改 | `insert_text`（精简为纯粹排版原语：仅保留 `box`/`pill` 两种底框模式与 `strokes`/`shadows`/通用 `blur_px`/`transform.z`，退役冗余 `finish` 与 `text_path`，艺术花字与矢量图形统一交给 `insert_program`；传 `spans` 可省 `text`，或由已对齐音频/ASR 派生字幕轨；多行双语显式启用 `karaoke=true` 时按行并行同步高亮）与 `edit_text`（按 `clip`/`clips`/`scenes`/`track`/`all_derived_captions` 原子编辑文案、安全区位置与预设，含 `independent` 字幕保护） | 原生调用、版本、文字回执 |
| 模板固化与一键套版 | 一等 **`CompositionTemplate`**（`composition_templates` 表 + `/api/v1/templates` + `showcase_demos.template_id` 外键，与 `SkillVersion` 彻底解耦）保存单源脱敏 `template_composition`、审核白名单资产（含 Wave B 公开贴纸留用、`ProgramObject` 内联资产重写与 SHA-256、`AdjustmentObject` 放行）、跨页关联 `source_group`、按画页分组的 `pages` 语义摘要与可选公开示例文案 `sample_text`；项目绑定 `template_id` 后，普通新片仍先过稿。允许开工后，原生写入工具 **`instantiate_template`** 并发拉取母版资产并在一击内克隆时间线、按 `source_group` / `slot_code` 批量换料、改字与可选 `font_family` 覆盖，随后按交付范围预览、审片，正式交付按授权导出（遗留 `POST /api/v1/skills/templatize` 仅作历史 SkillVersion 兼容保留） | CompositionTemplate、资产摘要、CompositionVersion |
| 正式导出与自动交付 | `export_video(cover_frame? | cover_snapshot_id?)` 锁定版本并默认附带一张经热 Chrome + Tailwind v4 渲染的独立封面 PNG（写入 `Output.files.poster`、`publishing.cover_image_url` 与 MP4 无损 `attached_pic` 封面轨，可独立下载且不影响 `0:00` 开播）。`ExportJob` 认领渲染、上传后经实物探针和全片黑屏空洞（`VIDEO_BLACK_GAP`）核验，通过后提交 Output 并结算，Chat 依回执自动附卡。硬缺陷拦在成功结算前，释放全部预占。已交付成片可用 `review_video(output_id=...)` 定向复审，或重调 `export_video(cover_frame=...)` 仅刷新封面（复用已缓存画面与音轨） | 原 opening、版本、ExportJob、封面快照、实际字节摘要、回执与费用流水 |

---

## 2. 模型推理分档、四层风格解耦与双主时钟管线

- **模型路由、推理分档与流式实时动作胶囊（`app/providers/llm/base.py`、`bai.py`、`ReasoningEffortPill.tsx`、`ComposerModelPicker.tsx`）**：
  - 视频编辑/导演轮默认开启 `thinking={"type": "adaptive"}`、`reasoning_effort="xhigh"`、`reasoning_split=True`，支持经统一 `b.ai` 网关在 Composer 实时切换主力对话模型（`claude-opus-5.5` / `claude-sonnet-5.5` / `deepseek-v4.1-flash` / `gpt-5.2` / `gemini-4-neon`）与思考深度（`low`..`max`），按轮通过 `contextvars`（`bind_chat_model`/`bind_reasoning_effort`）生效；
  - 流式工具调用第一帧吐出工具名即通过瞬态 `on_tool_stream` → `work.live_label` 将顶部胶囊从「思考中」毫秒级切换为纯动作进行态（如「正在绘制风格帧…」「正在整理编导方案…」「正在编写动效舞台…」），不写脏 DB。
- **风格与导演分工**。Reference Probe 提供带时点的证据。必要时先集中澄清方向，普通新片另以完整编导稿邀请用户拍板，批准后可同批冻结轻量导演总账本和写轨。Style v2 的 `auto`（Auto）与 `custom`（Add style）描述调色、字体、光照、运动曲线和参考素材；镜头、词尺、音轨与切点独立编排。作品中的 `settings.style` 可单独指定画布色、强调色、明暗与底纹。自定风格从中性基线展开，画布与卡片上的正文、次级文字和强调文字均达到 4.5∶1 对比度。
- **单源 Skill 注册表与后台工艺索引（`apps/api/app/skills/__init__.py`、`resolution.py`、`video_turn_seats.py`）**：
  - 所有内置 Skill 以 `apps/api/app/skills/<skill-id>/SKILL.md` 为唯一事实源：YAML frontmatter 的 `metadata` 声明 `version`、`visibility`（`internal` 仅注入模型 `available_skills` 表按需静默 `load_skill`、不露给前端选择器；`public` 同时进前端选择器；`explicit_only` 仅显式选中触发）及可选 `capabilities`；`resolution.py` 启动时自动从 `SKILL_REGISTRY` 发现（旧字典仅作向后兼容 fallback），用户自定义方法查询上限独立于内置 Skill 总数。
  - 每轮 `available_skills` 自动投影全部 13 个内置 Skill 的中文摘要（均 `≤ 180` 字零截断）供模型按需调用 `load_skill`（支持单条 `skill_id` 或批量 `skill_ids[1..6]`）：9 个 `internal` 后台正交工艺包（`narration-and-evidence-craft`、`talking-head-craft`、`feed-performance-ad-craft`、`editorial-art-direction-craft`、`data-visualization-craft`、`kinetic-typography-craft`、`montage-and-compositing-craft`、`viral-storytelling-craft`、`visual-acting-and-spatial-craft`）与 4 个 `public` 场景导演 Skill（`minimalist-product-ad`、`beat-vlog`、`christmas-cinema`、`reference-recreator`；`viral-storytelling-craft` 同时接入独立审片官按题材选择性启用）。面向用户严禁暴露内部 skill 名称或英文工艺 slug，只描述成片效果与剪辑动作。
- **双主时钟（Beat Sheet）核心骨架（跨一切风格生效）**：
  - 无论选哪种视觉风格，高级剪辑成片的底层骨架必须严格服从二选一主时钟：
    1. **旁白驱动型（产品宣传 / 知识讲解 / 口播）**：按认可的原文选用已有录音，确需新录且授权允许时经 `generate_voice` 录制、对齐，再由 `insert_audio` 放置旁白，以实测词轨与自然气口定切点，完整语句可跨镜头连读；
    2. **节拍/音乐驱动型（无旁白快剪 / 悬念预告 / 动态文字）**：从乐句、现场声或动作选择时间锚点，允许静默和留白，不强加配乐或人声。
  - 导演按节奏轴组织原生视觉（`video`/`image`）、精简文字（`text`）、调整层（`adjustment`）与统一全能 HTML 舞台 `ProgramObject`（`program`，彻底退役 `ShapeObject` 与四分 `program_kind`），统一在确定性 HTML 运行时（含真 3D 时间线 `transform.z`/`camera.z` 与 Three.js `RoomEnvironment` PBR 影棚光影）渲染。人声、音乐、音效与拟音的四总线架构见 [音乐与音效架构](MUSIC_ARCHITECTURE.md)。

---

## 3. 提示词组织、过程说明与本地取证 Trace

导演承担画幅、选材、字幕和旁白版本判断。身份提示、交互原则、问题卡描述和终结工具必须一致。人物出镜不证明用户身份或经历，实物图不能单独证实材质和透光。把已见事实、推断、拟拍或待生成的镜头写清楚。过稿讨论创意与取舍，资料冲突仍可提问。跳过后沿用旧观察，问答续轮拦截原题或同一明确主题的重复提问。压缩后按作品保留最近四条有来源的导演手记摘录，每条最多 320 字符，不能把它们提升为用户要求或已验证事实。以实际请求核对媒体，原生调用、复用回执、执行 span 与用户可见状态分别计数。

**制片行为的目标与验收**见[十项制片原则](DIRECTING.md)与[施工分工](tasks/directing-and-review.md)。System 负责通用取证、提案、过稿与复核，Skill 补题材方法，工具和产品保证证据与版本。下列是现役实现，不能据此跳过普通新片的共同过稿。

- **实际装配**　Chat 对话统一以单一 `chat/video_editor.j2` 为系统提示词（合并了身份、交互原则、严格中英双语跟随、待答问题处置与 Markdown 表达，不再分裂 `system.j2` 与微碎片模板）。开启 `service_per_call` 时，ToolLoop 在 System 尾部追加 `_tool_service.j2`；用户侧上下文经 `chat/user.j2` 以中性结构化标签装配（不拿中文前缀包裹英文用户消息）。工具表中 `SubmitProposalArgs` 与 `DirectorDocument` 的字段说明同样对模型可见。项目证据、问答、作品、历史、交付目标、方法索引与绑定信息另行传入，不能据此推定许可。选方法只绑定引用，正文按需读取。
- **新片协作**　无论是否加载方法，都要从逐来源证据判断受众、价值、可见变化、版本取舍与开场的兑现方式。只汇报影响拍法的发现。写稿前用具体镜头比较不同讲法。用户的意图或偏好会改变主线、品牌承诺或观众感受时，即使资料完整，也带着推荐用 `ask_user` 商量最关键的一点。已定调或明确委托导演的选择不重问。关键事实和素材也可集中澄清。未给规格由导演推荐，硬要求不擅改。已有明确方向、选模板、有完整口播但无镜头，仍按[共同审稿协议](CHAT_ARCHITECTURE.md#4-页面与交互)停下。
- **呈稿与制作**　正文讲推荐和一处具体取舍。文档按预估时间和叙事任务，逐句写原文、必要的意译、紧邻的括号画面、声音与视线。原声可跨镜，无旁白可用动作。意译和导演说明不入片。获批前不冻结账本、不录音、生成、铺轨或导出。只在明确委托跳过、可执行的完整声画定稿或已有作品局改时免过稿。开工后按真实节奏调整，核对关键承诺，重大变化须重新商议。普通新片过稿后默认由 `export_video()` 交付成片。明确只要草稿或先别导出时保留网页草稿。扣费确认沿用用户全局偏好。
- **题材方法与视线**　`minimalist-product-ad` 以操作、结果、品牌细节和不同情绪切口示范取舍，`narration-and-evidence-craft` 提供跨口播/解说/旁白宣传片的 A/B-Roll 交换、J/L-Cut、蒙版转场、伴随 PiP（形态自由 + 圆框几何防呆）、逐拍揭示、Tailwind v4 与独立封面 PNG 通用文法，`talking-head-craft` 专注真人口播声学气口、纯人声零 BGM 与眼神锚点，`feed-performance-ad-craft` 补无真人带货与 Hook A/B/C 测款，`editorial-art-direction-craft` 补跨源视觉统一与编辑部证据包装。方法不另设问卷或批准步骤。`<cinema_motion_taste>` 要求在预览中检查动作前、中、后的视觉主次和阅读时间，允许静止。
- **五面一体**　风格帧确定构图、色系与气质。实拍、产品图和官网截图用 `insert_visual`，标题、花字和字幕用 `insert_text`，转场用 `set_transition`，调色和光学按需用 `set_color_grade`、`set_post_process`。`ProgramObject` 仅用于定制动态图形和数据动效，保留各层独立点选和编辑能力。优先用真实素材与授权图库，用户要求或关键镜头缺料时再考虑付费生成。
  - 工具 Schema 经 `compact_json_schema()` 去冗压缩后直传模型；动态尾部投影 `director_ledger`、`current_roadmap`、限长 12 条的紧凑 `already_saved_this_turn` 等。正文和稿件说明跟随对话语种，作品用语单独处理。对旧失败工具与被覆盖的程序源码做 `observation_tail` 压缩；`tool_loop.py` 在 `soft_landing` 收尾时保留 `export_video`、`status_paired_batch` 遵守 `prose_handled` 防双发正文。
- 过程说明可选，每条至多 50 字且单行。RoundSpeech 按工具名首包或正文结构确定归属，在输出前保护跨包标识符和工作台链接。
- 长制作自主决定是否建立 Steps。默认 `ask_user` 收尾交权，支持多态 `input_kind: "choice" | "upload"`（当用户缺素材或套用模板缺照片时可直接下发 `UploadQuestionSpec`，在 `QuestionDock` 内嵌上传区一次性提交项目 `Asset` 并自动附入下一轮 opening）；inline 问题与付费确认在原轮续行。
- 工具参数通过 `app/agents/arguments.py` 的 Schema 校验与审计。对外参数明细由 `project_tool_detail` 投影。
- **多会话、上下文压缩与工作台投影**：
  - 同一 `Project` 支持多条独立 `Conversation`（`/projects/$id?c=<conversationId>`），支持 `POST /api/v1/chat/conversations/{id}/compact` 上下文压缩、线性无损回溯（`GET/POST .../turns/{turn_id}/rewind[-preview]`）与 `message_feedback` 评估快照；
  - `GET /api/v1/projects/{id}/workbench` 聚合草稿版本、成片 `Output`、项目 `Asset`、编导稿文档、活跃后台任务与通用模板；右侧工作台提供 **Workbench Home 分类首页**（搜索 + 快捷入口 + 成片/编导稿/素材三分组）与编导稿 Tab 原地去重；风格帧、成片播放器、草稿与时间点跳转统一走 Markdown 内联协议（`![...](#workbench:frame|output/<id>)` 与 `[自然锚文本](#workbench:version|output/<id>[?t=秒])`），前端原位渲染并自动去重；`MessageActionBar` 仅展示在已完成且打字结束的 final 回复底部。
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
