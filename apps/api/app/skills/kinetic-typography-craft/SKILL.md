---
name: kinetic-typography-craft
description: 动态文字与图形动效工艺参考：适用于文字动效、动态排版、发布会快字、动态海报、品牌宣言与 Showreel，涵盖节奏/主角双轴谱系、节拍换词、物理碰撞推挤、可变字重波浪、穿字母转场、原生文字镂空、90°追字与 3D 文字雕塑。
license: Proprietary
metadata:
  version: "2.0.0"
  visibility: internal
---

# 动态文字与图形动效工艺法典（谱系开放、原语自由组合、拒绝伪文字动效）

本法典提供的是**运动物理学底线 + 导演意图谱系 + 原子级文字动力学原语词汇表**，而不是死板模板。**严禁覆盖当前项目的品牌色、语种或情绪基调**——无论是极速炸裂的苹果「Don't Blink」/ DIA Studio 纯文字暴击，还是克制留白的当代东方宣纸海报、奢侈品标题或科技发布会，都由本项目自身意图决定落位。

---

## 一、先定位「导演意图谱系」，绝不搞一刀切

动手构思编排前，先根据用户一句需求与 Turn 1 选定的路线，把片子落位到两根轴上：

1. **节奏密度轴**：
   - **高能压迫极（Don't Blink / 鼓点快剪 / 潮流宣言）**：文字以 `6–18 帧`（0.2–0.6s）的高频拍点持续换词、推挤、撞击、翻转或滚轮急刹；15 秒可打出 **15–28 个有语义递进的文字节拍**，中间仅穿插 1–2 次短促重拍定格（`12–18 帧`）制造呼吸。
   - **呼吸留白极（东方海报 / 奢侈品 / 杂志编辑 / 纪录片片头）**：大留白、慢蓄力、少字精排，靠字阶悬殊对比、锋利基线切字 `clip_rise`、跨层镂空透光与材质光影立住高级感，**绝不被硬塞成吵闹快剪**。
2. **视觉主角轴**：
   - **纯文字动力学主角**：**字母与单词本身就是全部几何体、碰撞刚体、转场门洞与节奏机器**（不靠无关的 3D 装饰球或背景粒子供养画面）。
   - **文字与空间 / 实拍 / 图形共生**：文字作为空间锚点、遮罩窗、数据标尺或 3D 材质表面，与实拍、界面、墨韵或数学光影产生直接物理/光学交互。

---

## 二、仅此 3 条跨风格普适物理底线（其余全松绑）

1. **文字与画面必须有「因果关系」，严禁“两张皮”**：
   - 凡是文字动效/动态排版主题，**绝不允许做成「花哨无字背景特效 + 底部孤零零呆站 1 个静态词 2.5 秒」的假文字动效**！
   - 快片里，词与词要互相推挤、撞击、替换、穿洞或沿轴翻折；慢片里，字要承担架构重心、遮罩镂空或与光影呼应。
2. **真实物理运动与动静反差**：
   - 严禁匀速线性飘移，严禁整屏元素同时单属性淡入（至少联动 2–3 属性，或做清晰遮罩裁切）；退场必须利落且通常快于入场；
   - **快动 + 绝对定格的反差才显贵**：急刹锁死（`speedGraph(p, 0.16, 1, 0.3, 1)` 或 `speedGraph(p, 0.08, 0.96, 0.14, 1)`）或克制回弹（`overshoot(p, { cycles: 0.85, decay: 5.5 })`），到位后留出清晰静停帧让眼睛锁定信息；
   - **硬切优先**：高反差底色切换（如黑底 ↔ 暖纸白 ↔ 高饱和强调底）优先**干脆硬切**、**穿字无缝转场**或**极速鞭扫 `whip_pan`**，**不要在黑白反差幕间套慢速叠化**（会产生发灰脏帧）。
3. **静帧即海报 + 满幅出血、拒绝无用装饰框**：
   - **先立住静态排版，再加动效**：主字与副注拉出清晰字阶对比、行高紧致（Hero 行高 `0.88–0.98`，英文大写字距 `-0.03em ~ -0.045em`，中文大字 `0 ~ +0.04em` 不粘连）、严守安全边距与零叠压；
   - **默认满幅出血构图（Full-Bleed）**：把 100% 像素面积留给文字与主体，**绝不默认强加四角取景框、假准星或无意义边框**（仅当用户明确要求摄影机 HUD/遥测风时才加）；
   - **单帧只放 1 个视觉焦点 / 1 个强调色锚点**（如单句仅高亮 1 个词、或 1 颗异色句号 `.`，绝不满屏霓虹乱闪）。

---

