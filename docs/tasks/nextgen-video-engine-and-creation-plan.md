# 下一代视频引擎与创作主规划 · 四维正交架构与并发泳道

> 当前施工合同 · 更新于 2026-12-01（基线已合入 `feat/next`）。排期入口见 [PROGRESS §0](../PROGRESS.md)。长期约束见[作品模型](../VIDEO_PROJECT.md)、[渲染合同](../RENDERING.md)、[HTML 运行时薄契约 v1](../HTML_RUNTIME_CONTRACT.md)、[Agent 合同](new-agent.md)、[声音架构](../MUSIC_ARCHITECTURE.md)与 [Chat 架构](../CHAT_ARCHITECTURE.md)。

## 0. 核心指导方针 · 不破不立，一通百通

1. **零历史包袱清理原则**：增量开发中，凡发现既有流程图环节不合理、Tool 命名或拆分低效、模块抽象冗余拖慢迭代，**直接重构、改名、合并或删除旧实现**。禁止为了迎合旧错误设计堆叠“双轨兼容胶水”导致系统臃肿。
2. **唯一需要守住的兼容边界**：已交付历史数据资产的只读可回放性（历史 `Output` 可播、既有 `slot_blueprint_v1` 可读、既有费用与版本账本血缘不断裂）。代码架构与交互路径不受旧实现绑架。
3. **反“预设惨案”原则（大师剪辑新秀，而非预设调用家）**：严禁再次堆砌几十个死板黑盒的 `preset_id`（旧 Remotion `MotionBlock` / `text-presets` 的覆辙）。丝滑文字动画与电影级转场来自**极少量可自由组合的正交底层原语**（可变字体轴、通用几何/SVG 蒙版、统一运动数学、方向动态模糊、空间坐标接力与词级标尺）＋**大师级导演心法（Skills）**，让 Agent 像真正剪辑师一样按剧情自由编排，绝不做机械挑预设的工具人。
4. **模型无关的 Agent Harness 原则**：系统能力长在**强校验契约 + 结构化观察闭环（词尺、3×3 Contact Sheet、节奏诊断、`cmp` 对比）+ 轻量《总账本》+ 正交原语与清晰导演心法**上，不绑定单一模型厂商的隐性癖好，确保接入任意主流 LLM Provider（Claude / OpenAI / Gemini 等）都能稳定产出大师级商业成片。
5. **三条防返工红线**：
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
    B0["已合流基线 · FCP 词尺 + 审片 v5 + HTML 薄契约 v1 + 60s 双盲压测收官"] --> R["泳道一 · 生产 Render 内核、双缓存(画面+音频)与零 HyperFrames 原生混音"]
    B0 --> W["泳道二 · Web Live iframe 与归一化对象反查"]
    B0 --> S["泳道三 · Style v2、可组合视觉/排印/转场底层原语与 @repurposer/motion-math"]
    B0 --> D["Phase 2B · 导演总账本、Reference Probe、CC0 B-Roll、交付前阻断门与 7 大 Skills"]
    S --> D
    R --> T["Phase 4 前置 · Composition 级编号莫兰迪色块脱敏模板工具"]
    S --> T
    T --> P["Phase 4 · 5-Tab 标杆成片与公开 Use template 卡片"]
    D --> P
    W --> P
    R --> P
