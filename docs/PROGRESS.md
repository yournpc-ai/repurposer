# PROGRESS · 进展、排期与需求池


Chat 历史与 SSE 已使用单一 TurnView。工作手记、两类问答、Stop 和刷新验证入口见 [Chat 架构](CHAT_ARCHITECTURE.md)。

> 更新于 2026-12-29，主分支开发基线为 `main`（已完成 Milestone 1 + Milestone 2 + **2027 故事 × 情绪导演架构升维 × RAM-4 P0/P0.5 闭环验收 × 13→9 极简品味收缩 × `/home` 极简叠扇创作台与 `/discover` 全屏 Bento 画廊两页拆分 × 一等模板全生命周期闭环 × Rookie Desktop 统一多语言/原生录屏/Creator Ops 2.0 闭环工作台**，生产 `sabma` 同步于 `b8af8e8b`）。跨会话新代施工总进度章程见 [下一代视频引擎与 Agentic 创作总章程](tasks/nextgen-video-engine-and-creation-plan.md)，Milestone 1 施工与验收合同见 [2027 字幕层重构与底座提效合同](tasks/subtitle-track-and-2027-editing-arch.md)，作品模型和执行边界见 [Agent 合同](tasks/new-agent.md)。

## 0. 当前里程碑与施工序列

**2026-12-29 · RAM-4 P0.5 60fps 实片闭环验收 × 纯物理 `Story` 融入 `Arc` × 磁力吸附与 LiveBench 蓝图精修**（完整合同见 [ram4-affective-color-and-d3-blueprint.md](tasks/ram4-affective-color-and-d3-blueprint.md)）
- **Story 因果脊柱 + 纯物理 `Story` 同源融入 `Arc` + `review_video` 完整闭环**：在 `DirectorBeatOutline` / `SceneMaterialPlan` 增设可选字段 `causal_shift`（“但是/因此”状态跃迁），并在 `director_score.py` 统一计算纯物理 `story_drive`（口播信息流 + SSM/切点转折脉冲 + 实测效价跃迁，零 Plan 污染）并入实测 `Arc`（`arousal`）与 `measured_samples[].story`，前端 `semanticTimeline.ts` 彻底移除 `plannedBeats` 实现中脊左右读数严格自洽；`video_turn_seats.py` + `reviewer.j2` 正式将 `affective_model` 实测诊断接入 `review_video` 结合盲测因果可读性做 `needs_polish` 软升级（绝不乱 `blocked`）。
- **60fps 影视级渲染基座 + Three.js WebGPU/TSL 契约收口 + 字幕克制默认**：Render `server.ts` 移除 HTTP 超时、API `render_timeout_seconds` 升至 `28800s`（8 小时）、删除 `/render-mp4` 超时静默退回静帧盲审与废弃 `review_proxy`，实测 1080p@60fps 成片 `4,000 Meters Down` 完整落盘 `outputs.payload.affective_telemetry` 并跨轮命中 `scene-cache`；`programs.py` 补全 `ctx.libs.TSL` 原语清单并明示 `WebGPURenderer + TSL` 与 `WebGPUPathTracer` 边界；根治字幕 `**关键词**` 滥用与霓虹光晕，双语副行默认 `0.90/1.0` 齐平无灰暗。
- **LiveBench 审片体验与 D3 蓝图精修**：修复 `ResizeObserver` 首载缺依赖导致的地平线缩水与错位、修复 `plannedEnergyCurve` `[0..1]` 量纲归一、按真实 L1 标尺重新标定 `buildCurveAnchors` 恢复完整三锚点（`★ 峰值` / `偏平 · 差值 -X.X` / `留白`）、上线 `8px` 像素级时间轴磁力吸附（`Option/Alt` 绕过）、升级接触表至 Retina 高清（`384×216` / `216×384` · `q=0.84`）、框选提示胶囊仅在 `Select` 模式顶部显现、右侧面板默认加宽至 `38%（360–460px）` 并支持中缝拖拽调宽、全面精简蓝图学术腔标题为创作者语言（`Story Arc` / `Pacing Ring` / `Mood Map` / `Pacing Notes` · `情绪弧线` / `节奏环` / `情绪象限` / `节奏建议`）。

**2026-12-28 深夜 · RAM-4 情绪叙事模型 × L1 OKLCH 电影色彩管线 × D3 电影蓝图（`#1 #2 #3`）× 问题 A/B 与 `49696729` 收口**（完整合同与经典/2025–2026 前沿论文溯源映射见 [ram4-affective-color-and-d3-blueprint.md](tasks/ram4-affective-color-and-d3-blueprint.md)）
- **RAM-4 2+2 正交情绪叙事模型与 L1 隐形结构传感器**（综合吸收 `Russell`、`Reagan 6 Shapes`、`Foote 2000 SSM`、`Cutting 1/f`、`OKLab` 与 2025–2026 `StoryEngine` / `VIVID` / `CutClaw` / `VideoMaster` / `DataMagic` / `AIM-Bench` / `C-MET` / `VIVA(Edit-GRPO)` / `Unified Agentic Video Editing` / `Doki` / `Rewriting Video` 可落地机制）：确立 `Arousal`（唤醒度）× `Valence`（冷暖效价）+ 纯 L1 衍生不变量 `Cognitive Rhythm R(t)` / `Cross-Modal Sync C(t)`，内置 Reagan 6 种基础弧型与 **`steady` 豁免机制**；落地 60 帧 OKLab 采样与 **24×24 RAM-4 自相似矩阵 + Foote Checkerboard Novelty** 隐形传感器，贯通 `submit_proposal` 0ms 体检、`preview()` → `review_video` 客观软建议与 LiveBench 锚点/偏差矢量三处出口，并写死 4 条代码化护栏（仅 `upgrade` 永不 `blocked` 防 Goodhart、相对画风中心化 + 黑白降权、过饱和彩度隔离进 `color_telemetry`、诚实物理口径）。全链路恪守 **0 新工具、仅 3 个全可选字段（`DirectorDocument.arc_beats` / `SceneMaterialPlan.emotion_valence` / `ConfigureTimelineArgs.accent_secondary`）、0 条 `video_editor.j2` 禁令**。
- **L1 OKLCH 电影色彩管线与去 AI 丑色根治**：修复 `CuratedLook.to_composition_style()` 静默丢弃 `surface_bg`/`ink`/`accent_secondary` Bug；升级 [styles.py](../apps/api/app/editing/styles.py) 与 [styles.ts](../packages/video-spec/src/styles.ts) 镜像契约至 OKLCH 感知均匀空间，输出微倾电影中性灰 **Tinted Neutrals**、谐和 `accent_secondary` 与本片专属双极 **`tone_cool` / `tone_warm`** `@theme` 槽位；在 `render_style_frames` 与 `preview()` 上线 L1 `color_telemetry` 色域体检。
- **D3 Cinema Blueprint（`#1 #2 #3`）× 算法/渲染债清偿 × `49696729` LiveBench 纯净收口**：
  - 编导稿 Tab 在 `<StyleFrames surface="document" />` 正下方嵌入可收折 **`DirectorAffectiveBlueprint`**（过稿前读 `arc_beats` + 风格帧种子色环，成片后叠加 L1 实测与偏差矢量，点击幕号定位正文）；LiveBench 右侧语义栏新增极简分段切换 **`文稿 | 情绪蓝图`**（无口播 **`节拍 | 情绪蓝图`**），基于 `d3-contour` / `d3-shape` 渲染 `#1` 360° 电影 DNA 星盘与 `#2` Russell 2D 相空间密度等高线，严守 Studio 三层色彩边界契约（Layer 1 单色 + `--warning` / Layer 2 冷钢岩蓝↔锡银↔暖香槟金双极 LUT / Layer 3 真实 `MovieBarcode` 与 Look 色点），支持 2D 偏差矢量一键注入 `@mention` 精准返修；
  - 彻底清偿 4 项工程债：问题 A（`CinemaMasteringDeck` 真像素 `railWidth × horizonHeight` 45° 斜纹防拉伸畸变）、问题 B（幕中心点 `MonotoneX` 平滑 2D 预期曲线消方波伪差值）、Plan-Actual 物理剥离、以及历史旧片零伪造计划线 + 浏览器帧采样 `MovieBarcode` 优雅降级；
  - 同步收口基线提交 `f2d001ec` / `f9ce2255` / `c363b63c` / `49696729`：顶栏移出 `Compare` 钮收敛为纯净交付组（`存为模板 | 下载 分享 | 发往社媒`，静默保留键盘 `B` 瞬切）、文稿置入固定留白外框（`pt-3 pb-4`）并保持舒适区居中跟随、编排镜与中脊去重并恢复右侧 4 信号百分比读数。

**2026-12-28 晚 · Studio WebGPU 分级渲染标准 × `ctx.createPathTracer` + 内置 1.8 MB Intel `OIDNDenoiser` × 8 项导演/DAW/平台安全区与真机预览底座升级**
- **离线物理路径追踪多引擎实证 → 正式确立「Studio WebGPU 一等公民 + WebGL2 无缝保底」分级标准**：在 Apple M2 真机上完成 Three.js 光栅化、旧版 `WebGLPathTracer@0.0.24`、原生 Python/C++ `Mitsuba 3.10.0`（Metal GPU）及新一代 `three@0.188.0 + three-gpu-pathtracer@0.0.31 (WebGPUPathTracer) + oidn-webgpu@0.7.1 (OIDNDenoiser)` 跨 4 类混合舞台场景（`M-MORTISE` 燕尾榫 + 宣纸图解、奢华机械表、阳光拱门 GI、CNC 硬件发布会 + D3 声学面板）及 24 帧热帧动画横向实测，实锤新一代 `WebGPUPathTracer + OIDN` 单帧 `3.0–4.6s`、热帧均帧 `2.35s`（含真实动态软影 + CDP 截图）且权重仅 `1.8 MB`。随即全链路落地：
  - 升级 [apps/render/package.json](../apps/render/package.json) 至 `three@0.188.0` 并引入 `three-gpu-pathtracer@0.0.31` / `oidn-webgpu@0.7.1`，内置 Apache-2.0 [rt_hdr_alb_nrm.tza](../apps/render/assets/oidn/rt_hdr_alb_nrm.tza)（仅 `1.8 MB`）；新增纯 ESM [heavy-libs.ts](../apps/render/src/html-runtime/programs/heavy-libs.ts) 消除 `three.cjs` 在浏览器端 `process.emitWarning` 崩溃；
  - 放开 [cdp.ts](../apps/render/src/html-runtime/cdp.ts)、[hardware.ts](../apps/render/src/hardware.ts)、[pen.ts](../apps/render/src/html-runtime/programs/pen.ts)、[audit.ts](../apps/render/src/html-runtime/programs/audit.ts) 与 [localRender.ts](../apps/desktop/src/main/render/localRender.ts) 的多平台硬件 WebGPU 自动探测（macOS `metal` / Windows `d3d12` / GPU Linux `vulkan`，无卡云端 `swiftshader` 自动平滑回退 `forceWebGL: true`）；[three-helpers.ts](../apps/render/src/html-runtime/programs/three-helpers.ts) 升级 `createStudioEnv` 在 `WebGPURenderer` 上返回 `HalfFloatType` HDR 等距柱状贴图兼顾光栅与路径追踪；
  - 新增双模 [pathtracer.ts](../apps/render/src/html-runtime/programs/pathtracer.ts)（`ctx.createPathTracer(renderer, opts)` + `pt.featherCanvas()`）：预览与冒烟审计走 60fps 光栅，硬件 WebGPU 离线导出与风格帧自动跑路径追踪 + 内联 `<script data-rookie-oidn-weights>` 无网 OIDN 降噪（100% 满足 `connect-src 'none'` CSP，非光追作品零体积开销）并跨帧复用 BVH/内核；同步写入 [programs.py](../apps/api/app/tools/video/programs.py) 与 [ARCHITECTURE_NORTH_STAR.md](ARCHITECTURE_NORTH_STAR.md)。真 Chrome `programs.test.ts` **14/14**、Desktop `tsc + build + test` **111/111**、API `pytest` **34/34** 全绿。
