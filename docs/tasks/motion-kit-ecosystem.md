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

## 4. Top 10 精选字体 × Top 10 经典文字样式（完全正交、全凭观感）

### 4.1 彻底解耦：字体（`font_id`）与样式（`text_preset`）各自独立 Top 10
借鉴 Final Cut Pro、蒙太奇与 CapCut 最高频、最耐看的排版体系，把原本锁死在样式里的老旧 `DejaVu` 字体与 24 个良莠不齐的样式大刀阔斧收口为两个**完全独立、自由组合的 Top 10**：
- **Top 10 独立字体（`font_id`，开源可商用 SIL OFL / Apache 2.0，离线随仓封装 + 内容哈希）**：`noto-sans-sc`（思源黑体）、`noto-serif-sc`（思源宋体）、`lxgw-wenkai`（霞鹜文楷）、`smiley-sans`（得意黑）、`inter`、`montserrat`、`bebas-neue`、`oswald`、`playfair-display`、`jetbrains-mono`；在 `insert_text` / `edit_text` / `create_video` 独立开放 `font_id` / `caption_font_id`，且切换样式预设时自动保留用户独立指定的字体。
- **Top 10 经典文字样式（`text_preset`，24 → 10，其余 14 款保留只读兼容别名并从目录归档下架）**：`cinema_clean`（电影净字幕）、`minimal_ink`（极简深墨字）、`minimal_ivory`（极简柔白字）、`cinema_glass`（磨砂黑胶囊）、`editorial_callout`（通透白胶囊）、`karaoke_focus`（逐词弹跳高亮）、`vox_highlighter`（荧光笔划重点）、`vox_label`（纪实黑条标签）、`lower_third_tag`（人名/章节题签）、`bold_impact`（海报冲击大字）。
- **零机械规则**：不引入 `backdrop_fit` 分类字段，不写“某画面必须配某字体/样式”的硬编码规则；全凭人眼与导演 Agent 通过 `preview_range` 实看画面观感自由选配与微调。

---

## 5. `/presets` 预设库可视化家底升级（全彩直观）

基于现有 [apps/web/src/routes/_app.presets.tsx](file:///Users/sylas/repurposer/apps/web/src/routes/_app.presets.tsx) 与 [VisualPresetGalleryPanel.tsx](file:///Users/sylas/repurposer/apps/web/src/components/workbench/VisualPresetGalleryPanel.tsx) 增量重构：
1. **彻底移除 `grayscale` 滤镜**（`VisualPresetGalleryPanel.tsx` + `MotionPresetPlayer.tsx`）：恢复所有动效块、文字样式与视觉部件的真实色彩与明暗质感。
2. **统一全视觉资产货架**：`动效块` · `文字样式（Top 10）` · `精选字体（Top 10 实字渲染）` · `视觉部件（Motion Kit 实时预览）` · `配乐` · `声纹` · `音效`（下期 Stage 3A 平滑接入 `风格调色`）。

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
