---
name: kinetic-typography-craft
description: 动态文字与图形动效工艺参考：适用于文字动效、动态排版、发布会快字、动态海报、品牌宣言与 Showreel，涵盖节奏/主角双轴谱系、节拍换词、物理碰撞推挤、可变字重波浪、穿字母转场、原生文字镂空、90°追字与 3D 文字雕塑。
license: Proprietary
metadata:
  version: "2.0.0"
  visibility: internal
---

# 动态文字与界面

先决定观众要读懂哪个变化。快片可以按重拍换词，慢片可以让一个词静止，让周围的空间变化。先看字阶、基线、对比和留白，再选择适合的动作。下面的数值和手法仅供试画，按真实片速与阅读难度调整，也可以自行设计。

运动优先交给 Motion。例如 `const { transform, easeOut } = ctx.libs.motion`，用 `transform([0, .4], [0, 1], {ease: easeOut})(ctx.localTime)` 让字、容器和光标共享可追踪的进度。弹簧按毫秒采样，静止段无需动画。

## 界面如何带动下一镜

让输入、点击或拖动产生可见后果。光标可以接成刻度，按钮轮廓可以展开为详情；也可让文字原位不动，周围结构切换。只在有帮助时借用。落定后留足时间看清结果，预览时也看变化中最拥挤的一帧。

可用内置 `ctx.measureText(text, { size, weight, font })` 按实际字体测量整句宽度，再决定换行或字号（`size` 和 `available` 均为像素）：

```js
const measured = ctx.measureText(text, { size, weight: 600, font: "Inter" });
const fitted = size * Math.min(1, available / Math.max(1, measured.width));
```

比例是倍数，需乘以测量时的字号。若缩完难读，换行、精简或给特写。字符逐个出现时按整句占位，避免每帧重新居中造成抖动。声音可跟按下、提交、完成中的关键动作，不必每个字符都配声。

## 可自由改写的手法

### 1. 节拍闪电换词 & 老虎机滚轮（Word-Swap & Slot-Machine Reel）
- **适用**：高能快字宣言、发布会钩子、连珠金句。
- **原语思路**：锁定视觉重心，可按实际帧率试用 `6–12 帧` 间隔 紧咬实测 `onsets` 硬切替换词汇（如 `FAST → SHARP → LOUD → UNSTOPPABLE.`），或固定前半句、后半句词汇装进 `overflow: hidden` 视窗内按 `ctx.libs.motion.easeOut` 高速纵向滚动急刹锁停在关键词上；每换一次词可同步微切底色极性或字号比例。

### 2. 词际物理推挤 & 挤压变形（Push / Collide / Squash & Stretch）
- **适用**：强力量感、动词驱动、幽默或街头潮酷节奏。
- **原语思路**：新词以 `Heavy Slam` (`ctx.libs.motion.cubicBezier(0.08, 0.96, 0.14, 1)(p)`) 从侧边或上下高速冲入，在撞击帧 `t_hit` 上实时把旧词顶飞/挤扁；被撞词叠加体积守恒形变 `scaleX = 1 + k, scaleY = 1 / (1 + k)`（`k` 在 `6–10 帧` 内阻尼归零）与 `2 帧` `±6px` 微震，让文字拥有真实重量感。

### 3. 可变字体轴波浪 & 字距爆缩（Variable-Font Axis Wave & Tracking Slam）
- **适用**：先锋动态海报视觉、现代品牌宣言、律动排版。
- **原语思路**：本引擎已为 `Inter`、`Montserrat`、`Oswald`、`Playfair Display`、`JetBrains Mono`、`Noto Serif SC`、`Caveat` 开启真实可变字重 `100 900`。在 HTML `ProgramObject` 中拆分逐字 `<span>`，按相位逐字驱动 `font-variation-settings: "wght" ${Math.round(180 + 720 * wave)}` 让字重如海浪穿过整行骨架；或在重拍帧把 `letter-spacing` 从 `0.42em` 瞬间砸缩至 `-0.04em` 锁死。