- **8 项导演 / DAW / 安全区底座升级（反禁令铁律落地）**：
  - **反禁令工程铁律入典**：在 `CLAUDE.md` 与 [DIRECTING.md](DIRECTING.md) 确立「确定性引擎/编译器 → 工具/DAW 原语与目录 Schema → 正向散文原则与选择谱系」三阶修复优先级，彻底告别靠堆叠 Prompt 禁令打地鼠；
  - **字幕标点确定性清洗与抠像/音效 Schema 治理**：[caption_timing.py](../apps/api/app/editing/caption_timing.py) / [narration_audio.py](../apps/api/app/editing/narration_audio.py) / [revisions.py](../apps/api/app/editing/revisions.py) 在唯一字幕出口自动清洗英文句尾逗号/句号（覆盖 `lines` 与 `cues`，保留 `? ! ...` 与小数/域名）；[subject_matting.py](../apps/api/app/pipeline/subject_matting.py) 回报实测归一化 `subject_bbox` 占位区间；修正 `@rookie/sound-engine` 误导性标签（`pop_droplet` → `harmonic_ui` 等）并在 `search_sfx_library` 暴露 `source_type`（`recorded_foley` vs `synthesized_dsp`）与 `material` 过滤；修复 [style_frames.py](../apps/api/app/chat/style_frames.py) 非风格帧快照回执校验崩溃；
  - **Logic Pro / Fairlight 级 DAW 音频原语**：全栈（Python + `video-spec` + `html-runtime-contract` + `four-bus.ts` + `scene-cache.ts`）上线 5 档淡化曲线（`fade_in_curve`/`fade_out_curve`：`equal_power | log | s_curve | linear | exp`）、出点前暖感厅堂混响尾音（`tail_reverb_ms: 100..2500`，实测切点后余韵 `-17.6 dB` 自然衰减至 `-126.4 dB`）、`role="music"` 多轨自动重叠叠放与原生 `set_transition(kind="crossfade")` 音频等功率交叉淡化（实测中点 `-0.00 dB` 且不污染视觉分片缓存）；
  - **单源平台安全区与交互式真机手机 Mockup**：新增后端 [safe_zones.py](../apps/api/app/editing/safe_zones.py)（`safe_zone_profile`: `auto | clean | tiktok | instagram_reels | youtube_shorts | douyin | xiaohongshu | channels`）贯通至 `SubtitleTrack`、`ctx.safeArea` 与 `preview()` 检测；前端新增 [platformSafeZones.ts](../apps/web/src/lib/platformSafeZones.ts) 与 [PlatformPhonePreview.tsx](../apps/web/src/components/ops/PlatformPhonePreview.tsx)（真机 App HUD / 安全区 / 纯净三态 + 实时播片与文案联动）集成进 `/ops` 发布台与右侧审片台竖屏监看（182 项后端 + 77 项渲染/包 + 49 项 Web 单测全绿）。

**2026-12-28 · LiveBench 双平面导演总谱（Dual-Plane Director's Score）× 故事与情绪三臂盲测实证 × `director_score` 语义投影 × `configure_timeline(look_id)` 闭环整合**
- **故事 × 情绪三臂实验实证（去过度设计）**：面向 `deepseek-v4.1-flash` 跨 3 题材 × 3 臂（9 支剧本）+ `claude-sonnet-5.5` 盲评实测：`Arm 0` 基线 `16.67/20`（`ΔE=6.00`）、`Arm 1` 零新增说教 + 轻量 Beat Spine 结构 `16.67/20`（`ΔE=7.00`，自然度最高 `4.00/5`，无口播 *Rainy Kyoto* 从 `15 → 18/20` 且声明情绪与盲推情绪 100% 吻合）、`Arm 2` 新增 4 条故事张力规则反跌至 `15.67/20`（套路化扣分）。结论：**不新增故事工艺 Skill、不膨胀 `video_editor.j2`**，仅把「时间 × 叙事 × 情绪」收口为 100% 可选、与语音/TTS 引擎解耦的轻量 Beat Spine 持久化字段 + LiveBench 只读语义投影。
- **后端全链路收口与 `look_id` L1 闭环**：在 [editor.py](apps/api/app/chat/editor.py) 补齐 `ConfigureTimelineArgs.look_id`（`_build_configure_timeline_ops` 自动贯通所选 `CuratedLook` 的 `CompositionStyle` / `ColorGrade` / `PostProcessStack` / 默认 `caption_font_id` 且保留显式参数覆盖优先），打通 `ask_user(look)` → `render_style_frames(look_id)` → `configure_timeline(look_id)` → 60fps MP4 完整 L1 确定性闭环；[models/schemas.py](apps/api/app/models/schemas.py) 与 [editing/schemas.py](apps/api/app/editing/schemas.py) 新增全可选 `SceneMaterialPlan` 节拍字段（`story_role` / `emotion_energy` / `breath_or_vacuum_s` / `sound_role` / `motion_beats`）与 `ProgramObject.beats: list[ProgramBeat]`；[output_transcript.py](apps/api/app/editing/output_transcript.py) 为 `**关键词**` 保留词级 `emphasis: true`；新增只读投影 [director_score.py](apps/api/app/editing/director_score.py) 挂载于 `/storyboard` 顶层 `director_score`（含 `visual_look` 色板、`camera_moves`、幕内 `sub_beats`、4-Stem `stem_shift` 语义变化与 HTTP 层剥离臃肿 `ProgramObject.source` 源码，严守 `presentation_digest` 零变动）。
- **LiveBench 双平面导演总谱重构（彻底破除水平 NLE 恐怖谷）× D3 5 信号情绪地平线 × 右侧 16 段实时声场台 × 全站 `@Mention v2`**：
  - **5 信号多模态情绪引擎与 D3 精密渲染**：[semanticTimeline.ts](apps/web/src/lib/semanticTimeline.ts) 将 `buildEnergyCurve` 升级为 5 路真实信号融合（故事与金句重音 `0.34` × 动效与切镜节奏 `0.24` × 配乐能量 `0.28` × 人声语流 `0.14` × 音效瞬态与 `0ms` 真空留白）并保留 4 通道实时分项曲线；新增零依赖纯数学 [d3TimelineMath.ts](apps/web/src/lib/d3TimelineMath.ts)（Fritsch-Carlson `monotoneXPath` / `monotoneXArea` + 1D 同步防碰撞 `relaxLabels1D`）；[CinemaMasteringDeck.tsx](apps/web/src/components/workbench/CinemaMasteringDeck.tsx) 彻底移除下方冗余灰色人声齿条，让暖香槟金（`--warning`）`MonotoneX` 情绪山峰占满 Band 1 全高，叠加导演「意图 vs 实测」斜纹缺口差值带、1D 弹性防碰撞结构锚点（`★ 峰值` / `偏平 · 差值 / 可拉升` / `0.Xs 留白` + `1px` 导引线）、两端对齐中脊实时读数（左 `情绪张力 X.X/10 · 阶段` / 右 `故事 · 动效 · 配乐 · 人声` 实时占比）、精装 `p-[3px]` 内边距 + 暖金描边电影胶片接触表（[videoFrameSampler.ts](apps/web/src/lib/videoFrameSampler.ts) 局部像素变率 2-pass 密采样，竖屏 44 帧 / 横屏 28 帧）；
  - **右侧 3 柱 16 段实时声场听诊台 + 25fps 实时电平驱动**：后端 [storyboard.py](apps/api/app/editing/storyboard.py) 保持旧 `music` 契约零变更并新增 `audio_mix` 透出真实 `gain_db` / `pitch_semitones` / `tone` / `duck_mode` / `key` / `voice_id` / `speed` / `emotion`；[CinemaMasteringDeck.tsx](apps/web/src/components/workbench/CinemaMasteringDeck.tsx) 右侧落地 `人声` / `配乐` / `音效`（全站统一清除「拟音」）3 柱 16 段精密微刻度灯珠阵列，配合 [WorkbenchPane.tsx](apps/web/src/components/workbench/WorkbenchPane.tsx) `Mp4MovieStage` 25fps `requestAnimationFrame` 播放时钟与 `sampleMomentTelemetry` 25Hz 真 RMS 波形/词音节/节拍脉冲采样实现实时流畅跳动，悬停弹出内嵌 16 段 `MonotoneX` 对数频谱轮廓与人声区参照线的反色诊断卡，单击任意一柱直接带声场快照发起 `audio_channel` 批注；
  - **编排镜瘦身、Opus Clip 暖金文稿与全站 `@Mention v2` 统一**：[ChoreographyLens.tsx](apps/web/src/components/workbench/ChoreographyLens.tsx) 接通 5 信号故事角色与暖金张力分、取消正文 `line-clamp-2` 截断并过滤 `syn:`/`Act N` 整幕冗余按钮；[SemanticTimelineDrawer.tsx](apps/web/src/components/workbench/SemanticTimelineDrawer.tsx) 采用官方 AffectUI 阶梯（普通词 `62%`、重音词加粗 `90%`、单 GPU 暖金活动框、`joinsTightly` 修复 `$100,000`/`1.6×` 断行）；[RegionNotePopover.tsx](apps/web/src/components/workbench/RegionNotePopover.tsx) 精简三行齐边对齐（移除语音钮与冗余坐标，提示改为「说说这里有什么问题…」），画面提示条改为默认底部展示、hover 画面平滑滑出避让；全站统一 [MentionChip.tsx](apps/web/src/components/mentions/MentionChip.tsx) / [mentions.ts](apps/web/src/lib/mentions.ts) 24px 单行精密引用芯片（覆盖视频/图/音/文档/网页/3D/成片/裁剪选区缩略图 + 组合多框选不覆盖）并同步修复 `/ops` 真机预载黑屏与返回详情路由。后端契约 13/13、前端 `tsc --noEmit` 0 报错 + LiveBench / Mentions / i18n 对称 **14 文件 85/85** 全绿。

**2026-12-28 · 空间 × 视觉世界横轴：独立开放 `Curated Looks` 策展参考层 × `ask_user(input_kind="look")` 看图定调 × L1 配方贯通（Tool 为主 · 零画风锁死）**
- **开放视觉参考层与零菜单硬编码**：按「9 个内置 Skill 仅守导演与剪辑工艺下限、具体画风归位开放参考层」共识，新增零新表 [visual_looks.py](apps/api/app/catalog/visual_looks.py) 与只读零积分 `search_visual_looks`（对称接入 `PERCEPTION_TOOLS`、`PLAN_READ_TOOLS` 与 MCP `rookie_search_visual_looks`），首批预置 8 套跨明暗/全色轮/多媒介精选 Look 与本地 720×480 WebP 样卡（`apps/web/public/looks/`，总计 ~219 KB）；每条 Look 附经导入期强校验的 L1/L2 `VisualLookRecipe`（hex 色板、`FontId`/`TextStylePresetId`、`ColorGrade`/`PostProcessStack` 光学参数、材质构图、动效阻尼与跨镜不变式）。`video_editor.j2` 仅增半句纯散文工具提示且与 Tool Schema 均保持 **0 具体画风名枚举**，由单测守卫防回归，确保前沿模型永不被锁死在策展样本内。
- **`ask_user(input_kind="look")` 看图定调与 `DirectorLedger` / `render_style_frames` 贯通**：[plan_turn.py](apps/api/app/chat/plan_turn.py) 新增 `_hydrate_option_looks` 严格隔离 `look`/`choice`/`upload`/`music`/`voice` 并校验注水预览；[DecisionCard](apps/web/src/components/ui/decision-card-clean.tsx) 与 [QuestionDock](apps/web/src/components/chat/QuestionDock.tsx) 以纯 AffectUI Clean 单色体系（零 `ring-*`、零临时透明底）渲染 3:2 样图卡片 + 色板圆点，并在下方平等呈现「由导演为你原创全新视觉世界」动作行，同步补齐 `zh.ts`/`en.ts` 对称键；用户选定某张 Look 后自动将 `selected_visual_look` 配方注入下轮上下文，贯通至 `render_style_frames(look_id=...)`（自动继承 L1 色板、调色、光学与字幕字体）及 `DirectorLedger`（`style_anchor` + 可选 `look_id`）。后端定向 78/78、前端 `QuestionDock` + `i18n parity` 21/21 与 Web `tsc --noEmit` 全绿，与另一条「时间 × 叙事 × 情绪」并线 0 文件冲突。

**2026-12-27 · LiveBench 阶段性迭代：纯 AffectUI 单色三层导演协同总谱 × 双向导演标记栈 × 零卸载 A/B 对比 × 连续文稿与横竖屏零空边贴合**
- **审片台核心闭环补齐**：落地双向同步的编号导演标记栈（[directorPins.ts](apps/web/src/lib/directorPins.ts)、[DirectorPinOverlay.tsx](apps/web/src/components/workbench/DirectorPinOverlay.tsx)，与 `ThreadComposer` / `MentionEditor.removeMentionAt` 实时双向联动，锚定视频空间框、文稿、总谱与底部标记托盘）；落地主 `<video>` 零卸载的瞬切 A/B 对比上一版（按住钮或 `B` 键同毫秒对比音画 + 左右分屏卷帘，惰性预热 0 闲置带宽）；[ThreadScreen.tsx](apps/web/src/components/chat/ThreadScreen.tsx) 实时把活跃轮次施工状态广播至右侧审片台顶栏与微光扫描线。
- **Opus Clip 连续无框文稿 + 统一 40px 播控总线 + 横竖屏紧贴**：[SemanticTimelineDrawer.tsx](apps/web/src/components/workbench/SemanticTimelineDrawer.tsx) 重构为不分幕无套娃卡片连续提词流 + 单 GPU 滑动词 Tab 胶囊（配合 `<video>` `seeking` 过滤与点击乐观锁消除回弹闪烁）+ 悬停词同步透视高亮底部总谱；[WorkbenchPane.tsx](apps/web/src/components/workbench/WorkbenchPane.tsx) 合并双层重复播控条为通栏 40px 统一中枢，并按真实画幅对称收紧（横屏上区高度紧贴 16:9 画面消上下黑边，竖屏左栏宽度紧贴 9:16 画面释放宽幅给文稿）；[output_transcript.py](apps/api/app/editing/output_transcript.py) 补齐 `meta.transcript` 词轴回落。
- **纯 AffectUI 单色三层协同总谱与分轨 AI 思路浮卡**：[CinemaMasteringDeck.tsx](apps/web/src/components/workbench/CinemaMasteringDeck.tsx) 与 [studio.css](apps/web/src/studio.css) 彻底回退至原生 AffectUI 单色阶梯（清零自定义彩色轨道与大字号宽字距 `font-mono text-meta` 违例），收敛为左缘对齐的 `动效`（真实叠层可读胶囊，过滤主视频假切入）/`画面`（[videoFrameSampler.ts](apps/web/src/lib/videoFrameSampler.ts) 24 帧多帧接触表）/`声景`（人声波纹 + 配乐情绪曲线 + 0ms 斜纹留白 + 拟音落点 + 26 段单色 `dB` 电平柱，过滤 `act_N` 工程号），悬停各轨弹出分轨 AI 剪辑思路浮卡；Web `tsc` 0 错、12 个测试文件 **92/92** 全绿。下一阶段将在独立会话中从第一性原理重新手术刀级审视 LiveBench 的用户真实修改需求与「叙事 × 情绪」表达形态。

