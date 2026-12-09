# Rookie Cut 下一代视频引擎与 Agentic 创作跨会话总进度章程

> **当前唯一主施工章程** · 更新于 2026-12-03，基线为 `feat/next@1815b728`。
> 本文用于指导多会话 Codex / Agent 协作施工：**先核对 §0 总进度看板与依赖拓扑，再认领工作包**。长期产品边界见 [作品模型](../VIDEO_PROJECT.md)、[渲染合同](../RENDERING.md)、[HTML 运行时薄契约 v1](../HTML_RUNTIME_CONTRACT.md)、[Agent 合同](new-agent.md)、[声音架构](../MUSIC_ARCHITECTURE.md)、[Chat 架构](../CHAT_ARCHITECTURE.md) 与 [测试门禁](../TESTING.md)。

---

## 0. 跨会话总进度看板（Codex 分派索引）

**执行总则：**
1. **严格按 Wave 推进**：`Wave 0` 冻结契约、存储边界与包名后，再放开 `Wave 1`（4 路并行）与 `Wave 2`（3 路并行），最后在 `Wave 3` 统一按最新能力运行真实多轮 Chat 回归。**禁止在 Wave 0–2 落地前把旧基线回归当成本轮验收。**
2. **防撞车锁区**：每个 Codex 会话开干前先读本表，认领一个 `PENDING` 工作包并将其状态改为 `IN_PROGRESS`（附分支/负责人），严禁多个会话同时修改未分配给自己的共享 Schema 文件（`packages/video-spec/src/schema.ts`、`apps/api/app/editing/schemas.py`、`apps/api/app/models/tables.py`）。
3. **不破不立**：凡彻底退役的旧能力（Remotion、`custom_component`、`GeneratorObject`）直接删除，不保留双轨兼容胶水；数据清理边界见 §3.1。

