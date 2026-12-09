---
name: data-visualization-craft
description: Internal visual craft reference for data charts, KPI comparisons, probability curves, rankings, and analytical graphics in SVG/D3 or WebGL. Color-agnostic and optional—consult when planning any data or chart scene.
license: Proprietary
metadata:
  version: "2.0.0"
  visibility: internal
  capabilities:
    - native_motion_graphics
    - insert_shape
---

# 数据可视化与信息图工艺参考（颜色随项目走，画风自由适配）

本指南提供**跨画风通用的数据语法、阅读速度选型、语义色阶、D3/SVG 写法与防翻车守则**。**严禁覆盖当前项目的品牌色、明暗主题或整体导演风格**——无论是暗黑高能数据大屏、瑞士白底编辑风、暖纸发丝出版物风还是发布会极简风，都沿用本项目自身调色板。

---

## 一、四条底层铁律（动手画第一根线前先过一遍）

1. **先判断数据契约，再选图型**（绝不套固定模板）：先问清这组数据的核心关系是什么，再匹配最准确的几何编码（见下表）。
2. **一幕只扛一个独立结论**（One Chart = One Claim）：不要把所有字段硬塞进同一张画面；多维故事拆成连续多幕接力，每幕只讲透一个判断。
3. **两种「阅读速度」决定密度，密度只能来自真实数据单位**：
   - **3–6 秒快切镜头 → `Glance（快扫/一眼懂）` 语法**：提前聚合、加粗主形体、直接把排序、赢家或最大跃迁抛到第一眼，确保观众 2 秒内抓住核心数字；
   - **8–15 秒长停顿 / 解释主角幕 → `Editorial（细品/摊开原材料）` 语法**：把真实数据单位当视觉原子（1 格 = 1%、1 根刻度 = 1 个人或 1 天、Treemap 一块面积 = 真实权重），配发丝账本导轨、留白与克制旁注，让观众看清结构、分布与例外；
   - **零伪造密度**：严禁用无意义的假扫描线、假雷达圈、随机二进制/乱码或纯装饰噪声伪造“信息感”。
4. **标题、旁注、来源、留白与动效本身就是图表的一部分**，不可裸画光秃秃的两条坐标轴加三条线。

---

## 二、数据契约 → 推荐图型决策表（含视频版交互译法）

| 数据契约 / 叙事目的 | 3–6s 快切（Glance） | 8–15s 主角细品（Editorial） | 核心 D3 构造 |
|---|---|---|---|
| **排序 / 体量差距** | 排序粗横条 + 冠军高亮 | 可数等距横档柱（1 档 = 1 单位，每 5 档微刻度点） / 棒棒糖图 | `d3.scaleBand` + `d3.scaleLinear` |
| **前后对比 / 两阵营差异** | 双大号 KPI 卡 + 差值徽章 | **哑铃图（Dumbbell）** 或 **坡度图（Slopegraph）**（专治两期/双模型跃迁） | `d3.scalePoint` + 连线端点 |
| **份额 / 局部占整体** | 简洁圆环 + 中心主数值 | **100 刻度机械表盘环** / **华夫饼微格阵** / **比例矩形树图** | `d3.arc` / `d3.treemap` |
| **增减归因（起点→拆项→终点）** | 净变化大数字 + 简明 3 步条 | **瀑布图（Waterfall）**（正负分向 + 虚线连接阶梯） | 累计起止区间 + 虚线连桥 |
| **时间趋势 / 波动与峰值** | 粗折线 + 起止点加粗标值 | **垂直发丝面积折线** + 底部 `0.8px` 日历刻度地板（工作日实心/周末空心） | `d3.scaleTime`/`scaleLinear` + `d3.line` |
| **分布 / 离群与聚集** | 区间中位标尺 + 极值标注 | **蜂群散点（Beeswarm）** / **小多图矩阵（Small Multiples）** / **热力矩阵** | `d3.forceSimulation` / `d3.bin` |
| **流向 / 高密度关系网络** | 焦点流向主带 + Top 路径 | **桑基流向 / 弧线关系图 + 视频时间轴自动聚焦**（视频无鼠标 hover：用 `localProgress` 依次高亮关键路径、淡化其余节点，辅以底部状态条同步读出当前节点数值） | `d3.linkHorizontal` / 贝塞尔弧 + 阶段高亮 |