**2026-12-26 夜 · Creator Ops 2.0 极简闭环重构 × Studio 成片一键回流分发 × 三轨真 AI 全覆盖 × Desktop Pro 过稿前免费商业边界**
- **桌面端导航 4→3 收口与扁平 3-Tab 运营台对齐 `UI_GUIDELINES`**：按「AI 时代剪映」减法哲学将桌面侧栏收口为 `首页 /home` | `资产库 /assets` | `运营台 /ops`（合并 `/automations` 重定向至 `/ops?tab=intel`，`授权本地目录` 迁归 `/assets?tab=local`，清理 `DesktopCommandSearch` 残留 `/presets`）；[/ops](apps/web/src/routes/_app.ops.tsx) 压平为 3 个零嵌套一级域（`社媒分发` | `巡检与选题` | `数据复盘`），将品牌档案与合规护栏收纳为顶栏 `BrandProfileDialog`（持久化 SQLite `banned_words_json`/`guardrails_json`，清退悬空 `localStorage` 玩具框）；[StudioSidePanelContext.tsx](apps/web/src/components/StudioSidePanelContext.tsx) 升级单一动态 48px 右栏顶栏，全面清除 `border-border`、临时透明度、硬编码霓虹色值与手写字号，数据图表统一采用 `var(--chart-1..5)` 与 `thin-scroll` 横滚规范。
- **Studio → Ops 成片直通、单作品发布包与三轨真 AI 引擎**：审片台 [WorkbenchPane.tsx](apps/web/src/components/workbench/WorkbenchPane.tsx) 播放器顶栏与 `/assets` 导出视频预览新增桌面端「发往社媒」入口，主进程 [cloudStaging.ts](apps/desktop/src/main/ops/cloudStaging.ts) 自动下载缓存云端 Output MP4 与封面 PNG 至 `ops-media/<outputId>/`、提取真实 `SubtitleTrack` 台词与分镜摘要并按画幅智能预选平台；`publications.batch_id` 将同一成片的多平台分发单聚合为「单作品发布包」，支持内联字数/禁词护栏校验、「AI 一键缩字修辞」与按节拍一键批量 Chrome 预填（严守人工最终点击发布铁律）；新增 [ops/ai.ts](apps/desktop/src/main/ops/ai.ts) 统一调度本机 CLI / BYOK（0 积分）与云端模型，全面驱动多平台母语文案改写、对标爆款批量拆解及周度数据复盘（直接产出可一键进 Studio 开拍的下期改进选题卡）。
- **追踪源统一调度、零工程树污染与 Desktop Pro 商业预埋**：[ScoutingInboxSection.tsx](apps/web/src/components/ops/ScoutingInboxSection.tsx) 统一承载 7 平台对标账号（新增 `watchlist_accounts.cron_expr` 定时巡检）与关键词社区巡检，移除后台巡检自动调 `POST /api/v1/projects` 建空白工程的污染逻辑，补齐 `viral_items.project_id` 持久化与选一等模板一键开拍；新增 `syncAllCreatorMetrics` 一键同步全平台数据并自动将命中待确认单晋升为 `published` + 回填作品链接；锁定 Desktop「过稿前（`submit_proposal`）本机模型 0 积分免费共创，定稿开工（`record_creative_decision`）二选一无缝切云端 API 或开 Pro」商业边界并预埋 [entitlements.ts](apps/web/src/lib/entitlements.ts)（冷启动期默认放行），同时清零 `apps/desktop` 全部 `tsc --noEmit` 类型债，Desktop 30/30 Ops/Tasks 单测与 Web `tsc` + 34/34 Ops/Assets/Studio/i18n 单测全绿（详见 [Desktop 架构合同](tasks/desktop-app.md)）。

**2026-12-26 晚 · 导演系统提示词 v4 纯散文重写 × 全色轮视觉去偏 × 单会话模型持久化 × Worker GPU 亲和崩溃根治 × 补丁式单测清理**
- **系统提示词 `video_editor.j2` v4 纯散文五章重写（去菜单、去黑名单、去反例穷举）**：彻底淘汰 39 KB 历史补丁拼接版与易引发打补丁惯性的文本子串锁，重写为连贯克制的纯散文五章架构（`# 角色与对话方式` → `# 创作观与审美标准` → `# 创作台理念：AI 时代的剪映` → `# 协作与制片流程` → `# 诚实与边界`，0 `**` 星号、0 XML 标签泄露）：明确世界最高作品标尺、项目资产先于时间线片段的非线性剪辑台理念与 AE/PR/FCP/DaVinci/DAW 五套专业能力、全色轮平等开放视觉世界（移除历史风格菜单与「老三样」黑名单）、蒙版/遮挡与流动影像呼吸（取消「每帧都像海报」僵化压迫、确立四角默认纯净留白原则且不穷举角标范例）、主动 `search_web`/`read_web_page(visual=true)` 考据与 `.glb`/图库/贴纸取材、以及在「打开 AI 之前」聊天与编导稿双端把故事主线与情绪弧线讲透。
- **两段式零摩擦共创提问 × 声音计费时序理顺 × 5 片 + 3 轮 v4 真机实证**：开放宽题首轮 `ask_user` 拆分「切口/选题」与「视觉世界」独立选择题，默认方案一律落于问题卡 `recommended_id`/`default_path`（禁止正文罗列默认参数清单），首轮前不预读后台施工工艺包；方向确立后二轮灵活对齐配乐（2–3 现成曲库 + 定制原创含诚实积分提示 + 无配乐）、旁白（2–3 纯声线示例 + 无旁白 + 前端自动补「用我自己的声音」现场录制，全面移除声音 `use_for` 场景池与物理删除圣诞曲目）及未定画幅×篇幅；明确**过稿前 0 积分定方向、定稿开工后按最终台词与总时长正式生成全片 TTS/原创配乐并透明计费**；补齐 Desktop CLI（`cli:agy`）支持 `inline=true` 同源续跑。真机 `cli:agy:gemini-4-neon-high` 5 支完整成片导出 + 3 轮 v4 风格帧实测验证：暗室深空 3D 光学、暖白博物志、手工微缩与撞色版画自然并存，`ask_user` 全链路命中且风格帧实图达标。
- **P0 后台 Worker 崩溃根治、单会话模型绑定与过时单测大清理**：实测中暴露的 `extract_subject` 25 分钟卡死根因定位为 `media_jobs.py:_recent_gpu_affinity_kind()` 查询不存在的 `MediaJob.updated_at` 列导致 `worker._tick()` 每 2 秒抛 `AttributeError` 中断全循环，已改为 `MediaJob.created_at.desc()` 并补单测回归，Worker 恢复秒级调度；`tool_loop.py` 软着陆宽限改为 `min(60.0, turn_timeout_seconds)`；落地每条会话独立持久化 `chat_model` 与 `reasoning_effort`（防多会话测试串模型）并恢复侧栏未读信号蓝点样式；彻底删除补丁式文案子串单测（`test_wave5b_ask_guidance.py` 等）并同步清理 14 项遗留已删字段（`STYLE_PRESETS`/`preset_id`/`backdrop_style`/`POST_PROCESS_CATALOG`）过时单测，纯单测 + `video-spec` + Web `tsc` 全绿。

**2026-12-26 · LiveBench v2 工作台审片重构 + 一等模板闭环与 AffectUI 弹窗重构 + Rookie Desktop 统一多语言/原生录屏**
- **LiveBench v2 两态审片工作台（「人话版时间轴」+ 统一上下文批注）**：彻底移除伪专业 3 层阶梯动效、◆ 关键帧、假 VU 表与此刻生效卡，收敛为「默认纯净看片 → 按需展开人话文稿（优先校对 `SubtitleWord`，半开区间 `findActiveWordIndex` + `+5ms` 定位根治点词错位，清除冗余行内胶囊与段落批注钮）+ 只读故事×情绪节奏带（多段 `music_clips` 拼接能量曲线、留白窗与音效钉）」；统一画面点选/框选、文稿划词与节奏带选段共用单一防裁切浮层批注框（内嵌 0 积分语音口述、区间试播、Enter 攒单 / `⌘↵` 直发与静默多模态上下文快照）；优化 16:9 横屏展开态上下 `50%/50%` 比例（视频容器面积减半、底部舒展节奏带可拖中缝）与 9:16 竖屏左右分栏；修复无 Tab 打开工作台直达 Workbench Home、Desktop 顶栏空白区窗口拖拽、对话 Markdown 视频/时点链接自动起播（含 Live Draft `seek+autoPlay` 竞态修复）、3+2 渐进式 Spotlight Tour（覆盖框选 / 展开详情 / 存为模板 + 文稿 / 节奏带）以及 [PublishTemplateDialog.tsx](apps/web/src/components/workbench/PublishTemplateDialog.tsx) 按 AffectUI Clean 原生 `Dialog footer` / `TextField` / `TextArea` / 全宽 `SegmentedControl` / `Checkbox` / 可折叠高级选项全面重排。
- **`CompositionTemplate` 工程底座与改版发布闭环**：打通 `ProgramObject.template_vars`（渲染侧只读 `ctx.vars`，一套母版共用中英文文案不拆双份）、`video_slots` 提取、`audio_carrier` 自动恢复原声与 `duration_sync_slot` 时长对齐；升级 `POST /api/v1/templates` 支持携带 `template_id` 原地覆盖发布并自动保留未覆盖的 `visibility`/`duration_sync_slot`/`include_public_sample_copy`（显式传 `""` 可清空），`GET /api/v1/templates` 与 `/workbench` 分别补齐宿主工程链接（`source_project_id`/`source_conversation_id`）、`video_clip_ids` 与关联模板，`_clip_facts`/`inspect_clip` 透出 `template_vars`；前端新增 [PublishTemplateDialog.tsx](apps/web/src/components/workbench/PublishTemplateDialog.tsx)（Workbench 播放器顶栏自动切换「存为模板 / 覆盖模板」）并在 `/assets` 模板标签页落地一键套用、查看槽位与跳回宿主母版工程改版覆盖，清退已下线 `holiday-2026-story-journal`。
- **Rookie Desktop 统一多语言、macOS 原生录屏与本机资产库**：新增 [i18n.ts](apps/desktop/src/main/i18n.ts) 统一 Tray、macOS 应用菜单、录屏浮层与系统通知语言，自动同步 `repurposer-lang` cookie 并经 `app.setLocale` 实时刷新；修复 `app.getPath("videos")` 崩溃与打包态 `LocalRenderService` 仓库根解析；落地 macOS `⇧⌘6` 透明虚线框选录屏（独立分区 `rookie-recorder-overlay`、仅保留系统原生 TCC 权限弹窗、麦克风权限与 `ffmpeg` 封装完整度校验）+ `LocalRecordingsLibrary`（`127.0.0.1` 256-bit 启动令牌 `206 Range` 播放与封面提取），录屏静默入库至 `/assets?tab=local`（并置顶合并进「全部」）支持直接播放、访达定位、删除与一键带入首页新对话，Desktop 全套单测 **104/104**、Web `tsc` 0 报错与资产库/模板单测全绿。

