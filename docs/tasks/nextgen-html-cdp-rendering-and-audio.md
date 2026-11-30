# Stage 4 · 下一代核心渲染（HTML + CDP + Live Iframe）与音频混音升级规划

> 制定日期：2026-12-01 · 适用分支：`feat/next`（接续 Stage 3A 实拍剪辑原语 & Stage 3B-3 前台 C）
> 前置实测证据：[原生 CSS / Route C 隔离实验报告](../experiments/mg-render/native-css/REPORT.md) · [Stage 1–3 主合同](advanced-editing-vlog-and-midrun-ask.md)

---

## 0. 核心决策与产品哲学（不丢上下文的顶层锚点）

1. **2027 产品交互范式（不变的北极星）**
   - **前端绝不退回传统多轨时间线编辑器**：创作者通过 **导演对话 + 画面直接框选指哪打哪 + 中途关键决策卡片（Mid-Run `ask_user`）+ 版本一键对照** 完成创作与精修，而非手动拖拽轨道和关键帧。
   - **后端绝不丢弃结构化 NLE 真源**：正因为前端不暴露轨道 UI，后端反而必须守住 `CompositionContent` / `video-spec`（90kHz 有理数时间基、多轨层序、不可变 `CompositionVersion`、按幕 2–8s 模块化、ASR 词轨、资产快照），确保“改第 3 幕绝不破坏第 1/2/4 幕和音画同步”。
2. **战略取舍记录**
   - **Stage 3B-1 / 3B-2（静图/视频抠像 `extract_subject`）已明确暂缓**：逐帧核对 5 支北极星参考成片（Motion Designer Showreel、Experience Gemini、Sojourn in Nagoya、HORIZON/GULL/QUIET、CrazyUI），0/5 需要 AI 抠像；当前核心瓶颈是 **视觉动效表现力上限、修改轮渲染速度与后期混音质感**。
   - **HTML 是编译目标（Build Artifact），不是手改真源**：上层永远由用户/Agent 修改我们的结构化 NLE 与模块化幕；底层从“翻译成 Remotion”演进为 **“编译成整份受控 HTML/DOM 运行时”**——预览走 **Live `iframe`**，正式导出走 **服务端 FFmpeg 拆帧注入 + Chromium CDP 确定性抓帧**。

---

## 1. 核心架构：Live `iframe` 预览 + 服务端 FFmpeg 拆帧 / CDP 确定性导出

```text
[用户对话 / 画面框选 / Mid-Run 拍板]
                │
                ▼
┌───────────────────────────────────────────────────────────┐
│   Rookie 结构化 NLE 真源 (Postgres CompositionVersion)     │
│   · video-spec (90kHz · 实拍/调色/蒙版/变速/活字/词轨)       │
│   · 模块化代码画笔幕 (2–8s · params + props_patch)          │
│   · 音轨图 (TTS / ASR / Sound Engine v3 / Foley / BGM)     │
└──────────────────────────┬────────────────────────────────┘
                           │  compile_html_runtime()
             ┌─────────────┴─────────────┐
             ▼                           ▼
┌─────────────────────────┐  ┌──────────────────────────────────────┐
│  前端交互预览 (0 秒等待)  │  │  服务端正式导出 (100% 像素确定性)      │
│  · 隔离 live iframe     │  │  · 断网沙箱 (Seatbelt / Sidecar / bwrap)│
│  · 严格零网络 CSP       │  │  · FFmpeg/PyAV 滑窗源视频帧提取与注入  │
│  · postMessage 播放桥   │  │  · Chromium CDP beginFrame 原子抓帧    │
│  · 叠加屏幕框选坐标反查 │  │  · 按幕 scene_digest 增量缓存复用      │
│  · 音频走 Web Audio 图  │  │  · 服务端 FFmpeg DSP 混音 + loudnorm   │
└─────────────────────────┘  └──────────────────────────────────────┘
```

