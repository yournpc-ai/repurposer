# 面向 AI 导演的帧确定性 React 视觉生态、原生块收编与 TextObject 排版预设体系（施工合同）

> **定位**：紧接 `feat/ask`（`fac3946d`，零预烘焙单树隔离渲染封板）之后的基础视觉体系升级，与 [主合同](advanced-editing-vlog-and-midrun-ask.md)（Stage 3A Vlog 原语 / Stage 3B 抠像与首页货架）及 [渲染契约](../RENDERING.md) 正交衔接。
> **铁律**：**大道至简、三层唯一真源、绝不留两套平行视觉体系**。AI 代码画笔（`remotion-project`）、既有原生块（`MotionBlockObject`）、`TextObject` 排版预设与 `/presets` 可视化家底全部收归同一套帧确定性设计系统。

---

## 1. 总体三层唯一真源架构

```mermaid
flowchart TD
    subgraph L1["L1 · 帧确定性标准库 (apps/render + packages/video-remotion 依赖锁)"]
        TW["Tailwind CSS v4 (离线 PostCSS 编译 · --mk-* Tokens)"]
        IC["Hugeicons (@hugeicons/react + core-free-icons)"]
        D3["D3 纯数学层 (d3-scale · d3-shape · d3-interpolate)"]
        RM["@remotion/paths · shapes · noise"]
        TH["[Batch 2] three · @react-three/fiber · @remotion/three"]
    end

    subgraph L2["L2 · 唯一共享视觉部件层 (@repurposer/motion-kit)"]
        KIT["packages/video-remotion/src/kit/<br/>tokens · motion · surfaces · pointer"]
    end

    subgraph L3["L3 · 双写口共享同一视觉基因"]
        BLK["既有 MotionBlockObject (blocks/)<br/>全部迁入 L1+L2 · 拆空 83KB MotionBlocks.tsx"]
        AI["AI 代码画笔 (remotion-project)<br/>沙箱白名单直调 L1+L2 · 2–8s 定制幕/透明叠层"]
    end

    subgraph TYPO["TextObject 排版预设闭集 (13 款 · 0 粗黑边)"]
        TP["text_presets.py ↔ textPresets.ts<br/>用途 (口播/标题/标签) × 画面基底 (浅/深/复杂实拍)"]
    end

    subgraph UI["/presets 统一可视化家底"]
        GAL["Blocks · TextObject 排版 (含浅/深/复杂底图切换)<br/>Motion Kit 部件 · [Stage 3A] Color Grades · Music · Voices · SFX"]
    end

    L1 --> L2
    L2 --> BLK
    L2 --> AI
    L1 --> AI
    BLK --> TREE["Video.tsx 单棵 React 树 (MotionKitThemeContext 注入 --mk-*)"]
    AI --> TREE
    TP --> TREE
    BLK --> GAL
    TP --> GAL
    KIT --> GAL
```

### 仓库目录收编蓝图

```text
packages/video-remotion/
├── package.json                  # 导出 "." 与 "./kit"（沙箱 alias 为 @repurposer/motion-kit）
└── src/
    ├── Video.tsx                 # 挂载 MotionKitThemeContext，下发 --mk-* CSS 变量给全树
    ├── MotionBlocks.tsx          # 瘦身为 <40 行纯注册分发器（彻底消除 83KB 巨石）
    ├── kit/                      # 【L2 唯一部件真源】
    │   ├── index.ts              # 统一出口（100% 帧确定性，零墙钟 API）
    │   ├── tokens.ts             # useThemeTokens() + CSS 变量映射 + 对比度工具
    │   ├── stage.tsx             # 吸收原 blocks/Stage.tsx + StudioBackdrop + <GridBackdrop>
    │   ├── motion.tsx            # <Reveal> <Stagger> <SpringBox> <NumberRoll> <PathDraw> <CameraRig>
    │   ├── surfaces.tsx          # affectUI Clean 壳体：<BrowserFrame> <DeviceFrame> <GlassCard> <Badge> <Terminal>
    │   └── pointer.tsx           # <Cursor> <Spotlight>（纯帧路径插值）
    ├── blocks/                   # 【L3 重构后的全部原生块，按领域拆薄，全量基于 L1 + kit/】
    │   ├── ProductShowcaseBlock.tsx   # 从原 MotionBlocks.tsx 拆出
    │   ├── StatementHookBlock.tsx     # 从原 MotionBlocks.tsx 拆出
    │   ├── MetricGridBlock.tsx        # 从原 MotionBlocks.tsx 拆出
    │   ├── ClosingCtaBlock.tsx        # 从原 MotionBlocks.tsx 拆出
    │   ├── DataChartBlock.tsx         # 迁移至 d3-scale + d3-shape
    │   ├── FlowDiagramBlock.tsx       # 迁移至 @remotion/paths + kit/
    │   └── ...                        # 其余保留块统一基于 Tailwind + Hugeicons + kit/
    └── engine/
        └── textPresets.ts        # 与 Python text_presets.py 1:1 镜像（13 款闭集 + 历史只读别名）
```

