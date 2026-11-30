# 下一代视频渲染引擎、风格体系与全品类创作主规划（严格依赖序 · 零返工版）

> 制定日期：2026-12-01 · 适用分支：`feat/next`
> 本文件是当前唯一的视频引擎、风格体系与创作侧主规划。所有排期**严格按底层能力→上层消费的依赖拓扑排列**，明确列出“现阶段冻结/不做”的防返工红线，拒绝一切临时占位方案。
> 上位产品/数据合同见 [Agent Editor 主合同](new-agent.md)、[作品模型](../VIDEO_PROJECT.md)、[渲染契约](../RENDERING.md)、[Chat 架构](../CHAT_ARCHITECTURE.md) 与 [进度 §0](../PROGRESS.md)。

---

## 0. 顶层原则与防返工红线

### 0.1 产品与架构锚点（2027 终局）
1. **前端零传统时间线**：创作者通过 **导演对话 + 画面直接框选指哪打哪 + 中途关键拍板卡片（Mid-Run `ask_user`）+ 版本一键对照** 完成创作与精修，不把多轨轨道面板塞给用户。
2. **后端坚守结构化 NLE 真源**：`CompositionContent` / `video-spec`（90kHz 时间基、多轨层序、不可变 `CompositionVersion`、按幕 2–8s 模块化、ASR 词轨、资产快照）仍是唯一可编辑真源，确保局部修改绝不破坏周围镜头与音画同步。
3. **HTML 是编译目标（Build Artifact），不是手改真源**：上层只改结构化数据与模块化幕；底层编译为受控 HTML/DOM 运行时——**交互预览走隔离 Live `iframe`，正式导出走服务端 FFmpeg 滑窗拆帧注入 + Chromium CDP `beginFrame` 确定性抓帧**。

### 0.2 防返工冻结清单（在对应上游能力落地前，严禁提前施工）
- **冻结旧 Remotion 视觉积木扩张**：不再扩建旧 `@repurposer/motion-kit`、不再新增旧 Remotion `MotionBlock`、不再接 `@remotion/three`——开放新 HTML 运行时后，动效、3D 与预设直接建在新能力之上，避免写两遍。
- **不做旧体系上的临时 `style_dna` 补丁**：风格体系将在 Phase 2 随新运行时一次性重构，不给即将退役的旧预设打补丁。
- **不提前量产标杆成片与公开 `Use template` 模板卡**：在 Phase 1–2 的高表现力渲染、连续旁白、新风格体系与新混音落地之前，不批量制作首页新样片、不把旧上限作品固化成公开模板卡（避免新引擎一通全部推倒重拍）；Phase 0 仅做 **1 支验证片** 用于技术拍板。
- **继续暂缓 AI 抠像（`extract_subject`）**：5 支北极星参考片 0/5 需要，不占当前主线资源。

---

## 1. 严格依赖拓扑图（为什么必须按这个顺序做）

```mermaid
flowchart TD
    P0["Phase 0 · 1天引擎 Spike 拍板<br/>HyperFrames全套(画面+audio) vs 自研Route C<br/>仅产1支验证片验上限 · 冻结旧MotionKit"]
    P1["Phase 1 · 底层新编译与运行内核<br/>video-spec → HTML运行时 + 断网沙箱<br/>+ 音频全套接入 + 连续旁白主轴 + 按幕缓存"]
    P2["Phase 2 · 新一代风格体系 & 导演闭环<br/>Style System v2 (排版/运动/光影/声场统一)<br/>+ 0.2s Contact Sheet视觉自检 + 7大Skills升级"]
    P3["Phase 3 · 2027 实时交互面闭环<br/>Live iframe 0秒预览 + 画面框选精准反查<br/>(直接长在新HTML运行时之上 · 零传统时间线)"]
    P4["Phase 4 · 终极成片、公开模板卡与无摩擦转化<br/>用最强引擎一次性产出全品类标杆片<br/>+ 固化公开 Use template 蓝图 + 首页风格自然继承"]

    P0 -->|"锁定渲染+音频底座"| P1
    P1 -->|"开放完整Web/3D/音频表达力"| P2
    P1 -->|"统一HTML运行时协议"| P3
    P2 -->|"高审美风格+稳定出片自检"| P4
    P3 -->|"秒级精修体验闭环"| P4
```