## 三、文字动力学「原子原语词汇表」（严禁报菜名！）

> **反报菜名铁律**：以下都是可按需自由混搭的**原子积木**，不是打卡清单！**单支 15 秒短片只精选 2–4 种气味相投、能互相咬合的手法做深、做透**，严禁把所有手法各演 2 秒拼成大杂烩。
> **引擎确定性铁律**：在 HTML/SVG/Canvas2D/WebGL `ProgramObject` 中，**一切位移、缩放、字重、切字都必须严格由 `ctx.localTime` / `ctx.localFrame` / `ctx.localProgress` 逐帧算出**（严禁使用 CSS `@keyframes`、`transition`、`requestAnimationFrame`、`Math.random` 或 `Date`）；可直接调用 `ctx.state`/`onDispose`（缓存 WebGL/Shader/贴图）、`ctx.audio.beats`（自动对齐本幕局部秒的拍点）、`ctx.measureText()`（实测字宽零穿模）与 `ctx.rand()`。

### 1. 节拍闪电换词 & 老虎机滚轮（Word-Swap & Slot-Machine Reel）
- **适用**：高能快字宣言、发布会钩子、连珠金句。
- **原语思路**：锁定视觉重心，每隔 `6–12 帧` 紧咬实测 `onsets` 硬切替换词汇（如 `FAST → SHARP → LOUD → UNSTOPPABLE.`），或固定前半句、后半句词汇装进 `overflow: hidden` 视窗内按 `speedGraph` 高速纵向滚动急刹锁停在关键词上；每换一次词可同步微切底色极性或字号比例。

### 2. 词际物理推挤 & 挤压变形（Push / Collide / Squash & Stretch）
- **适用**：强力量感、动词驱动、幽默或街头潮酷节奏。
- **原语思路**：新词以 `Heavy Slam` (`speedGraph(p, 0.08, 0.96, 0.14, 1)`) 从侧边或上下高速冲入，在撞击帧 `t_hit` 上实时把旧词顶飞/挤扁；被撞词叠加体积守恒形变 `scaleX = 1 + k, scaleY = 1 / (1 + k)`（`k` 在 `6–10 帧` 内阻尼归零）与 `2 帧` `±6px` 微震，让文字拥有真实重量感。

### 3. 可变字体轴波浪 & 字距爆缩（Variable-Font Axis Wave & Tracking Slam）
- **适用**：DIA Studio 式先锋视觉、现代品牌宣言、律动排版。
- **原语思路**：本引擎已为 `Inter`、`Montserrat`、`Oswald`、`Playfair Display`、`JetBrains Mono`、`Noto Serif SC`、`Caveat` 开启真实可变字重 `100 900`。在 HTML `ProgramObject` 中拆分逐字 `<span>`，按相位逐字驱动 `font-variation-settings: "wght" ${Math.round(180 + 720 * wave)}` 让字重如海浪穿过整行骨架；或在重拍帧把 `letter-spacing` 从 `0.42em` 瞬间砸缩至 `-0.04em` 锁死。

### 4. 穿字母中空转场 & 原生文字镂空（Scale-Through Aperture & Native `matte`）
- **适用**：全片最高潮的无缝空间转场、品牌破题。
- **原语思路**：
  - **穿字入镜（Scale-Through）**：锁定含封闭孔洞的巨型字母（如 `O / A / D / R / 0 / 口`），将其缩放锚点精确对准孔洞中心，用陡峭指数曲线从 `1×` 飙升至 `18×–32×` 直到孔洞铺满全屏，直接无缝切入反转色下一幕；
  - **原生文字轨道镂空（Track Matte）**：用原生 `TextObject`（保持可改字）作为遮罩源，对底层流动 `ProgramObject`（高速文字流/流场/实拍）施加 `set_mask(shape="matte", matte_clip_id=文字clip_id, matte_mode="alpha")`，边缘纯 SVG 矢量刀锋锐利。

### 5. 90° 轴向翻折 & 空间追字（Axis-Pivot 90° / Split-Flap / Virtual Camera）
- **适用**：建筑感瑞士排版、叙事长句推进、双语结构切换。
- **原语思路**：把句子按 90° 垂直咬合排在同一虚拟画布上（横排末端衔接竖排起点），对整块画布容器驱动平移 + `rotate(-90deg)` 急刹追随视线阅读；或沿单一主轴（`perspective(900px) rotateX(...)` 仅 X 轴，或 `rotateY(...)` 仅 Y 轴，绝不三轴乱转）做建筑牌/机场翻牌式 90° 翻转切词。