---

## 2. L1 标准库、依赖锁与断网沙箱安全契约

### 2.1 分两批依赖清单（与 `apps/web/package.json` 版本严格同源）

| 批次 | 包名 | 版本锚点 | 职责与确定性说明 |
| :--- | :--- | :--- | :--- |
| **Batch 1** | `tailwindcss` + `@tailwindcss/postcss` + `postcss-loader` | `^4.1.18` | `worker.ts` 在断网沙箱内经 `webpackOverride` 离线扫描本次任务 TSX 生成极小 CSS；禁用一切外部 `@import url(...)`；根容器由 `MotionKitThemeContext` 注入 `--mk-bg / --mk-surface / --mk-ink / --mk-ink-muted / --mk-accent / --mk-accent-ink / --mk-line` |
| **Batch 1** | `@hugeicons/react` + `@hugeicons/core-free-icons` | `^1.1.10` / `^4.4.0` | 与 Web 端统一图标语言，彻底替代 AI 手搓畸形 SVG 图标 |
| **Batch 1** | `d3-scale` + `d3-shape` + `d3-interpolate` | `^4` / `^3` / `^3` | 纯数学映射与路径生成器，零 DOM 副作用，配合 React `<svg>` 100% 帧确定 |
| **Batch 1** | `@remotion/paths` + `@remotion/shapes` + `@remotion/noise` | `4.0.484`（锁齐 `remotion`） | 路径描边/采样/插值、矢量几何生成、确定性噪声粒子场 |
| **Batch 2** | `three` + `@react-three/fiber` + `@remotion/three` | `^0.185.1` / `^9.6.1` / `4.0.484` | 3D 镜头与空间舞台；独立验收 macOS ANGLE 与 Linux SwiftShader 逐帧确定性与单幕渲染耗时 |

### 2.2 三端 Tailwind v4 100% 同源与断网沙箱安全契约

`packages/video-remotion/src/kit/` 与重构后的 `blocks/` 必须同时在三处渲染面保持 **100% 同源 Tailwind v4 离线编译与逐帧像素一致**：

