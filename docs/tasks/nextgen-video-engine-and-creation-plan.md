# 下一代视频引擎与创作主规划 · 四维正交架构与并发泳道

> 当前施工合同 · 更新于 2026-12-01（基线已合入 `feat/next`）。排期入口见 [PROGRESS §0](../PROGRESS.md)。长期约束见[作品模型](../VIDEO_PROJECT.md)、[渲染合同](../RENDERING.md)、[HTML 运行时薄契约 v1](../HTML_RUNTIME_CONTRACT.md)、[Agent 合同](new-agent.md)、[声音架构](../MUSIC_ARCHITECTURE.md)与 [Chat 架构](../CHAT_ARCHITECTURE.md)。

## 0. 核心指导方针 · 不破不立，一通百通

1. **零历史包袱清理原则**：增量开发中，凡发现既有流程图环节不合理、Tool 命名或拆分低效、模块抽象冗余拖慢迭代，**直接重构、改名、合并或删除旧实现**。禁止为了迎合旧错误设计堆叠“双轨兼容胶水”导致系统臃肿。
2. **唯一需要守住的兼容边界**：已交付历史数据资产的只读可回放性（历史 `Output` 可播、既有 `slot_blueprint_v1` 可读、既有费用与版本账本血缘不断裂）。代码架构与交互路径不受旧实现绑架。
3. **三条防返工红线**：
   - 冻结旧 Remotion `MotionBlock`、`motion-kit` 与 `@remotion/three` 扩建；新能力全部建在 HTML 运行时薄契约与新内核之上。
   - 不向旧预设追加临时 `style_dna` 补丁；画风统一收敛到 Style System v2。
   - 60 秒全要素压测门禁、渲染核、混音、词尺、Style v2、自检、实时 `iframe` 精修与编号色块脱敏模板工具共同验收后，才批量生产 Phase 4 标杆片与公开 `Use template` 卡片。

## 1. 四层正交架构与已合流基线

| 层 | 导演可以控制什么 | 独立变化的边界 | 当前基线状态 |
| --- | --- | --- | --- |
| **HTML/WebGL 渲染与动效内核** | 将结构化场景、固定素材与逐帧参数编译为可随机定位的画面与整片音频 | HTML 是编译产物；作品身份、对象、时间窗与撤改留在不可变 `CompositionVersion` | **已落盘**：Phase 0 实测闭环 + [HTML 薄契约 v1](../HTML_RUNTIME_CONTRACT.md) + `@repurposer/html-runtime-contract`（真 Chrome 双态往返 `MAE=0`） |
| **FCP 多轨原子时间轴与 Word Ruler** | 视觉、人声、字幕、音乐、音效独立落位；支持 Zero-Voice Hook、Show-Don't-Tell 留白、J/L-Cut、跨幕连读与单词级踩点 | Scene 标记叙事范围；作品时间用版本 timebase，源时间用 90 kHz 整数 tick，帧号编译时量化 | **已落盘**：无旁白幕、跨幕 `insert_audio`、`inspect_clip(include_word_timings=true)`（配音 + 上传 ASR） |
| **Style System v2** | 轻量美术指导包（`Auto` 自动选风 + `Add style` 补充参考），记录生图媒介、字体、调色、光影与运动质感 | 同一画风不锁死布局、声画节奏或字幕密度；构图与切点由导演逐段决定 | **待施工（泳道三）** |
| **导演总账本、Skills 与视觉自检** | 模糊指令/参考片拆解 → 1 轮大师引导 → 冻结轻量《总账本》（`creative_state`）→ 原生工具执行 → 3×3 Contact Sheet 与 `cmp` 对比自检 | Chat、版本、费用授权与导出作业各守身份；唯一内容写口为 `apply_composition_edits`，绝不恢复重型 Workflow/Graph/Run 多表 | **审片内核已落盘（v5）**；导演总账本、Reference Probe、CC0 B-Roll Tool、交付前阻断门与 7 大 Skill 排入 Phase 2B |

用户在对话中定方向，在画面上框选对象，通过中途拍板卡与版本对照精修。多轨时间轴供工具与编排引擎操作，Workbench 保持零传统多轨时间轴的直觉入口。

## 2. 依赖与并发泳道

