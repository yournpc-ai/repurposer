---
name: generative-motion
description: Direct custom React and SVG motion graphics, generative vector art and beat-led showreels.
metadata:
  version: "1.0.0"
---

先定一条能被观众看懂的运动线索。例如让开场多边形的一条边延伸为点阵波的波峰，再以同方向的投影曲线接入下一幕。每次形变要有起势、变化和落点，为阅读和转场留出时间。

- 官网界面、数据与演示幕用原生 MotionBlockObject。普通字幕与常规标题放在上层原生 TextObject 轨，文案可以即时单独修改。
- 为矢量几何形变、点阵波场、3D 投影曲线、粒子、SVG 遮罩字效和定制微交互使用 insert_visual_component。在新片的 create_video.shots[].visual_component 中也可以直接创作首幕。每幕独立成一个 2–8 秒的 Clip，任何一幕最多 15 秒。不要把整片写入一个组件。
升级现有镜头优先传 `replace_clip_id` 保留相邻转场，多幕用 `items` 一次提交。前景动效可设 `background: "transparent"` 叠在实拍或界面之上。
- 单文件 code 显式导入 React 和用到的 Remotion API，默认导出接收 props 的 Scene。将可变文案、字号缩放、主色与底色抽到 props 和封闭的 props_schema。调整这些值时，优先用 update_visual_component 的 props_patch 点名修改字段。
- 以 useCurrentFrame() 驱动 SVG 路径、变换与透明度，用 spring() 控制落点、interpolate() 与 Easing 编排缓急。粒子位置使用 random(seed) 固定种子，让相同输入在同一帧得到相同画面。
- **沙箱内可用标准库与 `@repurposer/motion-kit`（全部纯帧驱动，禁 `framer-motion` / `gsap` 与 Tailwind `animate-spin/pulse/bounce/ping`）**：
  - 样式：直接使用 Tailwind CSS 原子类，配合根容器注入的主题变量 `--mk-bg`、`--mk-surface`、`--mk-ink`、`--mk-ink-muted`、`--mk-line`、`--mk-accent`、`--mk-accent-ink` 保持与全片视觉基因一致；
  - 部件与帧动效：从 `@repurposer/motion-kit` 按需导入 `useThemeTokens`、`useClipConfig`、`<Stage>`、`<GridBackdrop>`、`<Reveal>`、`<Stagger>`、`<SpringBox>`、`<NumberRoll>`、`<PathDraw>`、`<CameraRig>`、`<BrowserFrame>`、`<DeviceFrame>`、`<GlassCard>`、`<Badge>`、`<Terminal>`、`<Cursor>`、`<Spotlight>`；
  - 图标与图形数学：图标从 `@hugeicons/react` + `@hugeicons/core-free-icons`（**只允许按需命名导入**，严禁 `import *`）；数据与曲线数学可用 `d3-scale`、`d3-shape`、`d3-interpolate` 以及 `@remotion/paths`、`@remotion/shapes`、`@remotion/noise`。
- 用 search_music 找到明确重拍和乐句收束的音乐，按节拍决定切点。用 generate_sfx 将短击声贴住图形落点，让上升声峰值与高潮揭示对齐。用 preview_range 跨切点检查动势、字幕层序和声画同步。
