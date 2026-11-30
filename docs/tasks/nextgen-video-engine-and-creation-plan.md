# 下一代视频渲染引擎、风格体系与全品类创作主规划

> 制定日期：2026-12-01 · 适用分支：`feat/next`
> 本文件收编并替代原散落的多份阶段文档（`advanced-editing-vlog-and-midrun-ask.md`、`motion-kit-ecosystem.md`、`word-driven-kinetic-engine.md`、`batch2-multiscene-skill.md`、`nextgen-html-cdp-rendering-and-audio.md` 等），作为当前唯一的视频引擎与创作侧实施主计划。
> 上位产品/数据合同见 [Agent Editor 主合同](new-agent.md)、[作品模型](../VIDEO_PROJECT.md)、[渲染契约](../RENDERING.md)、[Chat 架构](../CHAT_ARCHITECTURE.md) 与 [进度 §0](../PROGRESS.md)。

---

## 0. 2027 产品哲学与架构锚点

1. **前端交互（零传统时间线）**：面向 2027 的创作者产品不应退回传统多轨轨道剪辑器；前端始终围绕 **导演对话 + 画面直接框选指哪打哪 + 中途关键拍板卡片（Mid-Run `ask_user`）+ 版本一键对照** 展开。
2. **后端真源（结构化 NLE 不动摇）**：正因为前端不暴露轨道 UI，后端反而必须守住 **结构化 NLE 数据真源**（`CompositionContent` / `video-spec` / 90kHz 有理数时间基 / 不可变 `CompositionVersion` / 按幕 2–8s 模块化 / ASR 词轨 / 资产快照），确保局部修改绝不破坏周围镜头与音画对齐。
3. **编译目标（HTML 是渲染产物，而非手改真源）**：上层永远由用户与 Agent 修改结构化数据与模块化幕；底层从“翻译到 Remotion”演进为 **“编译成整份受控 HTML/DOM 运行时”**：
   - **交互预览**：前端隔离 **Live `iframe`**（零网络 CSP + `postMessage` 播放桥 + 叠加屏幕框选坐标反查）实现秒级实时预览；
   - **正式导出**：服务端断网沙箱内走 **FFmpeg 滑窗拆帧注入 + Chromium CDP `beginFrame` 确定性抓帧** 导出 1080p MP4。
4. **明确暂缓项**：AI 静图/视频抠像（原 `extract_subject`）经 5 支北极星成片核验（0/5 需要）已暂缓，不占当前主线资源。

---

## 1. Milestone 1 · 渲染与音频底座 1 天 Spike（拍板 HyperFrames 全套 vs 自研 Route C）

### 1.1 两条技术路线与清晰分工（杜绝双套混音割裂）

| 路线 | 画面渲染 | 音频混音与后处理 | Rookie 保留的上游能力 |
| :--- | :--- | :--- | :--- |
| **路线 B（首选验证）：直接采用 `@heygen/hyperframes` 引擎全套（Apache 2.0）** | 使用 HyperFrames 的 `videoFrameExtractor` / `videoFrameInjector` / CDP `beginFrame` 抓帧引擎，**外包我方断网沙箱**（Seatbelt / Linux Sidecar / `bwrap`）与资源白名单 | **直接采用 `hyperframes-audio` 全套**（共享 Web Audio Graph、`<hf-audio-group>` 总线、轨道 `data-fx-chain` EQ/高通/压缩/限幅/混响、人声频段避让 Carving & Ducking 与响度标准化），做到预览与导出听感 100% 同源、零维护两套混音器 | 保留我方全部上游资产生产与时钟真源：**`@repurposer/sound-engine` 程序化 SFX 合成**、36 条 CC0 Foley、TTS 旁白、ASR 词轨时间戳与结构化 `video-spec`（只作为音频素材与轨道配置喂给 HyperFrames，**绝不引入其本地文件型 Studio UI 或项目存储**） |
| **路线 A（兜底备选）：完善自研 Route C**（基于 [REPORT.md](../experiments/mg-render/native-css/REPORT.md)） | 补齐自研 92 行核心的滑窗源视频帧缓存池 + WAAPI/GSAP/Motion 时钟接管 | 在我方服务端 FFmpeg 滤镜图中自建 4 语义总线（`voice`/`music`/`sfx`/`foley`）+ 人声高通/压缩 + 配乐频段避让 + 既有两遍 `-16 LUFS` `loudnorm` | 同上 |