```mermaid
flowchart TD
    B0["已合流基线 · FCP 词尺 + 审片 v5 + HTML 薄契约 v1"] --> PK["Phase 1 硬门禁 · 60 秒 1800 帧全要素炫技与双引擎压测 PK"]
    PK --> R["泳道一 · 生产 Render 内核、按幕缓存与整片混音"]
    PK --> W["泳道二 · Web Live iframe 与归一化对象反查"]
    PK --> S["泳道三 · Style v2、蒙版卡点原语与 @repurposer/motion-math"]
    B0 --> D["Phase 2B · 导演总账本、Reference Probe、CC0 B-Roll、交付前阻断门与 7 大 Skills"]
    S --> D
    R --> T["Phase 4 前置 · Composition 级编号莫兰迪色块脱敏模板工具"]
    S --> T
    T --> P["Phase 4 · 5-Tab 标杆成片与公开 Use template 卡片"]
    D --> P
    W --> P
    R --> P
```

## 3. Phase 0 选型定论与 Phase 1 硬门禁（60 秒 / 1,800 帧商业级压测 PK）

### Phase 0 已验证结论

- **画面内核**：自研极薄 Node/CDP 帧核（PTS 实测 0 帧偏差 + 滑窗帧回收 GC + 多页面并行抓帧 + 按 `scene_digest` 幕级缓存）。不依赖 `@hyperframes/producer` 及其 `studio-server`（规避 `-1` 源帧偏移与端口补丁）。
- **混音内核**：复用 Apache-2.0 的 `@hyperframes/core` + `@hyperframes/engine`（`processCompositionAudio` + 零前瞻 `worklet-compressor`，预览与导出共享 Web Audio Graph），修正 `adelay` 为按采样数对齐（`adelay=<samples>S`），保留 `encodeBaselineMp4` 与 `verifyAudioWindow`。生产 Linux Sidecar 与本地均使用**完整标准可再分发 FFmpeg**（禁用缺滤镜的精简 FFmpeg）与 **Node.js 22 LTS**（不引入 Bun）。
- **动效与 3D 栈**：**100% MIT/ISC 纯净主栈已补齐**——`Motion 14` (MIT) 负责通用编排与抢占、`D3 7` (ISC) 负责地图/力导向/层级/Voronoi/数据动效、`Three.js` (MIT) 负责 3D、内置 `@repurposer/motion-math`（含 AE 表达式 `wiggle`/`overshoot`/`followDelay`/`speedGraph`/`pathLoop` 与 **83 行 0 依赖纯 MIT `subpathMorph`**，实测 R7 带孔图标 `120/120` 保孔、`12/12` `MAE=0`）。`Anime.js v4`（R3/R4/R5/R7 失效）与 `Babylon.js`（9.3× 包体）正式淘汰；`GSAP` 不作生产核心依赖，但纳入下方 60 秒极限压测作为视觉与工程上限对照。

### Phase 1 前置硬门禁：60 秒（1,800 帧）全 API 商业级压测 PK

既有 4 秒与 18 秒样本不足以暴露真实 60 秒商业成片的长跑瓶颈。正式落地生产 Render 内核前，必须用**同一条 60 秒（1,800 帧 @ 30 fps，1920×1080）满配旗舰级炫技片**完成真实同口径压测 PK：

- **影片复杂度（最大 API 深度融合，禁止玩具 Demo）**：12–15 幕完整商业片，必须原生融合 **D3 7**（复杂地理/拓扑/数据变形与动态坐标）、**Motion 14**（嵌套时间线、Spring/布局平滑过渡、可变字体排印）、**Three.js**（真实 PBR/透射/发光相机运镜 `heavy_3d` 幕）、**GSAP**（全高级插件上限对照 vs 纯 MIT/ISC 等价实现，含商业许可边界记录）、**多原语蒙版与画中画（PiP）**、**复杂关键帧速度曲线与跨幕高级转场**、以及 **60 秒四总线整片混音**（旁白 + 音乐动态闪避 + 多层 SFX + Foley）。
- **双引擎同台对比**：
  1. **路线 A（自研薄帧核）**：遵循 [HTML 运行时薄契约 v1](../HTML_RUNTIME_CONTRACT.md)，多页并行抓帧 + 滑窗 GC + `scene_digest` 按幕缓存 `concat` + `@hyperframes/engine` 整片混音（含采样级 `adelay` 修复）；
  2. **路线 B（HyperFrames 全套）**：`@hyperframes/core` + `@hyperframes/engine` + `@hyperframes/producer` 同片全流程渲染。