**2026-12-26 · 「AI 时代剪映」声音系统深度加固 × 自托管语音 2.0（Qwen3-TTS + ForcedAligner）× 5 片实证止血 × 单卡 4090 亲和排队**
- **架构减法与四总线声学止血**：确立 [产品北极星](ARCHITECTURE_NORTH_STAR.md)「重审 AE / PR / FCP / DaVinci 20% 核心能力，做 AI 时代的剪映」原则；移除空壳 `harmony_cover` 与破坏性烘焙 `generate_music.vacuum_windows`（收敛至唯一 `studio_auto` + 时间轴 `AudioObject.vacuum_windows`），彻底物理删除 4 首圣诞曲目聚焦 26 首现代纯器乐；四总线 v2 落地零首拍偏移无缝循环（保留 `[0..150ms]` 曲头 + `qsin` 接缝）、与 `audio.gain`/`audio.pan` 解耦的等功率对数淡化（`afade qsin/iqsin`）、以及 Track A 扩展观测（`abrupt_ending`/`loudness_arc_10`/`max_silence_gap_s`/`music_clips`）。
- **自托管语音 2.0、5 片 Trace 实证止血与单卡 4090 并发排队**：上线 `services/voice-gen/`（`Qwen3-TTS-12Hz-1.7B-Base` x-vector 去口音复刻 + 原生 `<#pause#>` 精确静音拼接 + `Qwen3-ForcedAligner-0.6B` 50ms 词轴直落 `READY` 态 `NarrationAlignment` 零二次 Whisper 转写，**2 积分/次**，支持 `Accept: application/x-ndjson` 12s 保活流与 524 长稿自动按句分段拼接）；修复 5 支实测成片暴露的 `load_audio_profiles` 跨桶/惰性计算与 `measured_narration_cues` 读数词轴容错；针对 `sabma` 单卡 4090（24 GB VRAM）+ 15.54 GiB WSL2 RAM 落地显存智能水位共存/驱逐、`HDemucs` 卸载回 CPU 与无状态 Postgres `MediaJob` 单卡亲和队列（实时向前端回报 `queue_position`/`estimated_wait_seconds`）。
- **防电子怪声护栏、原生声线交互与品牌图标**：LLM `insert_sfx` 通过 `SkipJsonSchema` 隐藏底层 `graph`/`params`/`tune`/`seed` 杜绝盲调电子怪声，Studio `SoundLab` 收口为 7 根安全护栏滑块并柔化 `tune.ts`（移除 `punch_pct` 失真 `drive`）；`ask_user` 放开 Agentic 3 选项自由组合并将「无旁白 / 旁白音色 / 现场录制我的声音」收拢进单一 `voice` 选项行；Composer `ModelPicker` 换装官方 `Qwen` / `OpenAI Whisper` / `ACE-Step` 品牌图标；`formatElapsed` 读秒跟随系统语言汉化。

**2026-12-25 · AI 原生配乐与可控 DAW 首版（ACE-Step 1.5 + 0.35s 4-Stem 分轨编排 + `vacuum_windows` + 9 积分生产 API）**
- **零恐怖谷自托管音乐引擎 + 生产真实计费接口**：新增 `services/music-gen/` RTX 4090 内网 GPU Sidecar（`http://music-gen:8001`，零宿主机端口暴露，复用 `rookie_music_models` 持久化权重卷），落地「干净扩散（`studio_auto`：`ACE-Step 1.5 SFT 40-step + 1.7B LM`）→ `0.35s` `torchaudio HDemucs` 4-stem 分轨 → 0ms 确定性推子与听觉真空」管线；生产暴露真实接口 `POST /api/v1/music/render`（常规鉴权 / `rookie_...` API Key + `billing.py` 原子扣费 **9 积分/首**，`\$0.06 × 1.5 × 100`）与 `POST /api/v1/music/separate`（**0 积分**）；本地开发无 GPU 时自动回落走生产真实计费接口；Composer `ModelPicker` 接入 `ace-step-1.5`（9 积分/首）与 `minimal-underscore-v3`（0 积分）。
- **LLM 音乐制作工具面与全栈 `vacuum_windows`**：升级 `generate_music` 支持 `keyscale` / 逐幕 `acts[]` / `seed` 并自动将 4-stem 持久化在 `Music.meta["stems"]`（零新表）；新增 `arrange_music`（0 积分、0.2s 确定性按幕重编任意生成曲目或曲库歌曲并支持 `clip_id` 原地热替换）；全栈贯通 3 模式 `vacuum_windows`（`hard_stop_keep_tail` / `full_vacuum` / `lpf_dive`，2026-12-26 起唯一收归时间轴 `AudioObject`）覆盖 Pydantic/Zod 协议、`video-spec`、`html-runtime-contract`、FFmpeg 四总线 v2 混音与 `measureFourBuses` 实测回报及 WebAudio 实时预听。
- **品味收缩与双端联合 Trace 对齐**：默认策展曲库清理 4 首圣诞节日曲目（2026-12-26 已彻底物理删除），聚焦 26 首现代纯器乐；`tool_loop.py` 与 `preview.py` 将 `bus_lufs` / `bus_snr` / `midband_clash_lu` / `masking_codes` / `vacuum_windows_measured` 与 `generate_music` / `arrange_music` / `insert_audio` / `edit_audio_clip` 汇总进统一 Turn Trace，与画面/导演侧共查同一份 Desktop 实片 Trace（详见 [统一音频与 AI 原生 DAW 架构](MUSIC_ARCHITECTURE.md)）。

**2026-12-25 · 2027 故事 × 情绪导演架构重构 × 品味收缩（13→9 Skill & 5-Tab `/home`）× Desktop/Cloud Trace 对齐**
- **根治口播「左右互搏」· L1–L4 四层减法重构**：基于 9 支真实动态 MP4（3 支黄金标杆 + 3 支改前成片 + 3 支矫枉过正成片）逐帧对照诊断，彻底清除 `video_editor.j2` 口播豁免与「轻悬浮/生活意象/四态配额」一维形容词诱导，确立 **故事推进 × 情绪弧线（Story × Emotion）** 为 System 级唯一驱动主轴（L3 仅增 1 句情绪门控物理动画触发与实拍高对比字幕引导，两处 SHA-256 锁定区 0 字节触碰）；L2 `DirectorDocument` / `DirectorLedger` 升维至故事×情绪双轴并新增 `time_window` / 可选 `staging_mode`；L1 新增 `insert_visual.match_clip_id`（0.00px 原位抠像精准换景）与 `>4s` 全屏静图 `still_warning`（批内 `extra["warnings"]` 透传）；`reviewer.j2` 补齐人脸透明叠化重影、静图幻灯片、中段视觉死水/蚊子字与白墙抠像发飘 4 项动态视频硬检。
- **内置 Skill 极致收缩（13 → 9 正交核心）**：退役 4 个重叠/低品味 Skill（`narration-and-evidence-craft`、`editorial-art-direction-craft`、`feed-performance-ad-craft`、`christmas-cinema`），将 `talking-head-craft`（v3.0.0，28 行）与 `visual-acting-and-spatial-craft`（v3.0.0，22 行）深度瘦身归零 API 签名，保留 **3 个 Public**（`minimalist-product-ad` / `beat-vlog` / `reference-recreator`）+ **6 个 Internal**（`talking-head-craft` / `visual-acting-and-spatial-craft` / `viral-storytelling-craft` / `data-visualization-craft` / `kinetic-typography-craft` / `montage-and-compositing-craft`），全部摘要 ≤ 152 字零截断。
- **Cloud + Desktop CLI 全链路故事 × 情绪 Trace 对齐**：打通 `desktop_cli_loop.py` 与 `tool_loop.py` 共享 `_tool_span_debug` + `_parse_observation_json`，完整记录 `freeze_director_ledger`（`rhythm_axis`/`style_anchor`/逐幕 `scenes`）、`submit_proposal`（标题/提纲/摘录）、批量 `load_skill`、`insert_visual`（`match_clip_count`/`warnings`）、`set_subtitles`、`insert_audio` 与 `review_video`；`prompts.py` 注入 `active_skills` 与 `director_ledger` 摘要，`turn_trace.py` 在 `.summary.md` 顶部自动汇总 `## Story & Emotion (Director Spine)` 供视觉与 DAW 音频双端共看同一份 Desktop Trace 排障。
- **品味收缩落地产品层 · `/home` 5-Tab 扁平化与样片清退（39 → 13）**：对标 Pexo 工作台视觉纯净度并砍掉杂货品类，新增迁移 `n1a16_curated_five_tab_showcase` 清退 26 支过时/节日/旧版样片并保留 13 支精选基线；[DemoGallery.tsx](apps/web/src/components/home/DemoGallery.tsx)、`copy.ts`、`zh.ts`/`en.ts` 与 `docs/RECIPES.md` 切换为 **5 个扁平一级 Tab（`精选` | `模板`[无品类] | `创作者` | `产品与广告` | `动效与图解`，0 二级子 Tab）**；同步清理 34 条退役 `TextObject`/旧词条单测，全量后端单测 **1,197/1,197** + 前端画廊/Landing 单测 **32/32** + `tsc --noEmit` 全绿。

**2026-12-24 晚 · Three.js TSL/后处理/影棚光场全面解放 × 自主 `search_3d_models` (.glb) 工具 × 字幕几何与缓存根治**
- **L1 字幕几何防呆 + 场景缓存字幕漏算根治（`0cdc6b5d`）**：`subtitle-layer.ts` 落地四项确定性守卫（拦截 CSS 反向 `[v,h]` padding 并钳制纵向留白、Full-radius 胶囊左右弧帽安全留白、1080p 双语副行 `>=27px` 兜底、多 `<span>` 行级合并 `Range` 收缩贴合根治 `text-wrap: balance` 宽空边）与柔化 `0.18` 毛玻璃边框（`e4483a89`）；`scene-cache.ts` 补齐场景重叠字幕 cues 与样式入哈希，彻底消除只改字幕命中旧缓存片段隐患；L4 减法清理 `data-visualization-craft` / `editorial-art-direction-craft` 静态展板页眉冗余暗示。
- **Wave A · L1 解锁 Three.js 完整渲染能力（`three@0.185.1`）**：
  - 解除 `audit.ts` / `pen.ts` 历史白名单枷锁，原生开放 `three/tsl`、`three/webgpu`（`await ctx.getWebGPURenderer()` 确定性 WebGL2 后端 + `bloom`/`dof`/`chromaticAberration`/`film` 节点）与 `three/addons/*`（`EffectComposer` / `UnrealBloomPass` / `BokehPass` / `OutputPass` / `RoundedBoxGeometry` / `mergeGeometries` / `GLTFLoader`）；
  - 升级 `ctx.createStudioEnv(renderer, preset?)` 支持 `studio` / `warm_gallery` / `obsidian_rim` / `daylight_softbox` 四档棚拍光场；
  - 攻克两项真机硬坑：① 严守 `connect-src 'none'` CSP，`.glb` 二进制内联进 bundle 后由 `GLTFLoader.parseAsync` + `TextureLoader` 离线解码，完整还原 PBR 贴图绝不退化素模；② `getThreeRenderer`/`getWebGPURenderer` 对跨帧新建 `<canvas>` 无损复用热 GPU 上下文并原地替换 DOM，彻底根治 `WEBGL_lose_context`。
- **Wave B · L2 自主 3D 模型工具 `search_3d_models` + 共享 `model_3d` 资产层 + 真 LLM 端到端实测**：
  - 新增 `models3d.py` 与单一双态工具 `search_3d_models`（自动暴露 MCP `rookie_search_3d_models`，过稿前可用、零积分）：免 Key 默认接通 **Poly Haven** 522 个 CC0 PBR 扫描模型（服务端自动把 1k glTF + 贴图打包为单文件离线 `.glb`），并预留 **Poly Pizza** / **Sketchfab** Token 自动启用槽位；浏览附带 `#0..#7` 视觉接触表供 LLM 肉眼选型，导入后存为项目共享 `SourceSnapshot(kind="model_3d")` 经 `ctx.models[id].clone(targetSize)` 自动归一化居中贴地调用；
  - 同步更新 `PROGRAM_STAGE_MEDIUM_CONTRACT` 唯一事实源；真 LLM（`DeepSeek-Flash`）端到端实测自主搜出并导入 `polyhaven:Camera_01` 一次渲出带皮革/露铜/镜头刻字的博物馆展台相机 + TSL 虹彩菲涅尔有机核心与发光涟漪水面；Render 22/22 + Contract CSP 7/7 + Backend 30/30 全绿，`video_editor.j2` 两处 SHA-256 红线完好。