---

## 三、语义色阶与电影动态构图（反 PPT 铁律）

拿到任意项目的品牌色或明暗底后，按 **5 个语义角色** 建板，保证层级永远先靠**明度、位置、长度、密度**承担，再用唯一强调色收拢视线：
1. **`surface`**（画布底面，如 `#08090A` / `#F7F5F0` / `#FFFFFF`）；
2. **`ink_primary`**（结论主标、核心数值、主角图形，最高对比度）；
3. **`ink_secondary`**（副标题、轴标签、次要系列，中对比退后一层）；
4. **`hairline`**（网格、账本导轨、分割线，极低对比 `8%–18%` 不透明度，只托结构不抢戏）；
5. **`accent_hero`**（唯一主角高亮色，全画面占比 `≤15%`，只点亮冠军柱、峰值点或当前聚焦路径；确需多维度区分时最多 2–4 个克制色阶，严禁彩虹杂色）。

- **彩色细线加墨补偿**：在亮底或彩色发丝线上绘制细线时，线宽补偿至 `1.2–1.8px`、透明度 `≥ 0.85`，防止 1080p 视频压缩吃线。
- **彻底告别 PPT 翻页感（视频专属铁律）**：视频不是静态幻灯片——**严禁连续多幕套用同一套“固定左上角白字页眉 + 居中单张图卡 + 缓慢 `crossfade`”**！同一支数据片内应通过**景别与构图反差**驱动故事（例如：全屏真实产品/界面滚屏 ↔ 满幅特写巨号数字或曲线推进 ↔ 动势硬切/定向甩镜/遮罩拉帘 ↔ 纵深空间视差），让每一幕在落定停顿帧像锐利海报，在运动与切镜过程中充满电影张力与连续呼吸（落定后保持微推拉、焦距或高光焦点游走，绝不入场 1 秒后钉死 4 秒）。

---

## 四、「停帧即海报」四层信息结构

1. **结论式眉题与主标题**：标题写判断结论（而非“柱状图/折线图”），副标题用 `·` 交代口径、单位与时间范围，优先用副标题或内联标注替代笨重图例框。
2. **Hero KPI / 侧栏榜单（16:9 宽屏高密镜头）**：可用「主图区（60–68%）+ 侧栏排行/结论卡（28–34%）」或顶部大号 KPI 锚点（`56x`、`+142%`）。
3. **克制峰值标注**：高密序列只给 Top-2/3 峰值或起止端点标粗数值（字重 `700–800`）并用清晰短引线拉开间距。
4. **底部口径与来源行**：全大写或小号等宽字体、`letter-spacing: 0.08em`、低对比收底，标明真实出处与口径。

---

## 五、引擎能力与极简 D3 几何骨架（可直接组合）

- **首选 `kind="svg"` + 全量 `libs.d3`**：矢量无限锐利；支持 **`d3.select(ctx.root)` 直接构建 DOM**，也支持 **`ctx.root.innerHTML = ...`** 或直接 **`return "<svg>...</svg>"`**（渲染引擎与沙箱均原生支持，切勿留空）。
- **全量可用库与渲染上下文 `ctx`**：`libs.d3`（完整 D3 v7，含 `select`/`scale*`/`line`/`area`/`arc`/`pie`/`treemap`/`pack`/`axis*`/`format`/`forceSimulation`）、`libs.rough`、`libs.motionMath`、`libs.THREE`（`kind="webgl"` 时注入）；直接调用 `ctx.state`/`onDispose`（缓存 D3 布局、WebGL/Shader 与纹理）、`ctx.theme`、`ctx.safeArea`、`ctx.audio`（自动对齐本幕局部秒的 `beats`/`onsets`/`words`/`rms()`）、`ctx.measureText()`（实测标签与数值像素宽度防碰撞/截断）及 `ctx.rand()`/`ctx.noise2D()`。
- **帧精确确定性动效**：所有生长、高亮切换与呼吸微动一律由 `ctx.localTime` / `ctx.localFrame` / `ctx.localProgress` 配合缓动（如 `quarticOut`：`1 - Math.pow(1 - t, 4)`）逐帧算出（前 25%–40% 帧完成错峰生长与数字跳动，后 60% 保持克制微呼吸或焦点切换供阅读）。严禁 `Math.random()` / `Date` / `setInterval` / `requestAnimationFrame` / CSS `@keyframes`。