| 渲染面 | 入口与配置 | 扫描范围（`@source`） | 确定性保障 |
| :--- | :--- | :--- | :--- |
| **① Web（`/presets` & `@remotion/player`）** | [apps/web/src/styles.css](file:///Users/sylas/repurposer/apps/web/src/styles.css)（已有 `@import "tailwindcss"` + `@tailwindcss/vite`） | 新增 `@source "../../../packages/video-remotion/src";` | 挂载共享 `.mk-deterministic` 禁墙钟动画规则 |
| **② Render 常规视频（`getVideoBundle()`）** | [apps/render/src/video/remotion/entry.tsx](file:///Users/sylas/repurposer/apps/render/src/video/remotion/entry.tsx) + 共享 `withMotionKitWebpack()`（`postcss-loader` + `@tailwindcss/postcss` + `@repurposer/motion-kit` alias） | `@source "../../../../../packages/video-remotion/src";` | 零外网编译；与 Web 共享同一 `Video.tsx` + `--mk-*` CSS 变量 |
| **③ Render 断网沙箱（`worker.ts`）** | [apps/render/src/component-runtime/worker.ts](file:///Users/sylas/repurposer/apps/render/src/component-runtime/worker.ts) 动态写入 `work/tailwind.css` 并复用同一 `withMotionKitWebpack()` | `@source "<repo>/packages/video-remotion/src";` + `@source "./";`（本次任务 TSX） | 在 macOS Seatbelt / Linux 无网 Sidecar 内完全离线运行，零网络请求 |

#### 沙箱安全与帧确定性硬守卫（`apps/render/src/component-runtime/`）
1. **同步依赖锁与镜像轮换**：[schemas.py](file:///Users/sylas/repurposer/apps/api/app/editing/schemas.py#L409) 与 [contract.ts](file:///Users/sylas/repurposer/apps/render/src/component-runtime/contract.ts#L5) 的 `COMPONENT_DEPENDENCIES` 1:1 同步锁定新增 Batch 1 实际安装版本，并旋转 [docker-compose.component-runner.yml](file:///Users/sylas/repurposer/docker-compose.component-runner.yml#L55) 的 `COMPONENT_DEPS_REVISION`；校验层保留对历史已存版本旧锁的只读兼容。
2. **显式导入白名单（[policy.ts](file:///Users/sylas/repurposer/apps/render/src/component-runtime/policy.ts#L60) `assertImports`）**：
   - 允许：`react`、`remotion`（既有 13 个受控 API）、`@repurposer/motion-kit`、`@hugeicons/react`、`@hugeicons/core-free-icons`（**硬禁止 `import *` 命名空间全量导入**，强制按需命名导入以守住 Webpack Tree-Shaking 与 2–3s 打包速度）、`d3-scale`、`d3-shape`、`d3-interpolate`、`@remotion/paths`、`@remotion/shapes`、`@remotion/noise`（Batch 2 追加 `three`、`@react-three/fiber`、`@remotion/three`）。
   - **硬禁止**：`framer-motion` / `motion` / `gsap` / `animejs`（墙钟 `rAF` 导致逐帧漂移）、`d3-selection` / `d3-transition`（真实 DOM 突变）；Batch 2 禁止 `useFrame` 读写真实时钟 `delta`。
3. **禁止 CSS 墙钟动效漂移**：`Video.tsx` 为自定义组件容器挂 `.mk-deterministic` 强制禁用 `animation`/`transition`，并在 `policy.ts` 拒绝 Tailwind 墙钟动画类（`animate-spin` / `animate-pulse` / `animate-bounce` / `animate-ping`）。

---

## 3. L2 `kit/` 核心原语与 L3 既有 20 个原生块收编计划

### 3.1 L2 `@repurposer/motion-kit` 首批 12 个核心原语（克制、高复用）
- **主题与舞台**：`useThemeTokens()`、`<Stage>`（统一 1920×1080 缩放与呼吸运镜）、`<GridBackdrop>`（瑞士网格 / 纸感 / 柔光暗底统一渲染）
- **纯帧动效原语（Motion-like API，底层 100% `useCurrentFrame()` + `spring()`）**：
  - `<Reveal from="bottom|top|left|right|mask" delayFrames durationFrames>`
  - `<Stagger stepFrames startFrame>`
  - `<SpringBox damping stiffness mass delayFrames>`
  - `<NumberRoll from to decimals prefix suffix startFrame durationFrames>`
  - `<PathDraw d stroke strokeWidth startFrame durationFrames>`（底层 `@remotion/paths` `evolvePath`）
  - `<CameraRig keyframes>`（2D 焦距推拉与平移动画）
- **affectUI Clean 视觉壳体与交互**：
  - `<BrowserFrame url loadingProgress>`、`<DeviceFrame variant="laptop|phone">`、`<GlassCard variant="glass|hairline|editorial|brutal">`、`<Badge>`、`<Terminal lines>`、`<Cursor path clickFrames>`、`<Spotlight target radius>`

### 3.2 既有 20 个 `MotionBlockObject` 全量盘点与分批收编路线

彻底消灭 83KB `MotionBlocks.tsx` 与新 `kit/` 两套并行：保留 **17 个高价值正交块** 全部迁入 L1+L2，**合并/淘汰 3 个冗余或低质块**（旧 `block_id` 保留只读渲染兼容映射确保历史作品可播，但从目录 `catalog/builtin.py` 与 Agent 检索结果中下架）：

| 处置 | 涉及块（共 20 个） | 收编与重构方案 |
| :--- | :--- | :--- |
| **淘汰/合并（2 个下架目录 + 1 个轻量重构）** | `kinetic_title`（下架）、`cursor_magnetic_click`（下架）；`logo_wall`（保留但极简重写 <70 行） | ① `kinetic_title`（原 386 行早期巨石）功能被 `kinetic_beat`（5 种模式）与 `statement_hook` 完全覆盖，下架目录并在渲染层映射到新实现；② `cursor_magnetic_click`（假按钮点击）过于死板，真产品交互归 `zoom_follows_click`，创意点击交给代码画笔 + `kit/<Cursor>`；③ `logo_wall` 用 `kit/<Stagger>` 重写瘦身 |
| **Wave 1 · 拆空 83KB 巨石 `MotionBlocks.tsx`（4 块）** | `product_showcase`、`statement_hook`、`metric_grid`、`closing_cta` | 全部迁入 `packages/video-remotion/src/blocks/`，基于 `kit/<Stage>`、`<BrowserFrame>`、`<GlassCard>`、`<NumberRoll>`、`<Reveal>`、`<Cursor>` 与 `--mk-*` 语义色重写，彻底根治各块手写配色导致的对比度 Bug（如深色反转白底白字）；`MotionBlocks.tsx` 降为 <40 行分发器 |
| **Wave 2 · 数据与逻辑块升级 D3 / `@remotion/paths` / Hugeicons（5 块）** | `data_chart`、`flow_diagram`、`step_timeline`、`bento_features`、`split_compare` | `data_chart` 改用 `d3-scale` + `d3-shape` 渲染专业柱状/折线/面积图；`flow_diagram` 改用 `@remotion/paths` 连线演化 + `<GlassCard>` + Hugeicons；`step_timeline` / `bento_features` / `split_compare` 统一改用 Tailwind + `kit/<Stagger>` |
| **Wave 3 · 界面与叙事块收口（8 块）+ 删除旧 `Stage.tsx`** | `browser_url_load`、`zoom_follows_click`、`device_mockup`、`ui_montage`、`code_terminal`、`chat_demo`、`quote_proof`、`kinetic_beat` | 全部复用 `kit/<BrowserFrame>`、`<DeviceFrame>`、`<Terminal>`、`<Cursor>`、`<CameraRig>`、`<Reveal>`；合并删除旧 `blocks/Stage.tsx`（由 `kit/stage.tsx` 唯一承接）。后续 Stage 3A 新增的 `editorial_grid_frame` 直接在 L1+L2 上构建 |

---

## 4. `TextObject` 排版预设体系重构（24 → 13 款高审美闭集）

### 4.1 心智统一与现有 24 预设淘汰/合并清单
产品、目录、Prompt 与前端统一升级为 **`TextObject` 排版预设（文字排版 / Typography Presets）**，不再狭隘称作“字幕样式”。

**从目录淘汰 / 合并的 11 个旧预设**（在 `text_presets.py` / `textPresets.ts` 中保留 `LEGACY_TEXT_PRESET_ALIASES` 只读别名保障历史作品不崩，但彻底移出目录与 Agent 工具检索）：
- **淘汰廉价粗描边/过时特效（7 个）**：`clean_broadcast`（3px 粗黑边）、`creator_pop`（6px 粗黑边且与 `karaoke_focus` 重复）、`kinetic_impact`（5px 黑边+品红硬阴影）、`chrome_cinema`（廉价金属斜角）、`neon_pulse`（荧光霓虹）、`outline_ghost`（空心难读）、`soft_gradient_pill`（粉紫渐变与多数品牌冲突）、`news_ticker_bar`（写死深红新闻条）。
- **合并高度雷同胶囊（3 个并入 2 个）**：`minimal_light` + `frosted_badge` 并入统一通透浅底胶囊 **`editorial_callout`**；`bilingual_cinema` 并入统一深色磨砂胶囊 **`cinema_glass`**（所有口播预设统一自带双语次行层级 `secondary_line_scale: 0.76, secondary_line_opacity: 0.86`）。

### 4.2 精炼后的高审美闭集（文字排版完全独立，全凭观感选用）

文字排版是完全独立的视觉维度：**不引入 `backdrop_fit` 规则字段，不写“某类画面必须配某款字”的机械代码/Prompt 规则**。每款预设只负责自身的字形、字重、底衬与排版气质；实际成片选哪一款、颜色与字号是否协调，全部交给导演 Agent 结合 `search_text_presets` 与 `preview_range` 实看画面观感自主判断与微调。

| 分类 (`category`) | 预设 ID | 中文名 | 视觉气质要点（零廉价粗黑边） |
| :--- | :--- | :--- | :--- |
| **口播文字 (`spoken`)** | `minimal_ink` *(原 `apple_minimal_light`)* | 极简深墨净字 | 600 深墨 `#161B22`、无底框无描边、双语自动次行 |
| **口播文字 (`spoken`)** | `minimal_ivory` *(原 `apple_minimal_dark`)* | 极简柔白净字 | 600 柔白 `#F5F7FA`、无底框无描边、极轻柔影 |
| **口播文字 (`spoken`)** | `cinema_clean` *(原 `subtitle_netflix_clean`)* | 影院净字幕 | 600 纯白 + 1px 极细轮廓 + 柔和柔影，无底框 |
| **口播文字 (`spoken`)** | `cinema_glass` *(合原 `bilingual_cinema`)* | 影院磨砂胶囊 | 600 柔白 + 74% 磨砂深墨胶囊 + 1px 微高光边，双语次行 `0.76×` |
| **口播文字 (`spoken`)** | `karaoke_focus` *(重制去 6px 粗边)* | 逐词律动聚焦 | 800 干净白字 + 1.5px 细边柔影 + 主题强调色逐词弹跳 `1.08×` |
| **标题主张 (`headline`)** | `editorial_serif` | 杂志衬线题签 | 衬线书卷体 + 干净底衬，人文与纪实感 |
| **标题主张 (`headline`)** | `split_accent_hook` | 错色冲击大字 | 900 大字重 + 品牌主色克制撞色切割 |
| **标题主张 (`headline`)** | `brutal_stamp` | 硬边海报印章 | 900 全大写粗体 + 强调色块 + 利落硬边偏移 |
| **标题主张 (`headline`)** | `vox_highlighter` | 荧光划重点 | 900 墨黑字 + 荧光黄行内贴条，金句强调 |
| **标签注释 (`annotation`)** | `editorial_callout` *(合 `minimal_light`/`frosted_badge`)* | 界面批注胶囊 | 700 深墨字 + 94% 通透白底 + 1px 发丝线框 |
| **标签注释 (`annotation`)** | `lower_third_tag` | 下三分之一题签 | 700 亮字 + 86% 深墨胶囊 + 2px 品牌强调色边 |
| **标签注释 (`annotation`)** | `vox_label` | 纪实黑条标签 | 700 暖白字 + 紧凑炭黑行条 |
| **标签注释 (`annotation`)** | `terminal_mono` | 终端等宽注记 | 500 等宽荧光绿 + 深炭终端条 |

### 4.3 纯视觉观感闭环（去规则化）
- 清理 `styles.py` / `revisions.py` 中旧的粗描边默认兜底（`clean_broadcast` / `kinetic_impact` → `cinema_clean` / `minimal_ink` 等干净默认），但不增加任何底图判定逻辑；
- 精简 `brand-promo` / `text-animation` Skills 与 `editor_create.py` 中的冗长预设名枚举：只提醒导演凭成片观感挑选文字排版，并在 `preview_range` 审片发现可读性或审美不协调时直接用 `edit_text` 调整。

---

## 5. `/presets` 预设库可视化家底升级（极简直观）

基于现有 [apps/web/src/routes/_app.presets.tsx](file:///Users/sylas/repurposer/apps/web/src/routes/_app.presets.tsx) 与 [VisualPresetGalleryPanel.tsx](file:///Users/sylas/repurposer/apps/web/src/components/workbench/VisualPresetGalleryPanel.tsx) 增量重构（0 冗余页面、0 花哨状态机）：

1. **移除 `LivePreview` 的 `grayscale` 滤镜**（[VisualPresetGalleryPanel.tsx](file:///Users/sylas/repurposer/apps/web/src/components/workbench/VisualPresetGalleryPanel.tsx#L44)）：恢复所有动态块与文字排版的真实色彩、品牌强调色与明暗质感。
2. **`TextObject` 排版 Tab 正名与自然呈现（「字幕样式」→「文字排版 / Typography」）**：
   - 分类筛选对齐新三类（`口播文字` / `标题主张` / `标签注释`）；
   - 不加「浅/深/复杂底图三态切换器」与「推荐基底徽章」，仅在生成预览时为深墨字体自动配中性浅底画布（避免纯黑画布上看不见字），其余一切全凭直观肉眼观感。
3. **统一全视觉资产货架结构**：
   - 本期：`动态块` · `文字排版（13 款精修版）` · `视觉部件（Motion Kit 12 款原语实时预览）` · `音乐` · `音色` · `音效`；
   - 下期（随 Stage 3A 底座 B1）：在同一 `/presets` 顶栏平滑接入 `风格调色（Color Grades Top 10）`，复用 `visual_presets`（`asset_kind="color_grade"`，0 新 SQL 表）。

---

## 6. 分阶段施工排期（已拍板：`E1 → E3 → E2`）与验收门禁

> **施工顺序拍板**：先完成 **Phase E1** 底座与三端 Tailwind 同源，再紧接落地 **Phase E3**（`TextObject` 13 款精修闭集 + 彩色 `/presets` + Motion Kit 预览），从而在推进 **Phase E2**（最小化高杠杆收编）时能够直接在彩色 `/presets` 货架肉眼验收。

| 阶段 | 核心交付 | 验收门禁 |
| :--- | :--- | :--- |
| **Phase E1 · L1 标准库 + L2 `kit/` + 三端 Tailwind 同源 + 正则残余清理** | `tailwindcss` v4 三端同源离线编译（Web `@source` + Render `getVideoBundle` + 沙箱 `worker.ts`）+ Hugeicons + D3 数学 + `@remotion/paths/shapes/noise` + `packages/video-remotion/src/kit/` 12 核心原语 + `Video.tsx` `MotionKitThemeContext`（`--mk-*` CSS 变量）+ `policy.ts` 白名单/禁墙钟动画/禁 Hugeicons `import *` + Py↔TS 依赖锁与 `COMPONENT_DEPS_REVISION` 同步 + `generative-motion/SKILL.md` 更新 + 移除 `requests_observation_first` 硬拦截与补齐 `generate_voice` 边界描述 | `make test-render`（含 Tailwind/Hugeicons/D3/`@repurposer/motion-kit` 单树 Seatbelt 实渲 + 策略单测）、`make test-fast`、`make test-web`、`packages/video-remotion` `typecheck` |
| **Phase E3 · `TextObject` 13 款精修闭集 + 彩色 `/presets`** | 精简打磨 `text_presets.py` ↔ `textPresets.ts`（24 → 13 款，保留历史只读别名，0 `backdrop_fit` 规则字段）+ 替换 `styles.py`/`revisions.py` 过时粗描边兜底 + 精简 Skill 中机械选型规则 + `/presets` 去掉 `grayscale`、正名「文字排版」、新增 `Motion Kit` 预览 Tab + EN↔ZH 词条齐平 | `make test-fast`、`make test-web`（EN↔ZH parity + gallery 渲染单测）+ Chromium 肉眼检视 `/presets` 全部区块 |
| **Phase E2 · L3 核心最小收编（不舍近求远）** | 下架 `kinetic_title` / `cursor_magnetic_click` 目录项（保留只读兼容）；拆空 83KB `MotionBlocks.tsx` 为 <40 行分发器，优先将高杠杆块（`closing_cta`、`data_chart` 接 D3、`flow_diagram` 接 `@remotion/paths`、原 `Stage.tsx`）迁入 L1+L2 `kit/`；其余正常服役老块按「改到哪块或新增 `editorial_grid_frame` 时顺手迁入 `kit/`」渐进收口，不铺张重写 68 个回归面 | `make test-fast`、`make test-render`、`make test-web` + 彩色 `/presets` 肉眼验收重构块（含 `closing_cta` 深浅主题、`data_chart` D3 渲染） |
| **Phase E4 · Batch 2（3D 生态包，可选插队或并入 Stage 3 后）** | `three` + `@react-three/fiber` + `@remotion/three` + 3D 帧确定性策略与双端（Seatbelt / Linux SwiftShader）专项验收 | 3D 逐帧确定性与单幕耗时压测门禁 |
| **Stage 3A & 3B（按主合同续推）** | Vlog 高级剪辑原语（`editorial_grid_frame` 直接基于 `kit/` 构建，Top 10 `color_grade` 直入 `/presets`）→ 抠像与首页重构 | 主合同全量门禁 |