### 1.1 自研 Route C vs 直接嵌入 HyperFrames 引擎：决策矩阵与 1 天 Spike 门禁

两种路线底层物理原理 90% 相同（均为 `Chromium CDP + 源视频帧注入 + FFmpeg 编码`）。**不靠嘴拍板，在 Stage 4A 用 1 天 Spike 用同一支 15–20s 北极星样片同台实测后再定：**

| 评估维度 | 方案 A：完善自研 Route C（延续 [REPORT.md](../experiments/mg-render/native-css/REPORT.md)） | 方案 B：只嵌入 `@heygen/hyperframes` 画面渲染内核（Apache 2.0） |
| :--- | :--- | :--- |
| **工程维护成本** | 需自研并维护：滑窗视频拆帧缓存淘汰、字体/图片就绪屏障、Web Animations / GSAP / Three.js 时钟接管、非 Linux CDP 回退处理 | 现成开源封装（`videoFrameExtractor` / `videoFrameInjector` / `frameCapture` / Docker 镜像），省去数千行底层脏活 |
| **安全与多租户边界** | 原生贴合我们 Stage 2 断网沙箱（Seatbelt / Linux Sidecar / `bwrap`）与资源白名单 | HyperFrames 面向本地开发者，**必须**外包我们的断网沙箱与 `stageVideoSpecSources` 资产白名单，绝不直接暴露宿主机路径/网络 |
| **音频与 NLE 契约** | 100% 原生对齐 90kHz 时间基、Sound Engine v3 与 0 漂移混音 | **严禁引入其 Studio/项目管理与默认音频封装**，仅消费其“纯无声视频帧流/MP4 渲染器”，音频统一由我方精准管线混音 mux |
| **稳定性风险** | 需自行验证长片内存/磁盘峰值（8s 两路原 PNG 曾占 68MB，必须滑窗释放） | 开源早期版本存在复杂多场景 seek 空白帧、macOS/Windows 下 `beginFrame` 回退慢速截图等已知边界，需锁死 commit + 跑我方像素回归 |

**Spike 裁决标准（满足哪条走哪条）**：
- 若 **方案 B（仅嵌 HyperFrames 画面内核 + 我方沙箱）** 在 15–20s 含实拍+GSAP/D3/Three.js 混合片上：① 乱序 9 帧定位与顺序导出像素完全一致、② 内存/磁盘有界且耗时优于现行 Remotion、③ 断网沙箱隔离无逃逸风险 → **直接采用方案 B 替换底层 Remotion 壳，省下数周底层研发**；
- 若方案 B 在多幕 seek 稳定性、沙箱改造侵入性或实拍帧精度上暴露硬伤 → **走方案 A（自研 Route C）**，把 `REPORT.md` 的 92 行原型补齐“滑窗帧池 + WAAPI/GSAP/Motion 时钟合同”。

---

## 2. 动效表现力升级：打破“PPT 动效”天花板

当前成片表现力不足的根因不是模型不够强，而是沙箱武库过窄（只有 `@repurposer/motion-kit` + `d3-*` + `@remotion/paths/shapes/noise`，禁用 CSS 动画、无编排时间轴、无 3D/粒子）。

### 2.1 确定性动效四件套武库（全部强制受 `seek(t)` 时钟合同约束）