**依赖逻辑核对**：
- `P0 → P1`：不先实测拍板底层引擎（HyperFrames 全套还是自研 Route C），编译器不知道目标产物格式与音频接法；
- `P1 → P2`：不先开放原生 HTML/CSS WAAPI/Motion/Anime.js v4/GSAP/D3/Three.js 与连续旁白/新混音能力，设计出来的风格体系仍会被旧能力绑手绑脚；
- `P1 → P3`：Live `iframe` 实时预览必须直接消费 Phase 1 的标准 HTML 运行时协议，绝不给旧 Remotion 写临时预览桥；
- `P2 + P3 → P4`：只有底层引擎、风格体系、连续旁白、视觉自检与实时预览全就位后，Phase 4 一次性产出的标杆成片和公开 `Use template` 模板卡才是“终极质感、无需重拍”的资产。

---

## 2. 分阶段实施详单与硬门禁

### Phase 0 · 1 天引擎 & 表现力 Spike（拍板底座，拒绝盲猜）

**唯一目标**：用同一支 15–20s 北极星验证片（**Motion Designer Showreel** 或 **CrazyUI 产品微交互大片**），在隔离实验目录实测并二选一拍板底层运行时：

| 候选路线 | 画面渲染 | 音频混音 | Rookie 上游保留边界 |
| :--- | :--- | :--- | :--- |
| **路线 B（优先验证）：`@heygen/hyperframes` 引擎全套（Apache 2.0）** | 复用 HyperFrames 的滑窗源视频拆帧/注入 + CDP `beginFrame` 抓帧，**外包我方断网沙箱**（Seatbelt / Linux Sidecar / `bwrap`）与资源白名单 | **直接全套使用 `hyperframes-audio`**（共享 Web Audio Graph、`<hf-audio-group>` 总线、轨道 `data-fx-chain` EQ/高通/压缩/混响、人声频段避让 Carving & Ducking 与响度控制），预览与导出听感 100% 同源、零维护双混音器 | 只做上游资产生产与时间真源：`video-spec`、`@repurposer/sound-engine` 程序化 SFX 合成、36 条 CC0 Foley、TTS 与 ASR 词轨时间戳（**绝不引入其本地文件型 Studio UI 或项目存储**） |
| **路线 A（兜底备选）：自研 Route C**（基于 [REPORT.md](../experiments/mg-render/native-css/REPORT.md)） | 自研 92 行核心补齐滑窗源视频帧缓存池 + WAAPI/GSAP/Motion 时钟接管 | 服务端 FFmpeg 滤镜图自建 4 总线（`voice`/`music`/`sfx`/`foley`）+ 人声高通/压缩 + 配乐频段避让 + 两遍 `-16 LUFS` `loudnorm` | 同上 |

**Spike 开放的动效武库**（全量遵守 `seek(t)` 确定性合同）：
- **`D3`**（`d3-scale` / `d3-shape` / `d3-interpolate` / `d3-geo` — ISC，纯数学几何与数据映射）；
- **`Motion`（`motion.dev`，MIT，`controls.pause()` + `controls.time = t`）** 与/或 **`Anime.js v4`（MIT，内置 Text Splitter + SVG/Three.js + `tl.seek(ms)`）**；同步法务核查 **免费全套 `GSAP`**（含 `SplitText`/`MorphSVG`/`DrawSVG`）的商用 SaaS 边界条款；
- **确定性 CSS WAAPI 接管**（每帧 `document.getAnimations()` 强制 `pause()` + `currentTime = t * 1000`）；
- **原生 `Three.js` / Canvas 2D + CSS 3D `perspective`**（固定时钟与固定随机种子）。

**Phase 0 裁决门禁**：① 15–20s 验证片视觉表现力显著跃升；② 乱序 9 帧定位与顺序导出像素完全一致、音频 0 漂移；③ 内存/磁盘滑窗有界、断网沙箱无逃逸风险 → 正式锁死走路线 B 或路线 A。

---

### Phase 1 · 底层新编译与运行内核（替换/并行底层渲染壳）

**依赖**：Phase 0 引擎裁决完成。

1. **统一 HTML 编译链（`compile_html_runtime`）**：将结构化 `video-spec`（实拍轨、调色、蒙版、变速、原生活字、模块化代码幕 2–8s、音轨配置）编译为确定性 HTML 运行时包；历史 Remotion 固定版本保持只读回放兼容，新创作走新内核。
2. **音频全套接入**：按 Phase 0 裁决，整套接入 `hyperframes-audio`（路线 B）或 FFmpeg 四总线 DSP（路线 A），彻底打通预览与导出的影棚级听感。
3. **连续旁白主轴（吸收原 Word-Driven Batch 2）**：解除“1 幕 = 1 段割裂 TTS + 0.45s 留白”的限制，支持一整段连贯人声驱动多幕按声学词级时间戳无缝切镜。
4. **按幕增量渲染缓存（Scene-Level Cache）**：为每个 2–8s 幕计算 `scene_digest`，单幕局部修订直接复用未变动幕的渲染片段，修改轮导出等待从 ~60s 压至 5–8s。