**2026-12-24 · Milestone 2 架构减法 × 实拍口播/跨题材原语升维 × 3 支 60fps 真实 MP4 验收闭环**
- **L1 确定性传感器 + L2 物理诚实 SSOT 契约 + 过时门禁拆除**：
  - **三载体平权 SSOT 与双轨感知**：`programs.py` 抽取唯一 `PROGRAM_STAGE_MEDIUM_CONTRACT`（精确标注 `ctx.getThreeRenderer(canvas?, opts?) -> THREE.WebGLRenderer`），清除 L3/L4 全部题材→技术栈绑定与数量配额；接入实时 `search_web` + 只读 `read_web_page(visual=True)`，退役 `analyze_brand`（CSS `brand_palette_facts` 下沉至 `prepare_video_materials`）；`creative_review` 解绑过稿前项目级共享备料，根治 `media_guards` 语音否定正则误杀与 `unresolved` 批准死锁；`tool_loop.py` 失败重试静默 `interim_prose` + 前端会话原子交接根治侧栏闪跳。
  - **`set_sequence` 实拍主干原子原语 + 舞台平权 + 风格帧同源真字幕预览**：新增 `set_sequence`（已接入 `WRITE_TOOLS` 与 Desktop/API MCP `rookie_set_sequence`）一次原子排轨连续实拍片段（可选 `snap_to_valleys` 词轴气口防吃字、推近自动眼线 Y 补偿、原生 `j_cut_s`/`l_cut_s`、切点转场与 `source_s → timeline_s` 映射）；`insert_visual` / `insert_program` 对等支持 `layer="main"|"overlay"`、语义 `clip_id` 同轮联调、声明式 `enter`/`exit` 揭幕过渡与精确正圆 `pip_circle_tr/tl/br/bl`（`framed-media.ts` 补矢量 `clip-path` + `isolation: isolate` 彻底消除圆窗边角杂影）；`mask-layer.ts` 修复 5 组基础蒙版 `feather_px` 与静态 `progress`；`render_style_frames` 接入可选同源 L1 `SubtitleTrack` 预览（`subtitle_style` + `subtitle_lines`）与 `dom_telemetry` 竖屏底部 22% 侵入检测；`extract_frame` 支持 `timestamps_seconds[1..8]` 批量抽帧，`word_window` 扩至 600 词、`load_audio_profiles` 扩至 180s，`PlanAskArgs` 自动派生顶层 `question`；`DirectorLedger` 放宽至 640 字、`set_transition` 相同配置幂等放行；Desktop `LocalMcpBridge` 转发超时从 Node 默认 5 分钟升至 30 分钟，彻底根治长视频 `export_video` 客户端假超时空转。
  - **真机端到端实测与回归验证**：在 Desktop `cli:agy:gemini-4-neon-high` 连续跑通 3 支 1080p@60fps 真实导出 MP4——`0a078e5f`（75.2s 口播《为什么刷手机越刷越累》）、`ef2d77ee`（76.5s 科普双语字幕《Diffusion vs. Text-Based Models》）、`7c3ac33f`（75.5s 科普《How AI Reads Context》），FFmpeg EBU R128 实测 **3/3 精准命中 `-16.0 LUFS` / True Peak `-2.0 dBFS`**；后端定向 82 项、Desktop 92 项、Render 8 项与 Web `tsc` 全绿，`video_editor.j2` 两处 SHA-256 红线完好。
  - **8 案编导稿/风格帧实证解剖与 Stage 1 L1/L2 工程加固**：完成面向普通用户模糊需求的 8 案（竖屏/横屏口播、Mira/Raycast 官网宣传片、Lost in the Middle 双语科普、PDF 高管汇报、30s 高燃快剪、手绘熵增科普）41 张风格帧与全量 Trace 解剖，并落地一揽子 L1/L2 加固：① 网页抓捕总预算由 `90s` 升至 `120s`（`web_capture_timeout_seconds = 120.0`），重构 `_capture_visuals_with_policy` 为**首屏/分段视口优先 + 分阶段软预算截断**，消灭重型官网因 2× `full_page` 拖超时导致颗粒无收与空错误日志，并经 `capture_warnings` 诚实区分 `screenshot_timeout` 与反爬；② `cdp-renderer.ts` 新增 L1 `subtitle_canvas_clash` 传感器（对与 `[data-subtitle-plate]` 相交的 `<canvas>` / WebGL 区域做 `128×32` 离屏灰度梯度与对比度跨度检测），补齐 `dom_telemetry` 对 3D/Canvas 字幕穿帮的盲区；③ 对齐 `StyleFrameSubtitleStyle` 与 `set_subtitles` 的 SSOT 上限（`background_radius <= 999.0`、`line_height <= 2.5`），衔接 `subtitle-layer.ts` `0.18` 柔化毛玻璃边框、倒置 padding 纠偏、多行胶囊精确 shrink-wrap 与 `scene-cache.ts` 字幕哈希；④ `VisualShot` 诚实标明 MiniMax `image-01` 1,500 字符上限并在 `editor_media.py` 自动按词边界保真压缩至 `<= 1480` 字符（消灭 `code=2013` 重跑）；⑤ `prepare_video_materials.material_targets` 批上限由 `4` 扩至 `8`，`BriefQuestionItem` 自动将纯字符串选项归一化为 `BriefQuestionOption`。

**2026-12-23 · Milestone 1 完工与真机端到端验收（`SubtitleTrack` 上线、彻底退役 `TextObject`、`acoustics.lufs` 校准闭环）**
- **Milestone 1 已全栈交付并跑通 45s 竖屏 E2E 成片（详见 [2027 架构与字幕层重构合同](tasks/subtitle-track-and-2027-editing-arch.md)）**：
  - **彻底退役 `TextObject` → 一等公民 `Timeline.subtitles`（`SubtitleTrack`）+ `set_subtitles` + `ctx.subtitles`**：全栈移除 `TextObject` / `insert_text` / `edit_text` / `CaptionDerivation` 与旧 `text-layer.ts` / `text-paint.ts`，升维为顶层唯一结构化字幕轨（1 份全局样式物理杜绝字号与位置漂移；`dark.glass` 解耦为圆角毛玻璃矩形 `box`，任意半透明底板正交启用 `backdrop-filter: blur(14px)`；`width: fit-content` 紧贴文字、区间 `[start_s, end_s)` 互斥零空框残留；`set_subtitles` 一次调用自动跨全部多段 dialogue 拼词轴对齐单/双语字幕与 `**关键词**` 高亮，第 2 行高亮自动加粗 `fontWeight=700` 保持全不透明度；`render_mode="program"` 向 `ProgramObject` 注入只读 `ctx.subtitles`；局部预览 `project_video_scrub`、审片词轴 `review_evidence.py` 与 `rhythm.speech_words` 全链路打通）。
  - **三项同步底座提效与音频根治**：① `inspect_clip` 升级支持批量 `clip_ids[1..24]`；② `update_steps` 触发规则升级为任意 ≥3 阶段跨工序任务（覆盖 0→1 新片与老片重度返工）；③ 在 `preparation.py`（`_snapshot_audio_bytes` / `snapshot_music_track`）与 `music_preparation.py`（`prepare_programmatic_music` / `prepare_minimax_music`）统一实测并落盘 BS.1770-4 `acoustics.lufs`，真实导出 MP4 实测达到 `-16.0 LUFS` / True Peak `-1.9 dBFS`，彻底根治语音掩蔽。
  - **真机端到端实跑验收**：项目 `c583d95f-ee70-476a-8e0f-a3e4186cae9b`（Output `cae21009-96a3-535c-a662-6a306099dab3`）零禁令一次命中 `set_subtitles`（155ms，跨 6 段旁白对齐 15 条中英双语字幕），重度返工自动触发 `update_steps` 与按步播报，0 失败导出 1080×1920@60fps 45s MP4。后续重点观察：对比同简报前后两版成片（`0233a31c` vs `c583d95f`）的视觉美术与镜头表现力差异，并推进 Milestone 2。
- **同日早些合入的实拍修复与体验收口（`658b6c4c` + `2afacccb`）**：
  - **上下文容量与按需音频加载**：修正 DeepSeek 1M 上下文窗口容量与前端极简 `xxk/1m` `ContextRing`；`project_context` 音频瘦身并新增批量按需工具 `load_audio_profiles`（与 `load_skill` 同构）；`ensure_font_resources` 进程级缓存 + 风格帧超时延长与并发限流。
  - **余额透支与即刻停机、精确计时与支付展示**：对话 token 允许负余额结算并在余额不足时对 `CreditsInsufficientError` 立即硬中断（不再静默降级继续空跑）；独立单工具流式计时与亚秒级显示（`0.1s..0.9s`），续跑封口防止陈旧时间戳污染计时；Stripe 充值弹窗改为窄符号 `$`；隔离 Worker 不再抢占或误杀 Desktop `cli:`/`local:` 中继会话；真人口播默认优先「纯人声 + 克制拟音（零 BGM）」。
  - **按 Step 汇报门控**：多步 Roadmap 建立后仅在调用 `update_steps` 切阶段时输出过渡旁白（无 Roadmap 轮次 100% 保持原样）。

**2026-12-22 晚 · 「不破不立」下一代创作引擎全栈升维 + 音频重构 + `b.ai` 多模型网关**
- **P0 状态机自愈、批处理提速与播放器抛光（Wave A1）**：彻底根治失败/中断轮次后提案消费与断点续跑锁死（`creative_review.py`/`video_turn_seats.py` 放开任意话术续跑、`decide()` 幂等重申、`_turn_decision_committed()` 诚实置位 `decision_committed=True`、答完 `ask_user` 后首拍拦截零工具空头预告）；`insert_audio` 批内自动先落人声/音效再铺底床音乐；`tool_loop` 落地确定性批优先级调度（状态 → `record_creative_decision` → 写轨 → `preview` → `review_video` → 延期 `export_video`）；`review_video` 补帧传 `picture_only=True` 跳过重复混音；`OutputDeliveryCard` 改为 `rounded-lg` + `::after` 顶层微描边彻底修复左缘构图切尖感。
- **单一全能 HTML 舞台、对象模型减法与影棚级 Three.js PBR（Wave A2）**：不破不立移除 `program_kind` 四分与 `ShapeObject` / `insert_shape` / `edit_shape` / `path.reveal`（视觉对象收敛为 5 个正交实体：`video`/`image`/`text`/`program`/`adjustment`）；精简 `TextObject`（仅留 `box`/`pill`，移除 `finish`/`text_path`）；所有 `ProgramObject` 统一为全能 HTML `<div>` 舞台，新增 browser-safe AST `heavy3d.ts` 自动识别 3D、`ctx.getThreeRenderer()` + `ctx.createStudioEnv(renderer)`（一键 `RoomEnvironment` IBL + `ACESFilmicToneMapping` + `PCFSoftShadowMap`）、32×18 `<canvas>` 非全黑像素审计探针，以及 `tailwind.ts` 无 `class` 快速跳过。
- **通用 `blur_px`、真 3D 时间线舞台与统一单手势像素标注（Wave B1）**：全视觉对象新增 `blur_px`（`0..60`，支持 `filter.blur` 动画）与 `transform.z` / `camera.z` 真 3D 空间舞台（`has3DStage` + `preserve-3d`，背景与调色安全移出 `worldContent` 防压扁）；Live 预览与导出 MP4 彻底统一为单手势 Frame.io 像素坐标标注（点击 `<6px` 插点 / 拖拽 `>=6px` 框选，移除双按钮与前端 `hitTest`）；在 `visual-acting-and-spatial-craft` 与 `video_editor.j2` 非锁定区补齐「2D/3D 维度分配」导演心法。
- **审片只读传感器与 PDF 自动页图快照（Wave B2）**：`/preview-frames` 新增只读 `dom_telemetry`（小字/裁切/重叠/前景占比），`preview.py` 新增 PyAV `motion_energy_telemetry`（静帧发呆/近似空白/闪切）驱动疑点补帧并在视频流模式同步保留清晰接触表；`prepare_video_materials` 自动物化并缓存 PDF 第 1–2 页为 `SourceSnapshot`（`page_snapshots`）。
- **5 关键时刻数组风格帧 + 3D CoverFlow 导演分镜轨 + 流式纯动作状态行 + 侧栏精简**：
  - 将 `render_style_frame` 升级为数组型 **`render_style_frames(width, height, style?, frames=[1..6])`**，单次调用内 `asyncio.gather` 真并发渲染 + 1 次 DB 读/1 次提交，根治多轮拆画刷屏；
  - 前端新增影院宽幅版零依赖 3D [CoverFlow](apps/web/src/components/ui/cover-flow.tsx)（`fit="contain"` 零裁字、对称 2+1+2 阵型、点击正中主卡进 `MediaLightbox` 审 1080p 原图），`AssistantText` 自动聚合连续原生 Markdown 帧嵌入；
  - 打通 `on_tool_stream` → `work.live_label` 瞬态流式纯动作早报（消灭 20–50s `思考中` 盲区，保留极简纯动作文案）并补齐 `submit_proposal` 展示状态；
  - 侧边栏移除顶级 `/presets` 入口并将首页/资产库图标升级为 `Home09Icon` + `GalleryVerticalEndIcon`。