### 6. 实心/空心描边交错文字墙 & 1 帧反相闪切（Kinetic Marquee & Outline↔Fill Strobe）
- **适用**：极强视觉压迫感、高能副歌段落、先锋时尚/科技潮牌。
- **原语思路**：铺满全屏的 4–6 行超大字（`160–240px`）交替反方向高速滚动，上下衬底行用空心细描边（`-webkit-text-stroke: 2px; color: transparent`），唯独中心焦点行或其中 1 个关键词以实心高亮色或反相黑底白块锁住视线；在重拍点插入 `1–2 帧` 黑底↔白底瞬间反相闪切，或让强调色块/荧光下划线在字落稳后**晚 4–6 帧**极速横扫弹出。

### 7. 3D 字体雕塑（`THREE.CanvasTexture`，按需选用）
- **适用**：仅当用户明确偏好 3D 视觉奇观 / 空间感路线时选用。
- **原语思路**：把排版好的高反差文字画进离屏 2D `<canvas>`（高分辨率如 `2048×512`），生成 `new THREE.CanvasTexture(c)`（`RepeatWrapping`），直接贴到 `CylinderGeometry`、`TorusGeometry` 或波浪起伏的 `PlaneGeometry` 上——**让文字本身成为 3D 雕塑与隧道**，绝不是在无字 3D 几何体底下贴一行静态平面字幕。

### 8. 锋利基线切字与诗意留白（原生 `TextObject` `clip_rise` + 极简呼应）
- **适用**：任何需要用户后期轻松改字的宣言标题、品牌落版，以及克制留白的东方/杂志编辑片。
- **原语思路**：原生 `TextObject` 用 `motion: { unit: "line", effect: "clip_rise", duration_frames: 12, stagger_frames: 4 }` 实现零糊边的基线切片升字；配合 `spans` 做同句异色点睛；若需静谧几何呼应，可点缀 `libs.motionMath.morphChain` 残影或极细网格线。

---

## 四、原生 `TextObject` vs `ProgramObject` 分工与避坑底线

- **能留原生 `TextObject` 就留原生**（品牌落版、单句主标、镂空遮罩源 `matte`、曲线路径字 `text_path`），方便用户直接改字；
- **强动力学文字编排**（高频词际撞击、逐字可变字重波浪、老虎机滚轮、穿字母中空放大、90° 追字大画布、多行交错描边文字墙、3D 文字雕塑）用全屏一等 `ProgramObject(html / svg / canvas2d / webgl, as_clip=true)` 精细逐帧渲染；
- **四条零翻车工程细节**：
  1. 原生 `TextObject` 多行等大堆叠巨字（如 `MAKE\nTHINGS\nMOVE.`）**必须显式传 `secondary_line_scale: 1.0`**，否则预设默认 `0.72` 会把第 2/3 行缩成小副标题；
  2. HTML `ProgramObject` 防空与像素间距：`kind="html"` 中每帧可直接赋 `ctx.root.innerHTML = ...`（或先判 `if (!ctx.root.firstElementChild)` 再挂载 DOM，**严禁对空 `ctx.root` 直接 `querySelector(...).style`**），即可稳用真可变字体轴 `font-variation-settings`、单轴 3D 翻折与空心描边文字墙；大字（`>100px`）并排间距一律用 `px`（如 `gap: 36px`）而非 `em`；衬底空心描边字/跑马灯不透明度保持 `0.18–0.38` 以免在 H.264 压缩后隐形；
  3. 纯数字或带前导零的编号/时间码（如 `000`、`01/15`）一律在 `ProgramObject` 内绘制，避免单调用 `insert_text(text="000")` 触发 JSON 前导零丢失；
  4. **声画严丝合缝**：优先挑干脆打击乐/电子母曲（如 `keynote-snap-drive`、`kinetic-swiss-minimal`、`editorial-neo-ink`），画面动效可直接读 `ctx.audio.beats` / `onsets` 零误差锁拍；关键撞击、机械翻折或穿字帧用 `insert_sfx(items=[...])` 批量铺满微拟音——既可用预设（`dsp_kinetic_thud`、`dsp_select_tick`、`dsp_swoosh_cut`、`dsp_sub_drop`），也可直接传自由 `graph`（叠加 `oscillator` + `modal` 模态金属/机械撞击）配 `align_peak_at_seconds` 精准咬合，响度留足峰值余量（True Peak `≤ -1.0 dBFS`）。
  5. **导出前必审关键帧**：不只看静停帧，**必须用 `preview()` 通看动态流，并按需用 `preview(inspect_seconds=[...])` 或 1–4s 原帧率 `ranges` 精查高速撞击/换词/穿字/波峰帧及 `av_sync_deltas`**，确认文字清晰可读、零叠压穿模、无灰底脏过渡后再导出。