> **核心原则**：一旦 Spike 证明路线 B 可行，**渲染 + 音频混音统一交由 HyperFrames 引擎全套承接**，不搞半套拼接、不留双套混音维护包袱；仅当路线 B 在多幕 seek 稳定性、实拍精度或云端沙箱隔离上暴露硬伤时，才切回路线 A。

### 1.2 动效表现力武库（全量受 `seek(t)` 确定性时钟约束）
- **数据与几何数学（核心保留）**：`D3`（`d3-scale` / `d3-shape` / `d3-interpolate` / `d3-geo` — ISC，纯数学确定性）。
- **时间轴编排与文字揭示**：`Motion`（`motion.dev`，MIT，`controls.pause()` + `controls.time = t`）与/或 `Anime.js v4`（MIT，内置 Text Splitter + SVG/Three.js + `tl.seek(ms)`）；同步评估 `GSAP`（2025.4 起含 `SplitText`/`MorphSVG`/`DrawSVG` 全免费，商用 SaaS 边界需法务确认）。
- **原生 CSS 动效解放**：每帧通过 Web Animations API（`document.getAnimations()` 强制 `pause()` + `currentTime = t * 1000`）接管 CSS `@keyframes`，解放模型原生 HTML/CSS 视觉表现力。
- **3D 与粒子上限**：原生 `Three.js` / Canvas 2D + CSS 3D `perspective`（注入确定性时钟与固定种子，不再受限于 `@remotion/three`）。

### 1.3 Spike 验收门禁（1 天出结论）
- 用现役 Provider 制作 1 支 15–20s 北极星标杆片（**Motion Designer Showreel** 或 **CrazyUI 产品微交互大片**），同题对照现有 `remotion-project`：
  1. 视觉表现力达到明显代差（多边形/路径形变、错峰微交互、3D 景深或点阵波纹）；
  2. 乱序 9 帧定位与顺序导出像素完全一致，音频响度与音画同步无漂移；
  3. 内存/磁盘滑窗峰值有界，断网沙箱隔离无逃逸风险 → 正式拍板走路线 B 还是路线 A。

---

## 2. Milestone 2 · 新一代风格体系、连续旁白主轴与成片自检

> **设计原则**：旧风格预设绑定在 Remotion / 固定 `MotionBlock` 上，不再做临时补丁式“Style DNA 透传”；风格体系随新 HTML 渲染引擎一次性重新设计，自然承接创作、修改与首页样片复现。

1. **新一代风格体系重构（Style System v2）**
   - 统一描述一部片子的完整美学语法：**排版字族与层级、运动物理与缓动语言、色彩/光影与胶片调色、版面构图网格、以及声音氛围与混音性格**；
   - 作为一等公民接入 `video-spec`、内置 Skills 与 `showcase_demos`：首页样片卡的风格参考、用户自然语言换风格、以及 Agent 首作编排共用同一套风格定义（自然实现“点样片卡即带走对应风格起点，且允许用户任意自然语言覆盖”）。
2. **连续旁白主轴（吸收原 Word-Driven Batch 2）**
   - 打破当前“1 幕 = 1 段割裂 TTS + 0.45s 停顿”的枷锁，支持一整段连贯人声驱动多幕按声学词级时间戳无缝切镜，消除商业宣传片的“PPT 翻页停顿感”。
3. **交付前极轻量视觉自检（Contact Sheet VLM Review）**
   - 导出前用 PyAV 在 0.2s 内抽每幕中点帧拼成 1 张 3×3 拼图，让导演 Agent 扫一眼（仅耗 1 次识图 token），提前拦住文字溢出、对比度不足、意外黑屏与画中画遮挡。