---

### Phase 2 · 新一代风格体系（Style System v2）与导演视觉自检闭环

**依赖**：Phase 1 新渲染与音频能力全量就绪（此时才设计风格与升级 Skills，零返工）。

1. **重新规划新一代风格体系（Style System v2）**
   - 抛弃旧 Remotion 积木的静态主题拼贴，按新 HTML/Web/3D/音频能力重新定义一等公民风格契约：**排版层级、运动物理曲线与错峰节奏、光影/胶片调色、版面构图网格、以及声音/混音氛围**；
   - 风格契约天然打通 `video-spec`、7 大内置 Skills 与 `showcase_demos`：用户自然语言换风格、或从首页样片卡进入创作时，自然继承对应风格起点且支持任意覆盖（不再需要临时 `style_dna` 补丁）。
2. **交付前极轻量视觉自检（Contact Sheet VLM Review）**
   - 导出前用 PyAV 在 0.2s 内抽每幕中点帧拼成 1 张 3×3 拼图，让导演 Agent 自检 1 次，在交付前自动拦截文字溢出、对比度不足、黑屏、画中画遮挡主体等视觉穿帮。
3. **升级 7 大内置 Skills**：基于新能力与新风格体系统一刷新 `generative-motion`、`brand-promo`、`kinetic-launch`、`text-animation`、`knowledge-explainer`、`vlog-editing`、`talking-head-video` 方法论，彻底删除对旧 Remotion 受限写法的迁就。

---

### Phase 3 · 2027 实时交互面闭环（Live `iframe` + 画面框选）

**依赖**：Phase 1 HTML 运行时协议稳定（可与 Phase 2 后半段并行）。

1. **受控 Live `iframe` 实时预览**：Workbench 右侧直接运行 Phase 1 产出的 HTML 运行时（`sandbox="allow-scripts"` + 严格零网络 CSP + `postMessage` 播放/seek 桥），普通修改轮实现 **0 秒等待实时预览**；正式导出仍走服务端断网沙箱确定性渲染。
2. **画面框选与语义对象精准反查**：现有屏幕框选坐标直接反查 `iframe` 内对应幕与语义 `object_id` 注入对话，实现“指着画面说改哪、秒级看预览、满意一键导出 1080p”，坚守 **零传统时间线面板** 的 2027 极简体验。

---

### Phase 4 · 全品类终极标杆片、公开模板卡（`Use template`）与无摩擦转化

**依赖**：Phase 2（最强表现力 + 新风格 + 视觉自检）+ Phase 3（实时精修闭环）全部落稳。**只在这一步集中生产高质量对外资产，一次做到位、零重拍！**

1. **上架首批真正的 `Use template` 公开模板卡（`slot_blueprint_v1`）**
   - 利用已就绪的蓝图引擎、`TemplateFillDialog` 弹窗与跨用户精确版本窄授权，将新引擎跑出的高分商业宣传、社论方版、动态文字宣言经 `save_composition_as_skill` 固化为公开蓝图，绑定 `showcase_demos.template_reference`，让用户填字+传图/Logo 100% 确定性复刻同款。
2. **一次性收齐 5-Tab 全品类高质感标杆成片**
   - `visual-craft / motion-design`：**动态设计师 Showreel / 产品微交互大片**（`generative-motion` 旗舰名片）；
   - `visual-craft / split-match`：**圆形蒙版匹配快剪（9:16）**（终稿交付上架）；
   - `vlog / places`：**探店 / 日常双屏 Vlog（9:16）**（A-Roll 原声 + 圆角画中画/双屏 + `kodak_warm` + 胶囊字幕）；
   - `explainers / visual-talks`：**新版视觉化口播精剪（9:16）**（ASR 去停顿 + `karaoke_focus` + 圆角画中画参考图 + 轻推镜，替换旧版）；
   - 并按需用新引擎刷新现有 `product-promo` / `vlog` / `swiss-grid` 样片，拉齐全站最高视觉水位。
3. **实拍类样片无摩擦试玩**
   - 借助 Phase 2 新风格体系，点击 `Use prompt` 自动带入对应风格起点；对强依赖多段实拍的 `Vlog` / `创意合成` 卡片提供素材数量提示与“一键附带免版权体验素材试跑”，彻底打通首页转化漏斗。