```

## 3. 渲染、混音与动效定论（Phase 0 + 60 秒 1,800 帧双盲压测已收官）

两支独立 60 秒（1,800 帧 @ 30fps，1920×1080）全 API 商业旗舰片（`spike/pk60-codex`《一滴光》与 `spike/pk60-neon`《ROOKIE NEON // 2027》）在同机完成冷渲、单幕 120 帧热改、20 帧冷启乱序与 MIT vs GSAP 对照实测，核心选型全部一锤定音：

- **画面内核（彻底锁定自研极薄帧核，正式放弃 `@hyperframes/producer`）**：自研路线 A 在 60s 冷渲中比路线 B 快 **2.2×–3.49×**（`127.8s / 224.5s` vs `281.3s / 784.5s`），支持按幕 `scene_digest` 缓存复用（`12/13` 与 `13/14` 幕实测零重渲）与 0 帧源视频 PTS。路线 B 暴露 5 项生产死穴：macOS `auto` GPU + 4w 死锁 300s、无按幕缓存导致改 1 幕需重等 5–13 分钟、源视频提前 `-1` 帧、非 3 倍帧 SFX 系统性偏 `-16 samples`、AAC 窗长溢出 `+480 samples (+10 ms)`。
- **混音内核（彻底甩掉全部 `@hyperframes/*` 生产依赖，零外部包）**：60s 压测暴露 `@hyperframes/engine` 的 `processCompositionAudio` 串行拉起 5 轮 `OfflineAudioContext` 单音频就吃掉 **11.5–14.3 秒**，直接击穿 5–10 秒热改目标。生产环境**不引入任何 `@hyperframes/*` 包（`producer` / `engine` / `core` 全部清零）**：
  - **四总线分工与存量迁移路径（不破不立）**：电影级混音按职责分为四条汇流总线——**`voice`**（旁白与实拍口播原声：高通去轰鸣 + 人声压缩，并输出包络触发音乐避让）、**`music`**（BGM 铺底：受 `voice` 触发自动闪避 `-5~-6 dB` 与 `870–1450 Hz` 人声频段挖坑）、**`sfx`**（转场 Whoosh/Hit/Riser/UI 提示音：保留高瞬态冲击力、`adelay=<samples>S` 精准踩切点）、**`foley`**（36 条实录拟音与近场环境声：独立空间质感，不与 `sfx` 轰鸣打架），最终四总线汇入 Master（`-16 LUFS` / `≤ -1.5 dBTP`）。
  - **既有代码切换落点**：① `packages/html-runtime-contract` 已自持四总线 Schema，泳道一按不破不立原则将 DOM 标签 `<hf-audio-group>` 统一更名为自有 `<rookie-audio-group>`；② `packages/video-spec`（现役轨道角色为 `dialogue / music / effect`）扩展/对齐四总线（新版本支持 `foley`，历史版本的 `dialogue → voice`、`effect → sfx` 在编译入口 2 行映射，兼容既有成片回放）；③ 重构 `apps/render/src/audio.ts`，剥离旧 `@remotion/compositor` 二进制查找与 `libfdk_aac` 硬编码，切换为**标准 FFmpeg 四总线滤镜图混音器**（60s `< 1.5s`、`adelay=<samples>S`、`audio_digest` M4A 缓存、原生 AAC 256k + 保留 `verifyAudioWindow`）；④ 浏览器实时预览用自研极薄 Web Audio Graph 消费同一份四总线 JSON（复用 `@repurposer/sound-engine` 既有 Audio EQ Cookbook 与零前瞻限幅数学）。生产环境统一 **Node.js 22 LTS** 与**完整标准可再分发 FFmpeg**。
- **动效与 3D 栈（100% MIT/ISC 纯净闭环，不引入 GSAP）**：`Motion 14` (MIT) + `D3 7` (ISC) + `Three.js` (MIT) + `@repurposer/motion-math`（含 83 行纯 MIT `subpathMorph`，60s 压测连续 270 帧 **7 孔 270/270 全保孔**、视觉上限与 GSAP 3.15 无代差、单幕体积小 `1.6×–11.5×`，彻底规避 Webflow 非 OSI 许可对多租户收费视频编辑 SaaS 的法务红线）。

### Phase 1–3 必须遵守的四条 60 秒生产铁律

1. **双缓存键隔离（`scene_digest` + `audio_digest` 已编码 M4A）**：单幕视觉局改在 `audio_digest` 未变时，只重渲目标幕（多分片并发约 `5s`），直接复用缓存 48 kHz M4A 走 `-c:v copy -c:a copy`（`0.15s`），将 60s 商业片局部修改稳稳锁进 **5–8 秒级**；仅在音轨变动时才触发重混音。
2. **禁止大媒体内联进入口 HTML**：字体、实拍与音轨一律按 [HTML 薄契约 v1](../HTML_RUNTIME_CONTRACT.md) 走包内相对路径 `assets/` 与受控本地回环服务，禁止 base64 内联导致入口 HTML 膨胀至数十 MB。
3. **绝对确定性 `MAE = 0` 三条运行时死规矩**：
   - 凡用 Motion 14 驱动 DOM/SVG，必须在 `on("change")` 内同步提交写入，**严禁设置 `controls.time` 后同步读取外部缓存变量**（否则触发 1 帧异步滞后）；核心几何、排印与曲线优先使用 `@repurposer/motion-math` 闭式纯函数；
   - 逐字揭露与卡片入场禁用会引发 Chromium 合成层重光栅的 `will-change` 与非必要 `scale()/transform` 亚像素漂移，优先整数像素布局定位与 `clip-path` 遮罩；
   - `heavy_3d` 幕严格单页共享 1 个 `WebGLRenderer({ preserveDrawingBuffer: true })` 并显式 `render()`，确保 1,800 帧 0 次 WebGL Context Lost。
4. **封装编码器与精确窗长兜底**：生产标准 FFmpeg 封装统一明确采用可用可再分发 AAC 编码器（如原生 AAC 256k，避免依赖缺失的 `libfdk_aac`），出口强制过 `verifyAudioWindow` 校验零溢出采样与零削波。

> **实验样板回收时机**：泳道一（生产 Render 内核与双缓存）和泳道三（`@repurposer/motion-math` 含纯 MIT `subpathMorph`）合入 `feat/next` 并通过生产验收后，直接移除本地保留的 `spike/pk60-codex`、`spike/pk60-neon` 两个 60s 压测 worktree/分支，以及本地忽略的 `docs/experiments/engine-spike-p0/`，释放磁盘不留历史实验包袱。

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

- **泳道一 · Render 内核、双缓存与零 HyperFrames 原生混音**：将 `video-spec` 编译为符合 [HTML 运行时薄契约 v1](../HTML_RUNTIME_CONTRACT.md) 的受控包（资产走包内相对路径，禁 base64 内联）；导出走隔离 Chromium + 完整标准 FFmpeg；按 **`scene_digest` + `audio_digest` 双缓存**实现幕级分片并行重渲与 `-c:v copy -c:a copy` 瞬时组装（60s 单幕热改目标 **5–8 秒**）；离线混音走自研标准 FFmpeg 四总线滤镜图（`< 1.5s`、`adelay=<samples>S`、零 `@hyperframes/*` 依赖），实时预览走同声明自研极薄 Web Audio Graph。历史 Remotion 版本继续按固定引擎回放。
- **泳道二 · Web Live `iframe` 与对象反查**：以 `<iframe sandbox="allow-scripts">`、严格 CSP 与带版本身份的 `postMessage` 挂载同一运行时包；实现 0 秒实时预览与归一化框选/点选反查（返回 `scene_id / clip_id / object_id` 注入 Chat），零传统多轨时间轴 UI。
- **泳道三 · Style v2、可组合底层原语与 `@repurposer/motion-math`（严禁堆砌死板黑盒预设）**：
  - **Style v2 美术指导包**：只定义视觉世界观（字体族、生图媒介、调色、光影与运动手感，`Auto` / `Add style`），不锁死构图、转场或节奏；
  - **可自由组合的底层排印与转场原语**（不封装成死板的 `preset_id`，由导演按剧情参数自由组合）：
    - **排印原语**：可变字体连续参数轴（`wght` / `tracking` / `line-height`）、整数像素布局与 `clip-path` 遮罩揭露、SVG 路径描边/擦除、以及绑定 Word Ruler 的逐词时间锚定（全部保持可编辑与点击反查）；
    - **转场与蒙版原语**：通用几何/SVG 动态蒙版（圆形虹膜、对角斜切、阶梯百叶、SVG 路径裁剪，可挂任意图层）、方向性动态模糊（支撑甩镜与速度感）、同一坐标原点接力（支撑 Match-Cut）与 3D 相机轴向穿越；
    - **数学与卡点底座（`@repurposer/motion-math`）**：AE 确定性纯函数（`wiggle`/`overshoot`/`followDelay`/`speedGraph`）、曲线升级版 `subpathMorph`（支持多孔与曲线）、D1 级 5 原语蒙版卡点与确定性 Bento 布局插值。具体艺术用法沉淀为 Skills 中的导演心法与精简示例，而非黑盒预设清单。AI 抠像 `extract_subject` 暂缓。

## 7. Phase 4 · 一键编号色块脱敏模板工具与标杆发布

- **前置工具（`templatize_composition`）**：输入任意已授权固定 `CompositionVersion`，按作品时间、轨道层序与槽位路径确定性编号 `1..N`，生成纵横比匹配的编号莫兰迪色块底图替换可换视觉媒体，**100% 保留时间线、蒙版、裁剪、变速、关键帧、转场与音轨编排**；一次产出脱敏演示片与可公开 `slot_blueprint_v1`，同步校核保留音文/内嵌图的公开授权资格，缺权则阻断公开并指出具体槽位。
- **标杆成片与公开卡**：5 个首页 Tab 样片统一过导出、自检与脱敏门禁。优先落地 `motion-design` 动态设计师 Showreel、`split-match` 圆形蒙版快剪、9:16 探店双屏 Vlog（`kodak_warm` + 画中画 + 胶囊字幕）、9:16 视觉化口播（ASR 去停顿 + B-Roll 切出 + `karaoke_focus`），再刷新 `product-promo`、`vlog` 与 `swiss-grid`，彻底替换官网旧 Demo。