### 3 段极简 D3 几何起手式（配色变量替换成当前项目语义色即可）

```js
// 1) 可数等距横档柱（1 档 = unit 单位，每 5 档加微刻度点）
const g = d3.select(ctx.root).append("g");
const ticks = Math.round(val / unit), step = 6;
for (let k = 0; k < Math.round(ticks * ease); k++) {
  const y = baseY - k * step;
  g.append("line").attr("x1", x).attr("x2", x + barW).attr("y1", y).attr("y2", y)
   .attr("stroke", isHero ? ACCENT : INK_SEC).attr("stroke-width", k % 5 === 4 ? 2.4 : 1.4);
}
```

```js
// 2) 100 刻度机械表盘环（按占比点亮前 N 根放射刻度）
const active = Math.round(pct * ease);
for (let i = 0; i < 100; i++) {
  const a = -Math.PI / 2 + (i / 100) * Math.PI * 2;
  const r1 = i % 10 === 0 ? R - 18 : R - 11;
  g.append("line")
   .attr("x1", cx + Math.cos(a) * r1).attr("y1", cy + Math.sin(a) * r1)
   .attr("x2", cx + Math.cos(a) * R).attr("y2", cy + Math.sin(a) * R)
   .attr("stroke", i < active ? ACCENT : HAIRLINE).attr("stroke-width", i % 10 === 0 ? 2.4 : 1.3);
}
```

```js
// 3) 哑铃对比（前后/双模型跃迁）+ 右侧增量标注
const x = d3.scaleLinear().domain([0, maxV]).range([leftX, rightX]);
const x0 = x(before), x1 = x(before + (after - before) * ease);
g.append("line").attr("x1", x0).attr("x2", x1).attr("y1", y).attr("y2", y).attr("stroke", ACCENT).attr("stroke-width", 3);
g.append("circle").attr("cx", x0).attr("cy", y).attr("r", 6).attr("fill", SURFACE).attr("stroke", INK_SEC).attr("stroke-width", 2);
g.append("circle").attr("cx", x1).attr("cy", y).attr("r", 7.5).attr("fill", ACCENT);
```

---

## 六、零翻车硬底线（必查）

- **分区硬隔离，绝不叠压**：主标题、副标题、绘图区、标注、底部来源行必须划分显式不重叠坐标盒（留足 `24–36px` 呼吸间距）；散点/气泡标签按象限外推或拉短引线，严禁压盖邻近点、轴刻度或副标题。
- **数学与视觉诚实**：面积编码必须用 `d3.scaleSqrt()`；柱状图严禁断轴夸大；所有数字必须来自真实资料/网页/计算，严禁编造。
- **视频可读字号底线**：1920×1080 下主标题 `44–64px`、核心 KPI `56–84px`、数据值 `20–28px`、轴标签/说明不低于 `14–16px`（手机小屏仍清晰可读）。
- **锐度守卫与微距审片**：高密度数据图严禁套用 `set_post_process` 辉光/色散（需要出版物纸面触感时仅可用零辉光 `tactile_paper`）；导出前用 `preview()` 通看动态流，并用 `preview(inspect_seconds=[...])` 抓 1280px 高清微距帧核验密集标注、轴刻度与图例零叠压。