- **必须交付的量化证据**：
  1. **60s 整片冷渲对比**：总耗时、逐幕 `ms/f`（区分普通幕与 `heavy_3d` 幕）、峰值 RSS、临时磁盘峰值、PTS 偏移帧数、进程/句柄泄漏数、包体大小；
  2. **单幕局部热重渲对比**：仅修改中间 1 幕（4 秒 / 120 帧）文字或动效后重出全片，验证路线 A 的 `scene_digest` 缓存 + `concat` + 整片混音能否稳定打进 **5–10 秒级**，并对比路线 B 重渲耗时；
  3. **1,800 帧确定性与播放验真**：冷启乱序抽样 20 帧（覆盖首尾、3D、D3、蒙版、画中画、转场边缘）`RGB8 SHA-256` 一致且 `MAE = 0`；0 次 OOM / WebGL Context Lost / 公网请求；AVPlayer 与 Chrome 60 秒 1× 完播 0 丢帧；音画同步与窗口验证误差 `≤ 1 ms`。

## 4. 已合流能力明细与单列基线问题

### 时间轴与统一词尺（已合流）

- `create_video.shots[]` 任一幕可省略旁白；`insert_audio` 支持将固定配音/录音（`scene_id=None`）落入 `trk_dialogue` 并同次生成全局词级字幕；局部替换/删除视觉 Clip 保留全局音轨与字幕坐标。
- `inspect_clip(clip_id, include_word_timings=true)` 统一换算 READY/ALIGNED 配音与上传视频/播客 ASR 的绝对词时间、相邻词间隙及 BGM 闪避区间（`duck_windows`）。

### 视觉自检与审片内核 v5（已合流）

- 现役 `review_video` 面向用户显式 `@output` 选定的历史成片。默认用 PyAV 按 `cut_frame` 剥离转场重叠、抽每幕稳态中点，生成 3×3 无裁切带顶部角标 Contact Sheet（>9 幕分页）；`at_seconds` / `motion_scene_id` 保留单帧高清细查；确定性检查始终运行在未加角标的原单帧上。
- v5 报告持久化页摘要、帧映射、抽帧拼图耗时与 `_editorial_rhythm`（幕长分布、无旁白帧、1:1 幻灯片率、跨幕人声与视觉层次）。Apple M2 实测 16 幕抽帧拼图冷/热 p95 均 `< 200 ms`（横 187.1 / 140.3 ms，竖 176.2 / 153.5 ms），冷存证 PUT 从 16 次降至 2 次。

### 单列待修的 6 项既有基线失败（Phase 2B 顺手清理）

基线 `6071ef4b` 及合并后的 `feat/next` 在 `apps/api/test/chat_origin/test_editing_splits_and_authoring_storage.py` 存在 6 项既有的 `editor_recovery` 通用收尾失败（`test_edit_sequence_replay_and_safe_boundaries` 及 5 组 `test_partial_edit_final_message[...]` 恢复摘要缺失已提交细节），须在 Phase 2B 专项修复，不与引擎施工混淆。

## 5. Phase 2B · 大师级导演收敛（模糊指令 → 总账本 → 开工）

真实用户与老板 90% 的开场是**模糊指令**（“这样的视频你能做吗？”、“做一个 Apple 风格的文字动画”）。导演层与工具层统一收敛到 4 步大师级服务闭环：