| 波次 | 编号 | 工作包 | 状态 | 强前置依赖 | 可并行对象 | 核心写入边界（防撞车） |
|---|---|---|---|---|---|---|
| **Wave 0** | `WS-0A` | 全仓去 `@repurposer` → `@rookie/*` + 统一 `rookie` DB 基线核对 | `DONE` | 无 | `WS-0C` 可部分先行设计 | `package.json`、`packages/*/package.json`、`apps/*/package.json`、TS import |
| **Wave 0** | `WS-0B` | **彻底退役 Remotion & `GeneratorObject`**，确立纯 HTML `SceneProgram` 契约与统一对象 Schema | `DONE` | 无（与 `WS-0A` 协调包名） | 无（锁定共享 Schema） | 删 `packages/video-remotion`、改 `packages/video-spec`、`editing/schemas.py`、`html-runtime` |
| **Wave 0** | `WS-0C` | **TOS 用户级 / 项目级分域存储与跨会话资产库模型** | `DONE` | 无 | 可与 `WS-0A` 并行 | `providers/storage.py`、`models/tables.py` (`Asset`/`SourceSnapshot`)、Alembic migration、`routes/assets.py` |
| **Wave 1** | `WS-1A` | **音频进轨自动计算 `audio_profile`**（波形振幅包络 + ±10ms Onset 强拍极值 + 气口低谷） | `DONE` | `WS-0B`（契约冻结） | `WS-1B` / `WS-1C` / `WS-1D` | `tools/music/beats.py`、音频/视频处理 processor、`editing/service.py` 投影 |
| **Wave 1** | `WS-1B` | **视觉生成与 B-Roll 统一（MiniMax H3 试点）**：生成入库 `{user_id}/library/` + `add_asset` + 并发 Job + 预算门 | `DONE` | `WS-0B` + `WS-0C` | `WS-1A` / `WS-1C` / `WS-1D` | `providers/`（H3 视频生成）、`media_jobs.py`、`tools/video/stock_media.py` / 生成工具 |
| **Wave 1** | `WS-1C` | **端侧轻量人像前景抠像 `extract_subject`**（Apache 2.0/MIT ONNX 本地秒跑产出 Alpha 前景资产） | `DONE` | `WS-0B` + `WS-0C` | `WS-1A` / `WS-1B` / `WS-1D` | 端侧抠像 processor/worker、独立视频原子工具、`SourceSnapshot` Alpha 资产 |
| **Wave 1** | `WS-1D` | **`TextObject` & `ShapeObject`/贴纸 表现力升维**（富文本 `spans`、多层描边/阴影、路径排字、Rough 手绘与开源贴纸） | `DONE` | `WS-0B`（Schema 冻结） | `WS-1A` / `WS-1B` / `WS-1C` | `packages/video-spec`、`packages/motion-math`、`apps/render/src/html-runtime/visuals.ts` |
| **Wave 2** | `WS-2A` | **高密度批量轨道事务工具**（撑起 40–60 个卡点 Clip 工程形状） | `DONE` | `WS-0B` + `WS-1A` | `WS-2B` / `WS-2C` | `apps/api/app/editing/revisions.py`、`apps/api/app/chat/editor.py` |
| **Wave 2** | `WS-2B` | **纯 HTML 动态程序安全沙箱通道 + 统一 `Use template` / `Use prompt` 入口** | `DONE` | `WS-0B` + `WS-1D` | `WS-2A` / `WS-2C` | `apps/render/src/html-runtime/`、`apps/api/app/tools/video/programs.py`、`apps/web/` 入口流 |
| **Wave 2** | `WS-2C` | **细粒度场景化 Skill 矩阵 + `/` 提示占位符 + 启发式参考看片与 Prompt 收敛** | `DONE` | `WS-1A` + `WS-1B` + `WS-1C` + `WS-1D`（需要完整工具清单） | `WS-2A` / `WS-2B` | `apps/api/app/skills/`、`apps/api/app/prompts/`、`apps/api/app/tools/video/reference_probe.py`、`apps/web/` SkillPicker |
| **Wave 3** | `WS-3A` | **新基线确定性门禁 + 「Chat-Origin 多轮回归 Case 表」全真评测与标杆交付** | `IN_PROGRESS`（feat/next · 全片审片与导出门禁已通过。真实八案首次 1/8，同版本刷新复核后 2/8。[逐案阻塞](../TESTING.md#live-multi-turn-chat-evaluation)） | **Wave 0–2 全部 `DONE`** | 无（总合流验收） | `apps/api/scripts/eval_chat_e2e.py`、`docs/TESTING.md`、`docs/VERIFICATION.md` |
| **P2 储备** | `WS-P2` | **单图 2D→3D 高斯泼溅 `animate_photo_3d`**（GPU 异步服务 → 3–5s 视频 `SourceSnapshot`） | `DEFERRED` | `WS-0C` | 不阻塞 Wave 3 | 独立 GPU media processor + 工具封装 |

---

## 1. 已合流底座与不可动摇的四维正交铁律

已完成合流并保留为新底座的能力（修改时不得破坏）：

1. **HTML+CDP 渲染核与双缓存铁律**：原生作品编译为 [HTML 运行时薄契约 v1](../HTML_RUNTIME_CONTRACT.md) 包，资产走包内相对路径 `assets/`（禁 base64 内联）。按 **`scene_digest` + `audio_digest` 双缓存**实现单幕热改 5 秒级；**`MAE = 0` 运行时铁律**：Motion 14 在 `on("change")` 同步提交、布局优先整数像素与 `clip-path`、单页共享 1 个 `WebGLRenderer({ preserveDrawingBuffer: true })`、90 kHz 整数 tick 对齐 `evaluateSourceTicksAtFrame`。
2. **零 `@hyperframes/*` 四总线混音与 `@rookie/sound-engine` v3**：标准 FFmpeg 汇合 `voice`（高通+压缩+侧链闪避触发）、`music`（闪避+频段避让）、`sfx`（`adelay=<samples>S` 精准踩点）、`foley`（近场实录拟音）→ `-16 LUFS` / `≤ -1.5 dBTP`；共享纯 TS DSP 音效引擎（80 配方）保持前后端逐字节一致。
3. **FCP 多轨时间轴与 Word Ruler**：Zero-Voice Hook、跨幕音轨、J/L-Cut、`inspect_clip(include_word_timings=true)` 绝对词轴；唯一内容写口 `apply_composition_edits`（CAS 乐观锁，绝不恢复重型 Graph/Run 多表）。
4. **反“预设惨案”与模型无关 Agent Harness**：能力长在**强校验正交原语 + 结构化观测闭环（Contact Sheet / `cmp` / `audio_profile` / Word Ruler）+ 轻量《总账本》（`creative_state`）+ 启发式 Skill**上，绝不堆砌死板黑盒预设或绑定单一模型隐性癖好。

---

## 2. 依赖拓扑与各波次详细施工规约

```mermaid
flowchart TD
    subgraph W0["Wave 0 · 强前置收口（先锁定契约与目录）"]
        WS0A["WS-0A: 包名 @repurposer -> @rookie/* + DB 核对"]
        WS0B["WS-0B: 彻底退役 Remotion & GeneratorObject + 冻结 HTML SceneProgram 契约"]
        WS0C["WS-0C: TOS user_id/project_id 分域 + 用户级跨会话 Asset 库"]
    end

    subgraph W1["Wave 1 · 核心原子能力并行泳道（互不踩文件）"]
        WS1A["WS-1A: 音频自动 audio_profile (波形/±10ms Onset/气口)"]
        WS1B["WS-1B: 视觉生成与 B-Roll 统一 (MiniMax H3 试点 -> TOS 入库)"]
        WS1C["WS-1C: 端侧轻量人像抠像 extract_subject (ONNX Alpha)"]
        WS1D["WS-1D: TextObject & Shape/贴纸 表现力升维"]
    end

    subgraph W2["Wave 2 · 编排、运行通道与场景化 Skill 并行"]
        WS2A["WS-2A: 高密度批量轨道事务 (40-60 Clip 工程形状)"]
        WS2B["WS-2B: HTML 动态图形安全沙箱 + 统一 Template/Prompt 入口"]
        WS2C["WS-2C: 细粒度场景化 Skill + / 占位符 + 启发式参考看片"]
    end

    subgraph W3["Wave 3 · 新基线总回归与真实验收"]
        WS3A["WS-3A: Chat-Origin 多轮回归 Case 表全真评测 + 标杆交付"]
    end

    WS0A --> WS0B
    WS0B --> WS1A
    WS0B --> WS1B
    WS0C --> WS1B
    WS0B --> WS1C
    WS0C --> WS1C
    WS0B --> WS1D

    WS1A --> WS2A
    WS1D --> WS2B
    WS1A --> WS2C
    WS1B --> WS2C
    WS1C --> WS2C
    WS1D --> WS2C

    WS2A --> WS3A
    WS2B --> WS3A
    WS2C --> WS3A
```

### Wave 0：强前置底座收口

#### `WS-0A` 全仓包名去 `@repurposer` → `@rookie/*` + 统一 DB 核对
- **目标**：全仓统一品牌工程命名，核清本地与 Compose 数据库连接指向同一 `rookie` 库。
- **范围**：
  - 将 `packages/html-runtime-contract`、`packages/motion-math`、`packages/sound-engine`、`packages/video-spec`、`apps/render` 的包名统一改为 `@rookie/*`，更新全仓 `package.json`、`tsconfig`、`pnpm-workspace`、源码 `import` 与文档引用。
  - 核对本地开发态统一连向当前 `rookie` Postgres（端口 `5432`，库名 `rookie`），清理或文档标明历史录制容器（如 `rookie-recorded` `65522`）不再参与主开发流。
- **退出验收**：`pnpm install` / workspace 解析正常，全仓零残留旧 `@repurposer/*` 包引用。

#### `WS-0B` 彻底退役 Remotion & `GeneratorObject` + 冻结新代对象 Schema
- **目标**：彻底清零 React/Remotion 渲染遗留与上一代延迟解析的 `GeneratorObject`，确立纯 HTML 引擎新时代。
- **核心变更**：
  1. 删除 `packages/video-remotion`、`apps/render/src/component-runtime/`、Compose 中 `component-runner` Sidecar 及 Remotion 许可/依赖包；从 `video-spec` 剔除 `custom_component` 与 `remotion-project`。
  2. 从 `apps/api/app/editing/schemas.py` 与工具层彻底移除 `GeneratorObject` 及 `draw-2d` / `remotion-project` / `image-generation` 延迟生产分支；时间线只保留纯净的一等对象：`VideoObject`、`ImageObject`、`AudioObject`、`SpeechObject`、`TextObject`、`ShapeObject`、`WebObject`，以及编译期指向纯 HTML 沙箱的 `SceneProgram` 引用。
  3. 冻结本轮新增给 `WS-1D` / `WS-2A` 的 `video-spec` 与 `editing/schemas.py` 增量结构（富文本 `spans`、描边/阴影、`text_path`、Rough 形状参数、批量操作输入结构），避免 Wave 1 多名 Codex 同时改核心 Schema 冲突。
- **退出验收**：全仓无 `video-remotion` / `GeneratorObject` / `custom_component` 活跃代码引用；`video-spec` Py↔TS 契约与类型检查一致。

#### `WS-0C` TOS 分域存储与用户级跨会话资产库模型
- **目标**：改变当前平铺 `source-snapshots/`、历史 `video-generated-images/` 与 `demo/` 混用的现状，建立严格的所有者与项目分域目录，支撑跨会话生成素材永久存储与复用。
- **TOS 目录规范**：
  - **平台公共演示**：`demo/`、`music/`、`sfx/`（仅限平台策展资产，`reset_db.py` 保留）。
  - **用户永久资产库（跨项目/跨会话复用）**：`{user_id}/library/{asset_id}/{filename}`（存放生成图、MiniMax H3 生成视频、提取出的透明前景、用户主动收藏/上传的可复用素材）。
  - **项目级工作目录**：`{user_id}/projects/{project_id}/uploads/...`、`{user_id}/projects/{project_id}/snapshots/...`、`{user_id}/projects/{project_id}/outputs/...`。
  - **正式交付导出**：`exports/{user_id}/{project_id}/{output_id}.mp4`（保持公开读策略与签名下载）。
- **数据库与生命周期规则**：
  - 调整 `Asset` 表约束（`ck_asset_owner_set`），引入明确作用域（如允许用户级库资产 `project_id IS NULL AND persona_id IS NULL`，带生成血缘 metadata：`prompt`、`model`、`seed`、`reference_asset_ids`、`camera_motion`、`tags`）。
  - **删除隔离铁律**：`delete_project_files` 仅清理 `{user_id}/projects/{project_id}/` 与该项目专属导出，**绝不误删 `{user_id}/library/`**；`SourceSnapshot` 继续独立保留内容寻址引用，确保跨项目已发布的 `CompositionVersion` 永不断链。
- **退出验收**：Alembic migration 单头通过，跨项目创建/复用用户级资产、删除源项目后目标项目仍可正常预览与导出。

---

### Wave 1：高 ROI 原子能力并行泳道

#### `WS-1A` 音频进轨自动 `audio_profile`（波形振幅 + ±10ms Onset + 气口低谷）
- **目标**：消除 Agent“盲剪”音乐与口播的现状，对齐传统 NLE 轨道波形可视化与踩点能力。
- **施工内容**：
  - 扩展 `apps/api/app/tools/music/beats.py`（复用现有 `PyAV + numpy` 零重依赖）：任何音频或含音轨视频入库/进轨时，自动在后端异步或预处理阶段计算并持久化 **`audio_profile`**：
    - `envelope`：按固定时间窗（如 25–50ms）归一化的 RMS / Peak 振幅序列（同时直接服务前端轨道波形图渲染）；
    - `onsets`：基于频谱通量（Spectral Flux）的瞬态极高点列表（`time_s` + `strength` 0–1，精度 **±10ms**），支持用户自带热歌与任意 BGM 精准踩点；
    - `valleys` / `silences`：极低谷与气口/停顿时间窗（辅助口播删犹豫与 BGM 呼吸切点）；
    - `sections`：能量段落边界（`Intro / Groove / Drop / Outro`）。
  - 将精简后的 `audio_profile` 摘要（主重拍表、高能区、气口区间）随 `inspect_clip` / 资产事实透出给 Agent。

#### `WS-1B` 视觉生成与 B-Roll 统一（MiniMax `image-01` + H3 试点）
- **目标**：打通“缺运镜/转场/氛围素材时，完全站在真实用户端走 **「构思并构造镜头 Prompt → 用户可见/确认（可选先出首帧图）→ 发模型生成 → 永久存 TOS `{user_id}/library/` 复用 → 入轨剪辑」**”的 Agentic 闭环，同步为未来 AI 短剧画布打下生成资产底座。
- **施工内容**：
  - **两段式用户端生成体验（禁止黑盒透传 API）**：
    1. **构造提示词阶段（用户可见）**：Agent 在调用 `generate_image` / `generate_video` 前，必须先结合当前作品 **Style v2**、镜头景别、光影、运镜轨迹与首尾帧连续性构造专业镜头 Prompt；Chat 侧通过 `update_focus` / Activity 清晰呈现「正在构造提示词」，并在付费授权确认卡（或生成回执）中向用户透明展示每个镜头的构造 Prompt 与费用预估，允许用户在真正调 H3 前直接修改镜头描述；默认推荐 **先 `image-01` 出低成本首帧定妆 → 满意后再送 H3 图生视频（I2V）** 以兼顾可控性与成本。
    2. **发模型生产与入库阶段**：接入 **MiniMax Hailuo（H3 视频生成）** 作为试点视频生成 Provider（支持 T2V / I2V / 首尾帧运镜）与现役 `image-01` 生图，走异步 Postgres `MediaJob` 队列（支持单次并发派发多路任务），Activity 实时呈现生成进度；完成后**永久写入 TOS `{user_id}/library/{asset_id}/...` 落成标准可复用 `Asset` + `SourceSnapshot`**，并在 `Asset.meta` 完整保留最终构造的 `prompt`、模型、参考图血缘与运镜参数（方便跨会话 `@` 复用或按原 Prompt 微调重生成）。
  - **极简统一入轨与预算闸门**：
    - 保留免费许可检索（`search_stock_media` / `import_stock_media`）与本地/库引用；提供统一 `add_asset` / `insert_visual` 路径直接消费用户库资产，彻底无 `GeneratorObject`。
    - **防烧费闸门**：H3 批量生成前必须经过数量/费用预估与单轮并发上限守卫，失败全额释放预占。
    - **验收必须站在用户端 Chat 跑通**（不能只写脱离对话的后台脚本拼 API），在 ¥20 预算上限内通过真实用户 Chat 生成 HongKong 氛围/运镜空镜 + 1 段真人口播样片并永久保留在 TOS 用户库供后续剪辑复用。

#### `WS-1C` 端侧轻量人像前景抠像 `extract_subject`
- **目标**：不依赖昂贵云端大模型，按本地剪辑软件路线跑通快速人像前景分离，解锁视频 4 左侧“人物无背景叠 B-Roll / 模糊背景分栏”的高阶口播构图。
- **施工内容**：
  - 选型并集成商业许可清晰的轻量端侧 ONNX 模型（如 Apache 2.0 `MODNet` / `PP-Matting` 或 MIT `RMBG/BiRefNet` 轻量版，ONNX Runtime 执行），独立封装为 Worker processor / 原子工具 `extract_subject(source_id, ...)`。
  - 输出带 Alpha 通道的前景视频/图像资产（如 WebM VP9 Alpha / PNG 序列包或配套 Matte 蒙版资产），存入 TOS `{user_id}/library/` 并返回可入轨的 `SourceSnapshot`，直接以普通上层图层叠加在任意模糊底图、实景 B-Roll 或动态文字之上。

#### `WS-1D` `TextObject` & `ShapeObject`/贴纸 表现力升维
- **目标**：把视觉排印与装饰原子能力拉齐到 `@rookie/sound-engine` v3 的商业水准，支撑高网感口播花字、知识手绘注解与杂志风排版。
- **施工内容**：
  - **`TextObject` 扩展**（Python Schema + TS `video-spec` + HTML 渲染 `visuals.ts`）：
    1. `spans[]` 行内富文本分段样式（同一句字幕里局部关键词独立字号、颜色、字重、背景高亮）；
    2. `strokes[]` 多层描边（如内白边 + 外彩边）与 3D 偏移阴影 / 外发光；
    3. 渐变文字填充与胶带/笔刷/斜切背景框；
    4. `text_path` SVG 路径排字（弧形/波浪环绕标题）；
    5. 绑定 `@rookie/motion-math` 的逐词/逐字弹性入场与节奏缩放。
  - **`ShapeObject` & 贴纸体系**：
    - 给 `ShapeObject` 增加 **Rough.js（MIT）手绘风参数**（手绘圆圈、下划线、箭头、标注框，直接服务知识片与口播划重点）；
    - 接入商业友好开源贴纸/图标源（**Microsoft Fluent Emoji (MIT) / Google Noto Animated Emoji (Apache 2.0) / Lucide & Phosphor Icons (MIT)**）作为轻量资产或内置矢量包，按普通图层叠加。
  - **多构图底层正交化**：确保 `filter.blur` + 多轨层级 + `VisualMask`（圆窗/胶囊/路径）+ Alpha 抠像前景可以任意自由组合，不写死任何固定分屏模板。

---

### Wave 2：高密度编排、HTML 统一通道与场景化 Skill

#### `WS-2A` 高密度批量轨道事务工具
- **目标**：让 Composition 与编辑器工具从容支撑 HongKong Vlog 那种 10 秒内包含 **40–60 个短 Clip（碎切镜头、色块、蒙版、快闪变字、重拍音效）** 的真实工程形状。
- **施工内容**：
  - 为 `insert_visual`、`insert_text`、`insert_audio`、`split_clip`、`animate_object`、`set_mask` 补齐**数组级原子批量事务**（单次工具调用提交一批按 `audio_profile.onsets` 或词轴对齐的 Clip，共用 CAS 版本写入与回滚保护），避免 Agent 串行调 40 轮导致轮次爆炸与状态漂移。

#### `WS-2B` HTML 动态图形安全沙箱通道 + 统一 `Use template` / `Use prompt` 入口
- **目标**：补回淘汰 Remotion 后的自由动态图形创作力，并打通首页两个入口的统一体验。
- **施工内容**：
  1. **HTML 动态程序通道**：升级 `apps/render/src/html-runtime/` 与 `tools/video/programs.py`，允许 Agent 提交受控的纯 **SVG / Canvas2D / WebGL + `@rookie/motion-math`** 场景模块，经静态 AST/CSP 安全审计后进入普通 `SceneProgram`（支持透明背景叠加、Word Ruler 对齐、Live iframe 0 秒预览、点击/框选反查及 `scene_digest` 5 秒级单幕热改）。
  2. **统一创作起点**：消除首页 `Use template` 与 `Use prompt` 的割裂体验——二者均进入同一个 Chat 创作主链，区别仅在于初始携带的上下文不同（参考工程槽位骨架 vs 灵感提示词），支持用户随时在对话中增删场景、生成新素材替换槽位并导出成片。

#### `WS-2C` 细粒度场景化 Skill 矩阵 + `/` 提示占位符 + 启发式参考看片
- **目标**：彻底重塑 Skill 产品形态与 Prompt 架构，既让真实用户开箱即用、零门槛触发专业结果，又保证 LLM 真正 Agentic、不画地为牢。
- **三大升级**：
  1. **具体场景化 Skill 拆分（取代宽泛大类）**：
     - 将粗粒度大类拆分为用户一眼看懂的具体能力 Skill（示例矩阵，可按标杆验证扩充）：
       - 信息流与口播统一收束为内部工艺包 `feed-and-talking-head-craft`（`visibility: internal`，已废弃并删除旧 `/feed-talking-head` 公开 Skill），其余公开口播 Skill 保留 `/pro-interview-cut`（专业访谈/创始人干货精剪）与 `/story-talking-head`（夹叙夹议/测评种草口播）；
       - 知识与动态视觉：`/vox-editorial-explainer`、`/paper-collage-explainer`、`/kinetic-typography`、`/minimalist-product-ad`；
       - Vlog 与复刻：`/beat-vlog`（强踩点城市/旅行 Vlog）、`/reference-recreator`（参考视频拆解复刻）。
     - **保持渐进式加载**：主系统 Prompt 只投影精简的 `available_skills` 大纲索引，Agent 仍通过 `load_skill` 按需读取具体 Skill 正文与示例片段。
     - **前端 `/` 交互升级**：每个 Skill 定义可配 **`prompt_placeholder`**；用户在 Composer 输入 `/` 选择 Skill 生成 Pill 后，输入框即刻展示该 Skill 的专属引导占位文案并支持 `Tab` 一键填入（参考设计已确认）。
  2. **启发式 Skill 写作准则与总 Prompt 创造性兜底（参考菜单，非死板禁令）**：
     - 所有 Skill 正文只写**第一性原理 + 可选风格/版式参考菜单 + 正交原语组合思路**；**禁止写死“必须怎样、禁止某类排版”**，鼓励 LLM 结合用户实际想法与素材状况自由创作或混搭。
     - **总 Prompt 启发式创造心法**（不靠死规则拦截）：当用户提出的效果超出原生静态字段覆盖时，不要机械回复“不支持”，而是按三层自主解题——① 优先组合现有原生正交原语（可编辑/可反查）；② 原生原语表达不了的定制图形、动效、视觉隐喻或特效，**根据自己的理解直接用 HTML `SceneProgram`（SVG / Canvas2D / WebGL）写代码生成**，或缺真实镜头时走生成资产补足；③ 仅当穷尽原生组合、代码生成与素材生成仍无法满足（如缺少真实本人实拍、物理素材余量不足或权限受限）时，才直接诚实告知做不到并给出替代方案。
  3. **启发式参考视频拆解**：
     - 升级 `probe_reference_video` 为“多模态联合观测包”：输出自适应关键帧 Contact Sheet + 切点高清帧 + `audio_profile`（±10ms 重拍与能量段落）+ ASR 词轴 + 物理规格；Prompt 层清晰映射平台现有原子能力组合，由大模型自主读片拆解并诚实告知可复刻边界与需生成/补录素材。

---

### Wave 3：新基线总回归与真实交付验收

#### `WS-3A` 「Chat-Origin 多轮回归 Case 表」与全真验收门禁
- **执行纪律**：**必须在 Wave 0–2 全部合流并重启全栈服务后执行。** 底层 `make test-fast` / `test-chat` / `test-infra` / `test-web` / `test-render` 守数学、权限、计费、迁移与管道不退化；主业务能力验收统一以以下**多轮真实 Chat Case 表**为准（锁用户可见行为、多轮局改保真、无内部 ID 泄漏与 1080p/48kHz 客观音画，绝不锁 LLM 文案）：

| Case ID | 真实业务场景 | 多轮对话流程（3–4 轮） | 核心检验维度 |
|---|---|---|---|
| `CASE-01` | 知识观点文稿 → 杂志风图解动画（图 5 素材） | 粘贴观点图文 → 选风格/版式拍板 → 局改第 3 幕视觉隐喻或换 Style → 导出 1080p | HTML 动态图形/富文本/Rough 标注、0 秒预览、单幕热改缓存、叙事留白 |
| `CASE-02` | 高网感信息流口播精剪（视频 4 目标） | 传口播原片并选 `/feed-talking-head` → 拍板气口/B-Roll 策略 → 局部改花字颜色与换 1 段抠像前景背景 → 导出 | ASR 删气口、推镜、`extract_subject` 人像抠像叠 B-Roll/模糊底、Rich Spans 花字、SFX 密度 |
| `CASE-03` | 强踩点城市 Vlog（视频 2 目标） | 传 10+ 段手机碎片段 + 带鼓点音乐（`/beat-vlog`）→ 批量生成 40+ 卡点 Clip → 调某两镜切点与变色标题 → 导出 | `audio_profile.onsets` 踩点精度、批量轨道事务、蒙版/快闪文字、J/L-Cut 现场声 |
| `CASE-04` | MiniMax H3 定制运镜素材生成 + TOS 复用 | 要求做一段缺实拍镜头的商业短片 → 授权并发调用 H3 生成入 `{user_id}/library/` → 剪辑成片 → **开新项目 `@` 复用同一资产** | `generate_video` (H3) 生产闭环、费用授权、TOS 用户库持久存储与跨会话复用、删除隔离 |
| `CASE-05` | 参考视频启发式复刻 | 传一条参考短片问“能做类似的吗” → Agent 拆解结构并一轮拍板 → 用自有/生成素材复刻 → `cmp` 对比精修 | 联合观测包启发式拆解、诚实边界说明、参考风格与节奏还原度 |
| `CASE-06` | `Use template` = `Use prompt` 统一流 | 从模板或提示词起点入 Chat → 替换部分槽位视频/文字 → 对话追加一幕新场景 → 导出 | 两种起点完全共享同一 Chat 编辑与渲染主链 |
| `CASE-07` | Live 画面点选/框选精准局改 | 预览页点选某对象注入引用 → 发指令“只改这个标题字号与描边” → 验证其余幕与音轨 | `hitTest` 精确归属、`scene_digest` / `audio_digest` 零重渲复用 |
| `CASE-08` | 边界诚实、中途 Stop 与恢复 | 要求延长无源余量实拍 / 侧聊追问不毁稿 / 导出中 Stop 再续改 | 拒绝越界编造、零扣费回滚、硬刷新消息与版本一致性 |

---

## 3. 已提前封堵的架构缺口与防返工约定

为确保多 Codex 并行施工不产生隐性返工，本轮明确收口以下 6 项设计边界：

1. **旧版 `GeneratorObject` / `custom_component` 清理边界（`WS-0B`）**：因当前处于未正式对外上线的新代重构期，删除 `GeneratorObject` 与 Remotion 后不维护双轨运行时渲染胶水；开发数据库在 `WS-0B`/`WS-0C` 合流后执行迁移或 `reset_db.py --yes` 重建洁净基线（仅保留 `demo/`、`music/`、`sfx/`）。
2. **先建纯 HTML 动态通道边界，再摘除生产入口（`WS-0B` vs `WS-2B`）**：`WS-0B` 先从 Schema 契约层清掉 Remotion/`GeneratorObject` 并保留/定义 `SceneProgram` 接口，使 Wave 1 轻装上阵；`WS-2B` 补齐 Agent 可动态提交的安全 HTML/SVG/Canvas2D/WebGL 程序编译与沙箱校验。
3. **贴纸与手绘标注的对象归属（`WS-1D`）**：情绪贴纸/矢量图标不塞进 `TextObject`（避免污染文字排版模型），统一按**轻量 SVG/PNG 资产走 `ImageObject`** 或 **增强 `ShapeObject`（含 Rough 手绘与内置图标 path）** 落轨。
4. **“看参考片”的多模态容错（`WS-2C`）**：不假设所有模型厂商支持直传原始视频字节；统一构造含高密度关键帧 Contact Sheet + 高清切点帧 + 精确 `audio_profile`（±10ms Onset）+ ASR 词轴的联合证据包，保证模型无关性与毫秒级时间精度。
5. **TOS 用户库删除保护（`WS-0C`）**：严格区分 `{user_id}/library/`（用户资产库）与 `{user_id}/projects/{project_id}/`（项目文件）；删除项目绝不清理用户库，且 `SourceSnapshot` 保持不可变引用计数/防误删。
6. **H3 批量视频生成预算闸门（`WS-1B`）**：单次批量生成多段 H3 视频前必须触发额度预估与用户授权边界，严防失控循环消耗积分；失败任务自动释放预占。