4. **按幕增量渲染缓存（Scene-Level Cache）**
   - 按 2–8s 模块化幕计算 `scene_digest`，单幕局部修订直接复用未变动幕的渲染结果，修改轮导出耗时从 ~60s 压至 5–8s。

---

## 3. Milestone 3 · Live `iframe` 实时预览 + 画面框选闭环

- Workbench 右侧升级为受控隔离 **Live `iframe` 预览**（`sandbox="allow-scripts"` + 零网络 CSP + `postMessage` 播放/seek 桥），普通修改轮秒级出预览、不再苦等服务端重渲 MP4；
- 与现有屏幕框选打通：框选坐标直接映射回当前幕/语义对象 ID 注入对话上下文，实现“指着画面说改哪、秒级看效果、满意再一键导出 1080p”，始终保持 **零传统时间线面板** 的极简体验。

---

## 4. Milestone 4 · 首页模板卡（`Use template`）、全品类标杆成片与无摩擦体验

### 4.1 上架首批真正的 `Use template` 模板卡（`slot_blueprint_v1`）
- 底座与前端已完备（Batch 2 蓝图引擎 + Stage 3B-3 跨用户精确版本窄授权 + `TemplateFillDialog` 编号槽位弹窗 + 首条 Chat 槽位校验）；
- 将结构明确的高分商业片（如方版社论官网、品牌发布、动态文字宣言）经 `save_composition_as_skill` 固化为公开蓝图并绑定 `showcase_demos.template_reference`，让用户点 `Use template` 填字+传图/Logo 即可 100% 确定性复刻同款。

### 4.2 7 大内置 Skill 与首页 5-Tab 标杆成片收齐
现有 7 个内置 Skill（`brand-promo`、`kinetic-launch`、`text-animation`、`knowledge-explainer`、`talking-head-video`、`vlog-editing`、`generative-motion`）按新引擎与新风格体系收齐标杆样片矩阵：

| 品类 Tab | 标杆成片 | 对应 Skill | 当前状态与动作 |
| :--- | :--- | :--- | :--- |
| `product-promo` | 方版社论官网 / LegitEvi / OxValue 瑞士风 | `brand-promo` / `kinetic-launch` | ✅ 已上架；在 Milestone 4 挑 2–3 支转为真正的 `Use template` 模板卡 |
| `vlog` | **《Sojourn in Japan》胶片旅拍** | `vlog-editing` | ✅ 已上架（`vlog / travel`） |
| `vlog` | **探店 / 日常双屏 Vlog（9:16）** | `vlog-editing` | 📋 待补齐（A-Roll 原声 + 圆角画中画/双屏 + `kodak_warm` + 胶囊字幕 → `vlog / places`） |
| `visual-craft` | **《HORIZON / TIDE / QUIET》瑞士动态网格** | `vlog-editing` + `editorial_grid_frame` | ✅ 已上架（`visual-craft / layered-masks`） |
| `visual-craft` | **动态设计师 Showreel / 产品微交互大片** | `generative-motion` | 📋 **Milestone 1 首要验证样片**（新引擎落地即上架 `visual-craft / motion-design`） |
| `visual-craft` | **圆形蒙版匹配快剪（9:16）** | `vlog-editing` | 📋 补完终稿交付并上架（`visual-craft / split-match`） |
| `explainers` | **新版视觉化口播精剪（9:16）** | 升级版 `talking-head-video` | 📋 用新版能力重出标杆片替换旧版（ASR 去停顿 + `karaoke_focus` + 圆角画中画参考图 + 轻推镜） |

### 4.3 实拍类样片无摩擦试玩体验
- 结合 Milestone 2 的新风格体系，点击 `Use prompt` 时自动携带风格起点；对强依赖多段实拍的 `Vlog` / `创意合成` 卡片，提供明确的素材数量提示与“一键附带免版权体验素材试跑”入口，消除新用户手头无素材时的转化断层。