| 层次 | 推荐库 | 许可与确定性合同 | 解锁的北极星画面能力 |
| :--- | :--- | :--- | :--- |
| **1. 数据与几何数学（核心保留）** | **`D3`**（`d3-scale` / `d3-shape` / `d3-interpolate` / `d3-geo`） | **ISC** · 100% 纯数学确定性函数 | 平滑样条图表、地图、点阵波纹、多边形拓扑、Oklch 感知均匀色彩插值 |
| **2. 时间轴编排与文字揭示** | **首选 MIT：`Motion`（`motion.dev`，`controls.pause()` + `controls.time = t`）或 `Anime.js v4`（自带 Text Splitter + SVG/Three.js + `tl.seek(ms)`）**<br>**备选王牌：`GSAP`（2025.4 起含 `SplitText`/`MorphSVG`/`DrawSVG` 全部免费）** | Motion / Anime.js v4 为 **MIT 无商用 SaaS 争议**；若引入 GSAP 需先法务确认 Webflow 免费许可中对商用 SaaS 构建器的边界条款 | 0.1s 级 stagger 错峰编排、弹性过冲 UI 微交互（CrazyUI / Gemini 质感）、逐字/逐行遮罩揭示、SVG 形状无缝变形（Showreel 质感） |
| **3. 原生 CSS 动效解放** | **Web Animations API（WAAPI）接管** | 渲染壳每帧强制 `document.getAnimations()` 全部 `.pause()` 并设 `.currentTime = t * 1000` | 解放模型最擅长的原生 CSS `@keyframes` 写法，彻底消灭“手算 `useCurrentFrame`”心智负担，同时保持 0 帧漂移 |
| **4. 3D 与空间景深** | **`Three.js` / Canvas 2D + CSS 3D `perspective`** | 强制注入确定性时钟 `t` 与固定随机种子（禁用 `rAF` / `Date.now()` / `Math.random()`）；服务端启用 GPU/ANGLE 加速或分片并发 | 3D 卡片空间景深（Experience Gemini）、3D 发光丝带曲线（Showreel）、粒子光效 |

### 2.2 成片下限与修改速度双保障

1. **交付前极轻量视觉自检（Contact Sheet VLM Review）**
   - 导出前用 PyAV 在 0.2s 内抽每幕中点帧拼成 **1 张 3×3 拼图**，让导演 Agent 扫一眼（仅耗 1 次识图 token），在交付给用户前自动拦住文字重叠、对比度不足、意外黑屏、画中画遮挡主体等穿帮问题。
2. **按幕增量缓存（Scene-Level Incremental Render）**
   - 为每个 2–8s 模块化幕计算确定性 `scene_digest`（输入素材 + 参数 + 代码源码哈希）。
   - 修改第 3 幕时，第 1/2/4/5 幕直接命中缓存，只重渲变动的 1 幕再 FFmpeg 无损拼接 + 重混音，把修改轮导出等待从 **60s 压至 5–8s**。

---

## 3. 音频架构决策：要不要用 HyperFrames 的 `hyperframes-audio`？

### 3.1 诚实差距评估

| 维度 | Rookie 现状（`@repurposer/sound-engine` + `audio.ts`） | HyperFrames（`hyperframes-audio`） |
| :--- | :--- | :--- |
| **声音生产与词轨时钟** | **明显更强**：纯数学程序化 SFX 合成引擎（0 版权、按切点参数化微调）+ 36 条 CC0 Foley + TTS + ASR 词轨精准对齐 | **无**：明确不负责声音生成或素材检索，只混已有音轨 |
| **后期混音台与 DSP 效果链** | **明显偏弱**：仅做基础音量/淡变/平铺闪避 + 导出后两遍 FFmpeg `loudnorm`（-16 LUFS） | **明显更强**：基于 Web Audio Graph 提供 Submix 总线（`<hf-audio-group>`）、轨道级 `data-fx-chain`（EQ/高通、压缩器 Compressor、限幅器、混响、频段避让 Carving） |
| **离线导出时序稳定性** | **极稳**：已有 0 样本漂移互相关实测校验与精确窗口校验 | 依赖浏览器 Web Audio 离线渲染，与我方 48kHz PCM 严格窗口合同存在两套体系割裂 |

### 3.2 最终决策：**保留我方声音生产与 FFmpeg 精准主链，吸收 `hyperframes-audio` 的混音台 DSP 设计（不整套替换为它）**