1. **轻量化 Reference Probe（借鉴 `rea-video` 思路）**：用户上传参考视频时，复用 `SourceSnapshot` + Contact Sheet + 音画信号分析，快速输出紧凑的制作构成摘要（实拍 / 2D MG / 3D / 图解占比、镜头节奏、可原生还原 vs 需用户补料/配图的边界），绝不盲目答应或靠猜开工。
2. **1 轮大师收敛引导 → 轻量《总账本》**：先读官网或参考片摸底，再用一次 `ask_user` 只确认 **1–3 个真正决定方向的拍板点**（每题附推荐默认值并允许一键跳过）；拍板后将情绪与声画节奏主轴、Style v2 视觉锚点、逐幕素材分工与关键转场写入既有 `creative_state`《总账本》（0 新重表），随后调 `update_steps` 开工。
3. **开源/CC0 视觉 B-Roll 工具对（0 新 SQL 表）**：完全复用 `search_sfx` / `import_sfx` 的“候选检索 → 服务端验权下载固定为 `SourceSnapshot`”范式，新增 `search_stock_media` + `import_stock_media`，接入商业许可清晰的 **Pexels**、**Wikimedia Commons**（CC0 / Public Domain / CC-BY）与 **Internet Archive**，补齐访谈、科普、Vlog 的真实空镜与历史素材缺口，同时记录来源、许可与 SHA-256。
4. **`cmp` 对比审片、交付前阻断门与 7 大 Skill 重写**：
   - 复用 Contact Sheet 拼图内核，支持 `Before | After` 与 `Option A | B` 同帧对比图（`cmp`），提升精修与选方案效率；
   - 将首次自动交付前阻断门独立接入（待新渲染内核、按幕缓存及重渲授权/计费边界就绪后，复用同一 v5 观察与审片内核）；
   - 按 FCP/AE 导演工法重写 7 个内置 Skill：

| Skill | FCP / AE 导演要点 |
| --- | --- |
| `generative-motion` | 用可 seek 的曲线、延迟与镜头层次组织视觉运动 |
| `brand-promo` | 用静默开场、产品特写与独立旁白建立品牌节奏 |
| `kinetic-launch` | 让蒙版、音乐强拍、速度曲线和剪切点分别可调 |
| `text-animation` | 将原生文本片段落到词边界，保留可编辑文字与字形动效 |
| `knowledge-explainer` | 允许一句跨图解与证据镜头，结合 CC0 资料图与阅读留白 |
| `vlog-editing` | 用原声 J/L-Cut、环境声与跨幕旁白衔接现场 |
| `talking-head-video` | 按实拍 ASR 读词剪停顿，让 B-roll（含 CC0 检索）盖在连贯口播上 |

## 6. 薄契约冻结后的三条并行泳道

- **泳道一 · Render 内核与整片混音**：将 `video-spec` 编译为符合 [HTML 运行时薄契约 v1](../HTML_RUNTIME_CONTRACT.md) 的受控包；导出走隔离 Chromium + 完整标准 FFmpeg；按 `scene_digest` 实现 2–8 秒幕级缓存与 `concat`（局改导出目标 5–10 秒），音频始终整片混音。历史 Remotion 版本继续按固定引擎回放。
- **泳道二 · Web Live `iframe` 与对象反查**：以 `<iframe sandbox="allow-scripts">`、严格 CSP 与带版本身份的 `postMessage` 挂载同一运行时包；实现 0 秒实时预览与归一化框选/点选反查（返回 `scene_id / clip_id / object_id` 注入 Chat），零传统多轨时间轴 UI。
- **泳道三 · Style v2、蒙版卡点原语与 `@repurposer/motion-math`**：美术指导包映射到字体、生图媒介、调色、光影与动效手感；落地 D1 级 5 原语蒙版卡点与纯数学动效库（AE 表达式 + 曲线升级版 `subpathMorph` + 方向运动模糊 + 确定性 Bento/文字扰动）。AI 抠像 `extract_subject` 暂缓。

## 7. Phase 4 · 一键编号色块脱敏模板工具与标杆发布

- **前置工具（`templatize_composition`）**：输入任意已授权固定 `CompositionVersion`，按作品时间、轨道层序与槽位路径确定性编号 `1..N`，生成纵横比匹配的编号莫兰迪色块底图替换可换视觉媒体，**100% 保留时间线、蒙版、裁剪、变速、关键帧、转场与音轨编排**；一次产出脱敏演示片与可公开 `slot_blueprint_v1`，同步校核保留音文/内嵌图的公开授权资格，缺权则阻断公开并指出具体槽位。
- **标杆成片与公开卡**：5 个首页 Tab 样片统一过导出、自检与脱敏门禁。优先落地 `motion-design` 动态设计师 Showreel、`split-match` 圆形蒙版快剪、9:16 探店双屏 Vlog（`kodak_warm` + 画中画 + 胶囊字幕）、9:16 视觉化口播（ASR 去停顿 + B-Roll 切出 + `karaoke_focus`），再刷新 `product-promo`、`vlog` 与 `swiss-grid`，彻底替换官网旧 Demo。