- **并线成果（音频重构 + 独立 TOS 波形试听 + `b.ai` 多模型网关 + 4-Tab Scroll-Spy ModelPicker + `speech-2.8-turbo` 默认降本）**：
  - **统一音频架构 v2**：完成 `rookie-four-bus-v2` 确定性 Gain Staging、Linkwitz-Riley 二阶动态分频人声挖槽侧链、`audio.pan` 声像扫动、黄金 7 字段 `AudioObject`、85 条纯 TS 音效配方（含 5 条最长 60s 可循环长环境/riser）+ 36 条自动入库 CC0 实录 Foley、`insert_sfx` 统一 `at_seconds` + `anchor` 自动峰值对齐、BeatGrid 与 `Music` 搜索去马太效应修复、重新开放 `generate_music`（默认 `music_generation_provider="programmatic"` 零积分代码合成待接专用音乐 API）、Track A 确定性音频体检与 Track B 可选 `bai`/`gemini` 听感审片（详见 [音乐与音效架构](MUSIC_ARCHITECTURE.md)）；
  - **独立 TOS 波形试听与默认库批判闭环**：`ask_user` 彻底取消普通选项右上角小药丸，新增独立 `input_kind="music"|"voice"`（名称 + 48 柱可拖拽波形 + 右侧播放/暂停），100% 直连 Volcengine TOS URL + 精华段 `start_seconds` 秒响，并在 Prompt/Tool 链路确立“客观批判默认曲库 + 不贴合时主动推荐 `generate_music` 定制原创配乐”闭环；
  - **`b.ai` 统一网关、全链路积分账本与 4-Tab ModelPicker**：接入 `deepseek-v4.1-flash` / `claude-sonnet-5.5` / `claude-opus-5.5` / `gpt-5.2` / `gemini-4-neon` 与 `gpt-image-2` / `seedance-2.0-mini`；修复 `claude-*` 显式三断点 `cache_control: ephemeral`（消除 0% 缓存命中与 1.25× 写入空烧）、`_project_messages` 工具图回传防 400、以及 `b.ai` 回合下 `price_text_tokens` 报价串表 Bug；旁白默认切换为 `speech-2.8-turbo`（省约 40%，`$60/1M`）并保留 `speech-2.8-hd` 双档；AffectUI `ModelPicker` 升级为顶层 4-Tab 滑块（`对话 | 视频 | 图片 | 音频`）+ 双向 Scroll-Spy 锚点联动。
- **下一阶段主线（Stage 3 真机成片实战与打磨）**：以真实用户模糊需求 + `Claude Opus 5.5` 实跑 Rookie 高端宣传片与 AI 科普解释片，针对真机成片中暴露的 2D/3D 混排、5 帧 CoverFlow、声音节奏与交付细节做靶向精修。

**2026-12-22 · Skill 架构大一统（13 正交 Skill）与解释视频 4 案真机实测收口（`4981561b` → `5bed69fb`）**
- **彻底去薄壳、正交 Skill 统一**：删除 4 个过时薄壳 `public` skill（`paper-collage-explainer`、`vox-editorial-explainer`、`story-talking-head`、`pro-interview-cut`），保留精确 13 个 Skill（4 `public`：`minimalist-product-ad`/`beat-vlog`/`christmas-cinema`/`reference-recreator` + 9 `internal` 后台正交工艺包），并全部统一为「中文主体 + 英文核心术语」摘要（`66–132 / 180` 字零截断）。
- **4 条 1080p@60fps 解释视频端到端实测与硬伤收口（`5bed69fb`）**：真机跑通飞机升力（零素材物理科普）、NVIDIA Q4 FY25 真实 2 页财报 PDF（全英文 + 中英双语字幕）、诺基亚 vs iPhone（多源历史档案 + 数据曲线）、AI Test-Time Compute《THINK LONGER》（全英文 + 中英双语字幕）4 条成片；实锤修复 `render_style_frame` 浅/暖色 `@theme` 透传、全片导出轮抑制中间 `generate_image`/`generate_video` 预览卡片与流式 `AnchorCards` 闪烁、MiniMax T2A 多音节数字/符号重复词合并（保留阿拉伯数字字幕）、`insert_audio(narration_alignment_id=...)` 省略 `source_id` 自动反查音频快照、`record_creative_decision` 批处理优先排序、裸 `function render(ctx)` 自动导出兼容、`kind="html"` 解放 `ctx.libs.d3` 几何计算、`ctx.spring`/`ctx.mixColor`/`ctx.keyframes` 轻量封装、`roughjs` 60fps 固定 `seed` 防闪烁，以及移除 `talking-head-craft` 与真 Chrome 3 帧审计冲突的旧 `innerHTML` 条款。
- **当前推进序列**：① **Stage 3 真机成片实战与打磨（P0）**：以真实用户模糊需求 + `Claude Opus 5.5` / `DeepSeek V4.1 Flash` 实跑 Rookie 高端宣传片与 AI 科普解释片，联合复核故事 × 情绪画面主轴与全新 ACE-Step 1.5 4-Stem 可控配乐、`arrange_music`、`vacuum_windows` 与四总线 v2 混音成片质量；② **P2 储备**：`generate_voice` 失败预占 `hold` 清理、Composer 迭代 F/G、Stripe 公网验收与 Renderer Linux x86_64 音频时钟生产切换。

**2026-12-21 · 常驻热 Chrome 池、离线 Tailwind v4、独立封面 PNG 与 Wave 6–7 质量收口**
- **渲染内核与编辑态审计升维**：落地常驻热 Chromium 池（`chrome-pool.ts` 随服务启动预热，按请求隔离 `BrowserContext` 并行执行，`/audit-program` 真 Chrome 3 帧冒烟 ~70ms）；集成离线编译的 Tailwind CSS v4 + 项目 `@theme` token（`tailwind.ts`：`bg-bg`/`bg-surface`/`text-ink`/`text-muted`/`text-accent`/`border-line`/`font-display`/`font-sans`），并在工具说明与工艺 Skill 中设为 `html` 程序默认写法；修复 `set_camera` 未夹紧 `camera.pan` 导致 `zoom=1.0` 偏心焦点露出顶部黑边的数学缺陷，以及 24fps 下短音频淡入/淡出被量化坍缩到第 0 帧的 bug；定点复核 `review_video(at_seconds=...)` 同步刷新导出预览版本，消除收尾导出版本错配卡死。
- **独立定制封面 PNG + MP4 `attached_pic` 全链路**：`export_video(cover_frame | cover_snapshot_id)` 支持在导出前零额外回合用热 Chrome + Tailwind v4 渲染独立杂志级封面 PNG，绑定至 `Output.files.poster` 与 `publishing.cover_image_url`，经 FFmpeg 无损写入 MP4 文件头 `attached_pic`（`0:00` 正常开播零闪帧），并开放 `GET /api/v1/outputs/{id}/poster/download` 与前端交付卡/查看器一键「下载封面」；同步修复 Chat 回到底部按钮被 `.ui-icbc { margin: 0 }` 覆盖而贴紧 composer 的样式问题。
- **Agentic 正交工艺体系与口播默认体验**：将跨题材通用剪辑文法抽为独立后台工艺包 `narration-and-evidence-craft`（A/B-Roll 自由交换、J/L-Cut 声画交错、蒙版转场与动势衔接、伴随 PiP 形态自由与圆框几何防呆、多点逐拍揭示、Tailwind v4 与独立封面 PNG），与聚焦声学/镜头的 `talking-head-craft`（默认纯人声零 BGM + 合适音效）、`feed-performance-ad-craft`、`editorial-art-direction-craft` 正交解耦，支持 `load_skill(skill_ids=[...])` 与 `extract_subject(items=[...])` 批量调用及 `set_visual_fx(gradient_map)` 跨源色板统一；宣传片工艺补齐落版小 Logo 禁硬放大与商店徽章 `56–72px` 克制比例规范。
- **60fps 现代 CSS 引擎、网页原生媒体直提与非终结过稿架构**：新工程默认 `60fps`（静帧零重截复用 `frame-state.ts` + JPEG98 管道 + `@rookie/motion-math` 物理弹簧/摇晃/3D/父子联动/速度动态模糊）；视觉层收敛为 6 个正交对象（退役 `WebObject`），统一 `CanvasBoxArg` 坐标与 `text_presets.json` 六套明暗自适应字幕；网页采集直提原生 `<video>` / Alpha `<img>` / 高倍 `<svg>`；彻底退场 `answer`，拆为非终结 `submit_proposal` + `resolve_pending_question`，独立审片支持真视频流多模态。

**2026-12-15 · 「打开 AI 之前」架构减法收口、首片自动交付、统一渲染与全栈体验升级（已完成）**
- **0→1 全自动交付与续改直通**：拆除过度设计门禁（恢复普通新片默认 `delivery`、删除 `file_request`/`/visible` 阻塞/首刀强制读帧/`_freeze_group`/`frame_quotes`，独立审片继承正常思考深度并建立二审强制收敛与定点修正导出通路；放行带执行微调留痕的 `approve`、`read_style_frame` 并行、非音乐音频入轨淡入淡出、批量 `move_clip`/`remove_clip`、同成片多次框选引用去重，工具轮次上限提至 80，纯进度更新轮不再重复吐出过渡语），OxValue.AI 48 秒横屏宣传片已真机跑通全流程；修复已有成片续改（`status="edit"`）误调 `record_creative_decision` 导致自锁的 P0 Bug。
- **统一 Markdown 媒介协议、8→3 模板整合与严格语种跟随**：全面放开标准 GFM Markdown；风格帧 `![...](#workbench:frame/<id>)`、成片 `![...](#workbench:output/<id>)` 与草稿/时间点跳转 `[...](#workbench:version/<vid>?t=秒)` 统一由模型在正文自然落位，前端 `AssistantText` 原位渲染、`TurnView` 自动去重并向下兼容老历史；后端保留模型自然锚文本（不再覆写为「观看 XX」）。Chat 提示词从 8 个碎片收拢为 3 个（`video_editor.j2` + `_tool_service.j2` + `user.j2`），清除旧 `Brief` 僵尸文案与中文消息前缀并在 `video_editor.j2` + `_tool_service.j2` 锁死中英严格语种跟随。
- **统一 `TextObject` 原生渲染、Agentic 字幕与放松误报遮挡**：`visuals.ts` + `text-paint.ts` 按 `strokes` / `shadows` 数组逐层绘制描边与阴影，纯文字零额外包裹直走原生 HTML+CSS，有描边/阴影时 CSS grid 同格分层彻底根治逐字动画啃字；模型可按画面明暗选用六套字幕预设或手写样式；多行双语 `karaoke=true` 按 `\n` 逐行并行映射 `[0, total_frames]` 同步高亮；`preview.py` 豁免 `caption` 的 `text_over_card` 几何外框误报，`reviewer.j2` / `video_editor.j2` 确立以实帧可读性为准的字幕叠压判断。
- **Workbench Home、统一成片/预览审片台、免登录公开分享与交互抛光**：右侧工作台升级为分类索引首页与编导稿 Tab 原地去重，编导稿升级为高对比排版 + 等比自适应缩放的 `ScriptFlow` 流程图，采集到的官网截图留在工作台可随时查阅；`OutputArtifactView` 与 `LiveRuntimeIframePlayer` 彻底统一（一致的播放条、点选 `Crosshair` + 框选 `Scan` 自动带像素坐标引用进 Composer 并弹出全局 Toast、提示胶囊鼠标移入画布自动滑走不遮画面、纯数字分幕节拍带、由后端 `storyboard.audio_windows` 精准门控的 Voice Orb / 配乐 / 音效三路实时声学可视化，以及双视图一致的下载按钮）；新增免登录公开视频分享链路（`POST/DELETE /api/v1/outputs/{id}/share`、`GET /api/v1/outputs/shared/{token}`、工作台右上角「导出并分享」弹窗与 `/v/$token` 公开播放/下载页 + OG 卡片，`AuthProvider` 放行 `/v/`）。流式正文启用 Streamdown 150ms 词级淡入 + rAF 帧同步打字机，`WorkFold` 等待 `StageNote` 吐字完成后再展下一活跃行且保持 `StepsPlanCard` 稳驻；长用户消息首屏直出折叠态不闪烁，上传图片改为气泡上方紧凑横向缩略图；新建会话去骨架屏闪烁；侧栏未读蓝点与时间互斥、切会话后台 `Running` 接力不掉回 `Idle`、移除 Discord 外链箭头；思考中途点 Stop 不再将已发消息/图片回填输入框，纯思考停止统一显示 `Worked for Xs`；端到端落地「回溯到此节点（Rewind）」。
- **网页采集提速降本、原生 `3:4` 画幅与留存叙事工艺包**：`PrepareVideoMaterialsArgs` 开放任意 `viewport`（`360–1920 × 480–1920`），修复 `_settled_state_page` 首帧白屏与虚拟时钟毫秒单位缺陷，收敛 `website_brand_profile` 推理深度为 `low`（Skillin / own.page 实测网页采集 9→3 次、单条成片总耗时约 -46%、推理成本约 -45%）；`ConfigureTimelineArgs` 新增原生 `3:4`（`1080×1440`）竖屏画幅；新增 `internal` 五阶段留存叙事工艺包 `viral-storytelling-craft`（接入审片官按题材启用，支持新片创作与原片流量复盘重剪）；修复 `tool_loop.py` `interim_prose` 重复输出与空正文兜底报错提示不准确问题。
- **下一阶段聚焦**：① 产品与运营双线闭环——依托 9 平台推广自动化流水线（`Daily Founder Promo Leads`）与首批社区测试（Skillin / own.page）扩大制作发布，以真实出片反哺体验与缺陷修复；② 按 [Composer 制片迭代](tasks/directing-and-review.md) 推进 **F（成片连续批注与一次提交，含极简箭头指向选区）** 与 **G（修改处连播复看与版本对比）**；③ 官网 Demo 卡片 hover 提示词修正与 Stripe 统一金额链联调验收。