### 4. 穿字母中空转场 & 原生文字镂空（Scale-Through Aperture & Native `matte`）
- **适用**：全片最高潮的无缝空间转场、品牌破题。
- **原语思路**：
  - **穿字入镜（Scale-Through）**：锁定含封闭孔洞的巨型字母（如 `O / A / D / R / 0 / 口`），将其缩放锚点精确对准孔洞中心，用陡峭指数曲线从 `1×` 飙升至 `18×–32×` 直到孔洞铺满全屏，直接无缝切入反转色下一幕；
  - **文字轨道镂空（Track Matte）**：用一个高反差 HTML `ProgramObject`（纯白巨字透明底）作为遮罩源，对底层流动 `ProgramObject`（高速文字流/流场/实拍）施加 `set_mask(shape="matte", matte_clip_id=遮罩clip_id, matte_mode="alpha")`，边缘矢量级锐利。

### 5. 90° 轴向翻折 & 空间追字（Axis-Pivot 90° / Split-Flap / Virtual Camera）
- **适用**：建筑感瑞士排版、叙事长句推进、双语结构切换。
- **原语思路**：把句子按 90° 垂直咬合排在同一虚拟画布上（横排末端衔接竖排起点），对整块画布容器驱动平移 + `rotate(-90deg)` 急刹追随视线阅读；或沿单一主轴（`perspective(900px) rotateX(...)` 仅 X 轴，或 `rotateY(...)` 仅 Y 轴，绝不三轴乱转）做建筑牌/机场翻牌式 90° 翻转切词。

### 6. 实心/空心描边交错文字墙 & 1 帧反相闪切（Kinetic Marquee & Outline↔Fill Strobe）
- **适用**：极强视觉压迫感、高能副歌段落、先锋时尚/科技潮牌。
- **原语思路**：铺满全屏的 4–6 行超大字（`160–240px`）交替反方向高速滚动，上下衬底行用空心细描边（`-webkit-text-stroke: 2px; color: transparent`），唯独中心焦点行或其中 1 个关键词以实心高亮色或反相黑底白块锁住视线；在重拍点插入 `1–2 帧` 黑底↔白底瞬间反相闪切，或让强调色块/荧光下划线在字落稳后**晚 4–6 帧**极速横扫弹出。

### 7. 3D 字体雕塑（按需选用）
- **适用**：需要表现体积、材质或空间关系时。
- **原语思路**：把排版好的高反差文字渲染为高清贴图包裹到 3D 曲面、柱面、环形或起伏带面上——**让文字本身成为空间雕塑与穿行隧道**，绝不是在无字 3D 几何体底下贴一行静态平面字幕。

### 8. 锋利基线切字与诗意留白（`overflow: hidden` 基线升字 + 极简呼应）
- **适用**：宣言标题、品牌落版，以及克制留白的杂志编辑片。
- **原语思路**：在 HTML `ProgramObject` 中对每行包一层 `overflow: hidden` 裁切框，让内层文字沿 Y 轴用弹性曲线从 `105%` 升至 `0%`（行间错峰 `4–6 帧`），实现零糊边的基线切片升字；关键词用独立 `<span>` 做同句异色点睛；若需静谧几何呼应，可用极细网格线呼应构图。

---

## 四、排版细节底线

- 品牌落版、动态主标与 3D 文字雕塑走 `insert_program`，全片口播字幕走 `set_subtitles`（若口播字幕需与动态排版共舞，设 `render_mode="program"` 在 `ProgramObject` 内消费 `ctx.subtitles`）。
- 大字（`>100px`）并排间距一律用 `px`（如 `gap: 36px`）而非 `em`；衬底空心描边字/跑马灯不透明度保持 `0.18–0.38` 以免 H.264 压缩后隐形；声音只落关键撞击与转折，保留安静段落。