1. **为什么不直接替换成 `hyperframes-audio`？**
   - 我们的 `@repurposer/sound-engine`、CC0 Foley、ASR 词轨、两遍 `-16 LUFS` `loudnorm` 和 0 漂移采样窗口校验是已经跑稳的核心资产；整套换去 Web Audio 离线导出反而引入浏览器音频时序偏差，且仍然缺声音生成。
2. **我们要吸收它的哪一半（Stage 4C 升级内容）？**
   - 在 `video-spec` 音轨模型中引入 **4 条语义 Submix 总线**：`voice`（旁白/人声）、`music`（配乐）、`sfx`（程序化动效音效）、`foley`（环境与实录细节）；
   - 在服务端 FFmpeg 混音滤镜图里为总线加入确定性、零漂移的专业级 DSP 默认预设（可按风格微调）：
     - **`voice` 总线**：80Hz 高通滤除低频嗡声 + 轻度人声压缩（`acompressor`，稳住句尾音量）+ 3kHz 轻提清晰度；
     - **`music` 总线（频段避让 Carving + Ducking）**：人声出现时不仅整体平滑衰减（-10 ~ -14 dB，带 150ms attack / 400ms release 避免生硬抽吸），同时在 **1kHz–4kHz 人声核心频段**额外轻挖 3–4 dB，让配乐“听起来还在但绝不抢人声”；
     - **Master 总线**：柔和限幅防削波 + 既有两遍 `loudnorm` 锁定 `-16 LUFS` / `-1.5 dBTP` + 精确采样窗口校验；
   - **Live `iframe` 预览同步**：预览端可用轻量 Web Audio Graph 近似播放同一套增益/闪避/高通参数，确保“预览听感 ≈ 导出听感”，正式导出永远以服务端 FFmpeg 48kHz 确定性混音为准。

---

## 4. Stage 4 分阶段施工顺序与验收门禁

| 阶段 | 核心目标 | 验收门禁（眼见为实） |
| :--- | :--- | :--- |
| **Stage 4A · 1 天表现力 & 引擎 Spike** | 用现役 Provider 跑通 1 支 15–20s 北极星标杆片（Showreel 或 CrazyUI 级）：对比 **方案 A（Route C）** vs **方案 B（仅嵌 HyperFrames 画面内核 + 我方沙箱）**，测试 HTML + Motion/Anime.js v4/GSAP + D3 + Three.js + WAAPI 时钟接管 | ① 同题成片视觉表现力显著跃升；② 乱序 9 帧定位与顺序导出 PNG SHA-256 一致；③ 耗时、内存、磁盘滑窗峰值与断网沙箱隔离实测通过 → 正式拍板底层引擎方案 |
| **Stage 4B · 双引擎接入 + 视觉自检 + 按幕缓存** | 在 `GeneratorObject` 落地 `producer="html-scene"`（或统一 HTML 渲染后端）、接入 0.2s PyAV Contact Sheet 交付前视觉自检、落盘按幕 `scene_digest` 增量渲染缓存 | 修改单幕耗时从 ~60s 压至 5–8s；视觉自检实测拦住文字溢出/对比度不足/空白帧案例；既有 Remotion 历史版本零破坏回归 |
| **Stage 4C · 混音台 DSP 升级（对齐 `hyperframes-audio` 长板）** | 升级 4 语义总线（`voice`/`music`/`sfx`/`foley`）+ FFmpeg 确定性人声 EQ/压缩 + 频段避让 Ducking + `-16 LUFS` 校验 | 0 样本漂移互相关校验全绿；AB 盲听对比人声清晰度与配乐融合度明显优于旧平铺闪避 |
| **Stage 4D · Live `iframe` 实时预览 + 画面框选闭环** | Workbench 右侧支持受控隔离 `iframe` 实时 seek 预览（零网络 CSP + `postMessage` 播放桥）与现有屏幕框选坐标/对象 ID 反查打通，保持“零复杂时间线 UI”的 2027 极简体验 | Chrome 实测修改后秒级预览生效、框选画面精准定位对应幕/对象、正式导出 MP4 与预览逐帧一致 |