**当前主线（Wave 0–3 新代视频引擎与 Agentic 创作重构）：** 已合流 HTML+CDP 薄帧核、双缓存（`scene_digest` + `audio_digest`）、四总线 FFmpeg 混音与 Live iframe 预览，现按 [跨会话总章程](tasks/nextgen-video-engine-and-creation-plan.md) 推进：
- **Wave 0（强前置收口）**：`WS-0A` 全仓 `@repurposer` → `@rookie/*`、核对 `rookie` DB 基线；`WS-0B` 彻底退役 Remotion 与 `GeneratorObject`、冻结纯 HTML `ProgramObject` 与新代对象 Schema；`WS-0C` TOS 分域（`{user_id}/library/` 用户永久资产库 + `{user_id}/projects/{project_id}/` 项目目录，严禁混入 `demo/`）。
- **Wave 1（核心原子并行）**：`WS-1A` 音频 `audio_profile`（振幅波形 + ±10ms Onset + 气口低谷）、`WS-1B` 视觉生成与 B-Roll 统一（MiniMax H3 视频生成试点入库复用）、`WS-1C` 端侧轻量 ONNX 人像抠像 `extract_subject`、`WS-1D` `TextObject` 富文本/多层描边/路径排字与 `ShapeObject`/开源贴纸升维。
- **Wave 2–3（核心能力已落地，全品类样片与商业化收口中）**：
  - **渲染与合成内核**：HTML+CDP 薄帧核（含 `cdp-renderer` 自适应并发分片与 60s 单评估超时）、一等 `ProgramObject` / `AdjustmentObject` / 跨层 `Track Matte`、`set_post_process` 正交光学与物理介质栈、Wave A/B 高密度蒙太奇与空间合成原语（`insert_burst_montage`、`set_visual_fx`、`extract_frame`、`extract_subject` 含 MODNet 人像 + IS-Net 通用非人像抠物/剪影/紧裁切与 `subject_bbox`、3D 四角透视贴屏 `corner_pin` + CSS `matrix3d` 与 `transform.corner_tl..bl` 关键帧、本地 OpenCV `track_motion` 单点/平面跟踪、独立创意贴纸体系 `search_stickers`、`set_mask` 多边形形变与 `stepped_blinds`/`diagonal_wipe`/`iris_circle`/`inset_pill`、`set_clip_speed` 倒放与非单调曲线）、全量 `d3` 与 SVG/CSS `localFrame` 同步、`templatize.py` 对 `ProgramObject` 与 `AdjustmentObject` 的审计放行均已合入；全管线原生派生字幕（`aligned_caption_cues`）已统一接入 `format_caption_punctuation()` 广电标点清洗并重映射逐词高亮的词偏移，9:16 竖屏 `feed_safe_zone` / `fullscreen_hole_mask` 审片体检、`generate_image` 竖图原生比例修复、`edit_text` 单侧 `text`/`spans` 自动同步与 `ProgramArgs` 通用 `ctx.clip()`/`measureText()` 渲染卫生底线均已落地。
  - **导演工作流、独立导演审片、一等模板与多态问答**：`SKILL.md` frontmatter `metadata.visibility` 单源自动发现（含 `talking-head-craft`、`feed-performance-ad-craft`、`editorial-art-direction-craft`、`data-visualization-craft`、`kinetic-typography-craft`、`montage-and-compositing-craft`、`viral-storytelling-craft`、`visual-acting-and-spatial-craft` `internal` 工艺包与 `minimalist-product-ad`、`beat-vlog`、`christmas-cinema` `v5.0.0` 等 `public` 导演包）、`video_editor.j2` 三拍导演确认（中英文提案与括号稿共用 `review_pause`）+ 反 PPT 电影动态品位 +「程序化代码 → 免 Key 版权实拍图库 → 付费生成精准兜底」三级画面供给已生效；`preview`（纯快速渲染 + 宏观节奏/连撞/FX/裁切/`track_anchor_drift`/`partial_occlusion` 诊断）与统一一等独立导演审片工具 `review_video`（同时覆盖导出前草稿与已交付 Output，对照目标版用户原话、批准稿与来源快照、审片轮次收敛与正常思考深度，仅经工具链/状态行展示且已删除旧审片回执卡）以及全片 `VIDEO_BLACK_GAP` 交付门禁、Monotonic Painter's Order 叠层稳定性与 `turn_projection` 内部自愈失败静默折叠均已落地；一等 **`CompositionTemplate`**（`composition_templates` 表、`/api/v1/templates`、`showcase_demos.template_id` 外键、8 页 `pages` 分组、Wave B 贴纸留用、跨页 `source_group`、原生 `instantiate_template` 并发一键克隆工具）与 Home 模板芯片、多态 `ask_user(input_kind="upload")`（AffectUI Clean `Dropzone`）及实测 token 换算积分计费（`credits.per_cost_usd = 100`、`credits.chat_token_multiplier = 1.1`）均已上线并通过实景一击成片验证；`prepare_video_materials` 单批上限提至 24 份；`search_stock_media` 已升级为免 Key Wikimedia + Unsplash CC0 优先检索（含 `orientation` 画幅/清晰度过滤、`/deed.en` 与 `thumb.wikimedia.org` 兼容、自动附带 `#0..#7` 编号多模态视觉接触表看图海选，导入后落盘项目级 `Asset` + `SourceSnapshot` 进入全局 `project_context`）。
  - **`/home` 创作台与 `/discover` 画廊基线**：Studio 拆分为两页——`/home` 为锁死一屏的 Flora 风格极简创作台（居中问候语 + 精选前 4 支样片叠扇 `HomeHeroDeck` + `HomeComposer` 顶部附件卡 + 直达 `/discover` 入口），`/discover`（侧栏「发现」）为全屏 5-Tab 扁平画廊（`精选` / `模板`[无品类] / `创作者` / `产品与广告` / `动效与图解`，0 二级子 Tab）+ 自适应等高满宽 Justified Bento（零横向裁切）与 13 支精选基线，彻底清退旧 6 分类中的 `holiday`（含 `holiday-2026-story-journal`）与 `vlog` 杂货入口，详见 [Home 示例与画廊规则](RECIPES.md)。
  - **确定性渲染与性能基线**：草稿全片或多窗预览基础采样共最多六帧并实测四总线，独立审片可按疑点另补最多四帧，聊天播放按需生成 MP4；渲染上限 18,000 帧，24/30/60 fps 使用相同物理时长。历史八案评测证据见 [逐案结果与证据](TESTING.md#live-multi-turn-chat-evaluation)。

### 0.1 仍需验证的边界

- 多幕模板的重复授权与无缓存硬刷新、跨素材开放创作与 Scenario C、精确选区编辑、主观音画、成品事实陈述和完整 live 矩阵仍需验收。受控 TSX 的生产目标机、第三方许可、部署与公开发布分别核对。隔离 Gemini 适配器实测仍需凭据。
- Worker 租约与固定音频恢复、并发私有播放、云端建桶权限保留上线验收；事故原库旁白回放与删除盘点需要只读实例或一致备份，供应商最终账单和首 token 时间缺原始凭据。模型方差 S1、S6f、S10 仍按验证登记观察。
- 一次性积分充值的本地固定金额主旅程已有单笔入账证据。金额链、并发重放、公网回调与 live 配置的开放项见 §0.3。

### 0.2 Active batch 与开放事项

“当前”表示本轮优先；“开放”表示尚有未实现、未验证或阻塞事项。施工优先级由本节和[主规划](tasks/nextgen-video-engine-and-creation-plan.md)确定。

| 状态 | 工作 | 当前事实与下一步 | 状态 / 合同 |
|---|---|---|---|
| **当前 · P0 主线** | ① 选材与剪辑决策、④ 主动审片与修正 | 原生 Chat 先测杂乱素材的首版，再独立测带缺陷与干净副本的发现、修复和复验。② 多轮保留人工修改与 Chat / Studio 体验同步保障。 | [四项优势](PRD.md) / [盲测方法](JOURNEYS.md#初剪与审片分开盲测) |
| **P0 · 回归维护** | ③ 个人 Agent 与 Studio 接力 | 隔离验收通过。Codex 从候选官网安装，经 Studio 授权，自主上传五份素材并完成 30 秒多轨作品。Studio 手调片尾后，新会话仅改片头，未调用 Rookie 模型或扣积分。保留截图接力与五秒换镜回归。生产签名上传、桌面宿主审批及同素材盲测待验。P1 公开分发和交付验证，P2 插件目录、OAuth 与独立 CLI。 | [需求优先级与协作](tasks/rookie-for-agents.md) |
| **当前（独立门禁）** | **Renderer 音频时钟候选生产切换** | `verifyAudioWindow` 基线探测失败闭与注错单测已合入 `main@17b0e3dc`；待执行 Linux x86_64 目标架构验收、旧缓存排空与生产切换。 | [渲染合同](RENDERING.md) / [I8 候选证据](tasks/agent-editor-evidence/iteration-8/final-acceptance/README.md) |
| 开放 | 跨素材剪辑与恢复 | 六个独立素材首次验收为三完整、两部分和一失败。自然语言事实、留边和人物画面误述、字幕漏报、接缝、片尾卡及媒体生成的 Worker 恢复均需复核。 | [跨素材证据](tasks/agent-editor-evidence/iteration-5/closure/cross-material/first-error-repair/README.md) |
| 开放 | 视频创作与修改 | 确切版本和原子编辑批承载保存与回放，真实模型的通用成功率、完整 live 矩阵、主观视听、样片与公开发布仍需持续验收。 | [作品模型](VIDEO_PROJECT.md) |
| 开放 | 官网品牌与问题组 | 官网样本支持实测品牌事实、集中作答与创作状态继承。生产 migration 与恢复、真实浏览器下的问题组仍待验收。 | [作品模型](VIDEO_PROJECT.md) / [验证](VERIFICATION.md) |
| 开放 | **网页采集批 1：通用协议、部分成功与集合采集** | `capture_web` 已改用 CaptureRequest；服务端自动 baseline/scale/血缘，逐 output/member/state 与写盘部分成功，有界 issues 进入 Asset/Snapshot 和即时结果；支持共同 blank plate、普通/透明纹理，单 Generator 固定资源上限 64 且既有字节预算不变。纯采集/Generator/app-boot focused 107 项已通过；digest 复用与结果投影两个 DB 用例断言均通过，但临时库 fixture 收尾未正常退出；数据库 focused、完整 core 与真实 Chat 素材采集/首稿仍待当前环境或用户验收。批 2 `page_script` 未实现，正式 Composition/Renderer 未改 | [采集合同](VIDEO_PROJECT.md#92-网页理解与镜头素材采集两阶段) |
| **当前** | **Stripe 一次性积分充值** | USD `$10/$20/$50` 输入预设、`$1–$1,000` 自由金额 input、服务端统一 `price_data` 下单（放行 `card`/`link`/`alipay`/`paypal`，无 Stripe Price 配置）、payment_orders/migration、Checkout/webhook/purchase、Settings 购买面与返回确认已落码；本地 Checkout → webhook → paid/purchase → UI 主链已验证且仅有一条 purchase 台账，migration 已由 dev 执行；`payment_webhook_events` 持久审计与 worker Resend 告警已落码，但新 migration、真实 DB 重放/并发/故障恢复与邮件投递未运行；统一 USD 金额链改动后的真实联调、多档位、取消/过期、pytest/web 检查、公网 test 仍未运行 | [支付架构](PAYMENTS.md) / [施工与验收](tasks/stripe-credit-topup.md) |
| **当前** | **Landing 对话式视频叙事与内测商业面** | 暖白底三层 Hero（Rookie Cut 品牌与新主标题）、四类 Tab 自动演示/独立背景、340svh 固定滚动叙事、静态 Gallery（当前不挂载）、正文 FAQ、简洁 CTA 与参考三列 Footer 已落码。演示使用公开候选样片与交互投影，未验证为真实 Chat 回放或修改后成片；真实类别样片与多轮交付仍按 P6+P7 验收。既有 TypeScript 与 landingCreate 定向检查通过；最新 Header/Hero 视觉调整尚未复跑静态检查或浏览器验收，桌面首屏/Tab/FAQ/Footer、其余尺寸、双主题、reduced-motion、媒体播放与登录预填完整旅程均待复验。Footer 未配置项目仅保留文字座位，发布前需真实链接或移除；公开 1,000 开户赠额前核对数据库配置；支付与公开授权门未关闭 | [当前合同](LANDING.md) |
| 历史项目 | Agent Tools 修复批验收尾项 | 代码批已完成并落 main；需活 API + dev worker 运行当前注册旅程矩阵，覆盖长程序经 `get_node` 修订、distilled `specific_instruction`、pending-plan/run-history 读面；另需抓真实 SSE 验证 reasoning/think 永不进入用户 wire。完成证据出现前不关闭 | [验证登记](VERIFICATION.md) |
| 开放 | Chat、检索与恢复 | Chat 直播、F5 和中断恢复已通过浏览器验证；CJK 长素材检索另行验收。 | [验证登记](VERIFICATION.md) |
| 历史项目 | 积分与视频交付修复验收 | 并发/幂等结算、失败交付判定已有定向回归；单次上传 10 分钟；chat `retry_upload` 已改为当前回合的独立上传工具与状态行，走 /upload 并保留原 Run/失败步骤；缓存 miss 不重渲染。定向 API 121 项、历史回放 44 项及 Web/render tsc 通过，新上传 UI 真实浏览器旅程尚未复验；历史预扣补偿尚未执行，Surge 大文件真实重传、upload-only 与浏览器端完整旅程仍待验收 | [账本](BILLING.md) / [渲染](RENDERING.md) |
| 历史项目 | 旧画布确认迁移的未验项 | 当时缺少 rejected-turn 无残留、等待节点、相机 fit、采集前估价、刷新重建和跨轮防复读的完整浏览器证据。现役 Chat 的问题、报价和刷新按消息回执验证。 | CHAT §8；历史 ADR-099/111 |
| 开放 | 消息回放与素材检视 | seq/首回合事务、interim_prose 五路、Candidate聚合例外裁决及live/replay，素材overlay/StageSkin/NLE轴和双主题仍待验证。新鲜数据重建不要求旧行回填，保留数据环境另守读容忍与迁移条件；re-cut等后续需求未取消 | [消息与UI验收](VERIFICATION.md#54-素材卡transcript-与精确编辑边界) |
| 开放 | 素材理解与对话面验收 | 素材/咨询真实旅程和 live 场景仍待完成：消息回放不丢且不重复叙事；不得创建独立转写节点/卡，资产卡只在真实处理状态出现后显示处理中；休眠期状态诚实；in-flight beat 不重复落；法条词汇不被复读。ASR GPU/云加速是独立运营项，不属于本验收 | [验证登记 §4.3](VERIFICATION.md#43-素材理解与对话回放) |
| 开放 | Credits / permissions（ADR-117） | 代码层已收口；仪式链、conversation_usage 真实行检查和配置清理仍待用户验证 | [验证登记 §4.2](VERIFICATION.md#42-授权会话计量与配置) |

### 0.3 R1.1 — Commercial / Distribution（支付首批 ACTIVE，其余排期挂起）

Stripe 一次性积分充值首批已落码并切为 **USD**（`$1 = 100 积分`，预设 `$10/$20/$50`，自定义 `$1–$1,000`），migration 已由 dev 执行，本地 Checkout → webhook → paid/purchase → UI 主旅程已验证且仅有一条入账台账，服务端统一以 `amount_minor` + `price_data` 下单（无 Stripe Price 配置依赖）。统一 USD 金额链改动后的真实联调、测试套件、重放/并发等剩余验收尚未运行。公网 API origin/反代与 Dashboard endpoint 是当前外部待办。其余商业化与分发仍按外部凭据、平台审批和后续排期启动，不倒灌成 Video Project 当前主线的结束条件。

| Batch | 范围 | 状态 | 依赖 | 合同 |
|---|---|---|---|---|
| B4b | hold GC：资格谓词与 claim 谓词语义镜像 | PLANNED | B4a | [计费合同](BILLING.md) |
| B5a | Stripe 一次性积分充值：公司 test 账号、CLI/公网 webhook、固定/自定义金额 Checkout、支付订单、purchase 台账与 Settings 购买面 | ACTIVE | 固定档位本地真实付款主链已验证且仅一条 purchase 台账；自定义金额真实联调、剩余资金/权限验收、测试套件、公网 API origin/反代和 Dashboard endpoint 待完成；live 配置另行 | [支付架构](PAYMENTS.md) / [施工合同](tasks/stripe-credit-topup.md) |
| B5 | 订阅/权益/计费中心/agent_calls、渠道联调与已发布产物删除边界 | PLANNED | R1 + B2 + B5a | [计费合同](BILLING.md) / [分发](DISTRIBUTION.md) |

### 0.4 新会话执行规则与启动 Checklist

**事实源分工**：current code / DB constraints / migrations 说明“现在如何实现”；new-agent 总合同确定架构边界，当前任务合同和本节记录已授权范围与验收状态；旧 ADR 仅用于追溯。二者冲突时先标记 discrepancy 并查证，不得以旧计划推翻代码，也不得以代码暂未实现推翻已拍板需求。

**执行规则**：
1. 开工先看 `git status`、current HEAD 与并行归属；工作树可以有未提交成果，禁止用 reset / checkout / stash 制造“干净基线”。
2. 阅读范围 = 本文件 §0 → 当前任务状态/合同的相关章节 → 适用规范。视频阶段施工固定先读 VIDEO_PROJECT §0 创作方针，Generator 的目标/现状按 §4.3.2 与施工合同区分。按 [CLAUDE 默认阅读与收尾协议](../CLAUDE.md#默认阅读与收尾协议) 先搜索定位再读取；局部修复不通读模块欠账，compact 后不重新通读历史。
3. 一次只解决合同内 correctness/product gap；发现合同与代码或现行法不一致时先报告，不自行扩 scope。
4. 每轮从代码与真实证据重新验证 DoD；旧测试计数、旧 audit 和其他会话的“基线绿”不能替代当前验证。
5. migration、状态机、并发与授权改动必须有匹配覆盖；测试归属遵循 [Testing 规则](../CLAUDE.md) 与 [验证合同](VERIFICATION.md)。
6. 验证按改动面执行；部署前仪式链与付费边界见 CLAUDE.md。未运行的 LLM/真实旅程检查必须写“未运行”，不得改写为通过。
7. 触及 agent loop / 意图 / prompt 时，验收必须回答：Agent 看见了什么、对用户需求的内部表示是否一致、如何知道自己做对了。
8. 状态更新覆盖旧快照；规则变化更新唯一事实源；普通修复不新增 ADR；不保存历史报告或归档，失效内容直接删除。

**启动 Checklist**：
```text
[ ] 读 PROGRESS §0，确认当前优先与本任务是否已授权
[ ] 读当前任务状态/合同及指定章节，确认未完成项与禁止事项
[ ] 核对 git status、current HEAD、并行归属和真实代码座位
[ ] 明确本批验收层级与付费/部署边界
[ ] 完成后更新当前快照、剩余风险与下一步；不追加会话编年史
```

**Non-negotiable constraints**：LLM 面不直接写 DB；tool schema 是 action 边界；`apply_composition_edits` 是作品编辑写口；`_mutate` 双层 dedupe 不得破坏；video-spec 是唯一在线渲染协议且不得混入 renderer 私有概念；打字机律不得破坏；perception 只读（明确批准的 world-seat 例外归对应 ADR）；终态写携带执行身份；MediaJob 与 ExportJob 按各自认领身份提交，同项目可继续编辑。详细约束按任务读 [North Star](ARCHITECTURE_NORTH_STAR.md) 对应章节，不要求所有任务通读。

## 1. 后续能力、延期事项与上线条件

当前编辑能力和开放验收归 §0 与[编辑合同](VIDEO_EDITOR.md)。

### 1.1 已撤销的运营规划

旧选题中台、定位根迁移及多渠道内容输出已退出路线。冻结历史 Persona、Publication、凭证和素材外键，处理存量依赖时须保留权限、历史作品和账本。

### 1.2 商业化与分发（支付首批 ACTIVE，其余排期挂起）

Stripe 一次性积分充值已落码并通过本地真实付款主旅程，剩余资金/权限验收、测试套件与外部公网配置见 §0.3 B5a、`PAYMENTS.md` 和对应施工合同。订阅、权益、用户计费中心、渠道联调及 hold GC / cache identity 仍按对应合同挂起，支付商、平台开发者权限和公司主体审批是外部前置。

### 1.3 法务、合规与上线准备（PLANNED）

- 法务页面、用户协议、隐私政策、Cookie 同意；律师人选、文书与预算仍是外部依赖。
- AI 内容标识：导出文件携带机器可读标识，合成轨道与纯剪辑按 `DECISIONS.md` ADR-026 分级；披露随发布携带。
- SEO、验证码邮件域名认证（SPF/DKIM）、数据生命周期说明、错误/可用性/API 成本监控。
- 上线回归须覆盖多用户权限、并发编辑、生成或导出失败后的计量与恢复。
- go/no-go 前需端到端上线演练和 2–3 名真实用户走查；已知阻塞、未验证项和回退条件必须进入评估材料。已落码不等于真实旅程通过，更不等于正式上线。

### 1.4 当前排期决策

当前 go/no-go 目标日与最迟回退位存在冲突，需总监确认目标日期和范围压缩方式；具体决策与外部依赖见 §3。未拍板前，目标日期不作为完成承诺。

## 2. 待核对的现役依赖

下列问题仍能指向具体消费者，保留触发条件与验收边界。实际优先级归 §0。原需求池中的旧 Run、渠道内容和选题运营优先级已撤销。 [原需求池](https://github.com/yournpc-ai/repurposer/blob/b01823d614ddff4972e26fc1a56987f5f5f30336/docs/PROGRESS.md#2-需求池未排期常驻)

| 问题 | 依赖 | 核对范围 |
|---|---|---|
| 媒体展示一致性 | 项目缩略图已下发 `thumbnail_aspect`，核对前端实际消费；复用现行媒体组件 | 视频/图片处理时保存尺寸并透出，旧素材使用共享探测；9:16 产物与竖屏项目缩略图按真实画幅完整展示。Chat、composer 和上传 chip 共享媒体类型/图标，Home 卡片保持仅预填 prompt；覆盖双主题及旧数据。 |
| LLM 滚动摘要（超长会话历史） | 先用 `apps/api/scripts/context_budget_audit.py` 观察窗口折叠真实溢出率 | 当前仅滑动窗口折叠（`chat.context_budget_tokens`）；没有早期引用丢失的真实发生率证据前，不新增摘要生成 |
| 渲染服务源站限速韧性 | 无 | 当前缓解 = 渲染进程 `HTTPS_PROXY`；长期方案 = 源下载落盘再渲染或 renderer 显式 proxy dispatcher，避免直连 TOS 限速导致取帧超时 |
| 字幕简繁归一跟 `target_language` | 先拍板 ASR 逐字保真与展示一致性的边界 | 避免同一帧简繁混排；字幕层按目标语言归一，不静默改变需要保真的源文 |
| TRANSCRIPT 资产生产侧语言印记 | 消费侧已读 `meta.language` | transcript/docx/pdf 等文本 processor 完工时写入语言探测或上传者声明，给纯文稿项目提供源语言锚 |
| 归档 version 存储成本观察 | 归档写门持续产生真实版本后观察增量 | 归档文件是回滚物理基础，当前仅随项目删除 GC；有存储曲线证据后再评压缩/清理，不预设删除版本 |
| fenced 残留清理（孤儿媒体 + 孤儿问题） | 存储 GC 与问题生命周期设计 | 只清理可证明孤儿的直传媒体与 fenced Suspend 问题；不得误删用户内容或审计证据，保持 fenced 零副作用 |
| 素材理解复用身份 | 启动前先确认现役 producer 和重复处理成本 | 若需持久复用，以 owner、素材哈希、处理版本和判断 prompt 身份判定命中；同一有效输入并发复用须有唯一赢家且不重复收费，身份变化应 miss。旧素材读容忍，迁移需有回退或前滚路径。 |
| 发射层 / provider 方差受控复测（S5 族） | 与建议发射率共用取证面 | 固定模型/provider/温度/工具/输入/初始状态重复采样，按失败签名记频率；区分采样波动、prompt 不足、应用处理不稳与评测器过敏，不用单次绿红直接归因 |

## 3. 外部依赖与决策点

**外部依赖：**

- LinkedIn / TikTok 开发者权限：**暂缓申请（时间未定）**。需以公司主体申请、审批周期数周；双平台代码已完成。联调排期届时按实际申请时间重排。
- 支付商入驻审核：启动时间随 R1.1 排期；需预留数周审批周期。
- 法务文书：律师外部产出通常需 2–4 周；人选、预算与启动时点待拍板。

**需要拍板的决策点：**

| 决策 | 需要谁 |
|---|---|
| 支付商选型（欧盟 VAT 由平台代处理 vs 自建税务）与入驻启动 | 总监拍板 + 工程调研 |
| 目标上线日：go/no-go 目标 **2026-11-17**，最迟回退位 **2026-10-30**；两者相差十二个工作日，需确认目标日期、范围压缩和外部依赖回退方案 | 总监 |
| 律师人选与预算 | 总监 |
| 定价套餐的业务输入（档位 / 免费额度 / 计价形态） | 总监 + 业务侧 |

---
