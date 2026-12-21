---
name: data-visualization-craft
description: 跨画风数据可视化与信息图工艺（SVG/D3/WebGL）：适用于图表、KPI 对比、概率曲线、排行榜与财报数据解读，颜色随项目走，含 Glance/Editorial 双阅读速度与零伪造密度底线。
license: Proprietary
metadata:
  version: "2.1.0"
  visibility: internal
  capabilities:
    - native_motion_graphics
    - insert_shape
---

# 数据可视化与信息图工艺参考（颜色随项目走，画风自由适配）

本指南提供跨画风通用的数据语法、阅读速度选型、语义色阶、D3 几何写法与零翻车底线。严禁覆盖当前项目的品牌色、明暗主题或整体导演风格。

## 一、四条底层铁律
1. **先判断数据契约，再选图型**：先问清核心关系，再匹配最准确的几何编码，绝不套固定模板。
2. **一幕只扛一个独立结论**：多维故事拆成连续多幕接力，每幕只讲透一个判断。
3. **两种阅读速度决定密度，密度只能来自真实数据单位**：
   - **3–6s 快切 → `Glance`（快扫）**：提前聚合、加粗主形体，把排序、赢家或最大跃迁抛到第一眼；
   - **8–15s 细品 → `Editorial`（摊开原材料）**：以真实数据单位作视觉原子（1 格 = 1%、1 根刻度 = 1 单位、面积 = 真实权重），配发丝导轨与克制旁注；
   - **零伪造密度**：严禁用假扫描线、假雷达圈、随机乱码或纯装饰噪声伪造信息感。
4. **标题、旁注、来源、留白与动效本身就是图表的一部分**，不可裸画孤立坐标轴加线条。

## 二、数据契约 → 推荐图型决策表
| 数据契约 / 叙事目的 | 3–6s 快切（Glance） | 8–15s 主角细品（Editorial） | 核心 D3 构造 |
|---|---|---|---|
| **排序 / 体量差距** | 排序粗横条 + 冠军高亮 | 可数等距横档柱 / 棒棒糖图 | `d3.scaleBand` + `d3.scaleLinear` |
| **前后对比 / 双阵营差异** | 双大号 KPI 卡 + 差值徽章 | 哑铃图（Dumbbell） / 坡度图（Slopegraph） | `d3.scalePoint` + 连线端点 |
| **份额 / 局部占整体** | 简洁圆环 + 中心主数值 | 100 刻度机械表盘环 / 华夫饼微格阵 / 矩形树图 | `d3.arc` / `d3.treemap` |
| **增减归因（起点→拆项→终点）** | 净变化大数字 + 3 步条 | 瀑布图（Waterfall） | 累计起止区间 + 虚线连桥 |
| **时间趋势 / 波动与峰值** | 粗折线 + 起止点加粗标值 | 垂直发丝面积折线 + 底部日历刻度地板 | `d3.scaleTime`/`scaleLinear` + `d3.line` |
| **分布 / 离群与聚集** | 区间中位标尺 + 极值标注 | 蜂群散点（Beeswarm） / 小多图 / 热力矩阵 | `d3.forceSimulation` / `d3.bin` |
| **流向 / 关系网络** | 焦点流向主带 + Top 路径 | 桑基流向 / 弧线关系图（用 `localProgress` 自动聚焦） | `d3.linkHorizontal` / 贝塞尔弧 |

## 三、语义 5 色阶与电影动态构图（反 PPT 铁律）
沿用本项目调色板建立 5 个语义角色，层级先靠明度、位置、长度、密度承担，再用唯一强调色收拢视线：
1. `surface`（画布底面）；2. `ink_primary`（主标、核心数值、主角图形）；3. `ink_secondary`（副标、轴标签、次要系列）；4. `hairline`（低对比网格与导轨，8%–18% 不透明度）；5. `accent_hero`（唯一主角高亮色，占比 ≤15%；确需多维区分时最多 2–4 个克制色阶）。
- **细线加墨补偿**：亮底或彩色细线设 `1.2–1.8px`、透明度 `≥ 0.85`，防视频压缩吃线。
- **反 PPT 翻页感**：严禁连续多幕套用“固定左上白字页眉 + 居中单图卡 + 缓慢 crossfade”。通过景别反差、满幅巨号数字推近、动势切镜与纵深视差驱动叙事；落定后保持极克制焦点游走或微呼吸，不入场即钉死。
- **停帧即海报四层结构**：结论式眉题与主标题（写判断而非图型名）、Hero KPI 或主图+侧栏榜单（宽屏高密镜头）、克制峰值标注（Top-2/3 或起止点）、底部低对比来源口径行。

## 四、3 段通用 D3 几何起手式（`kind="html"` 内嵌 `<svg>` 与 `kind="svg"` 通用）
`ctx.libs.d3` 在 `html` 与 `svg` 中全量可用：**用 D3 承担比例尺、弧线、平滑曲线、树图与力导向的数学/路径计算，直接输出坐标或 `d` 路径喂给内嵌 `<svg>`**（无需绑定 `kind="svg"` 的 `d3.select(ctx.root)`）。所有生长与高亮由 `localTime` / `localProgress` 帧精确驱动，前 25%–40% 错峰生长，后 60% 留足阅读。

```js
// 1) 比例尺 + 可数等距横档柱（html 内嵌 <svg> 直接拼出精准坐标）
const d3 = ctx.libs.d3;
const x = d3.scaleBand().domain(items.map(d => d.k)).range([80, 1120]).padding(0.28);
const y = d3.scaleLinear().domain([0, d3.max(items, d => d.v)]).range([560, 80]);
const bars = items.map(d => {
  const top = y(d.v * ease), h = 560 - top;
  return `<rect x="${x(d.k)}" y="${top}" width="${x.bandwidth()}" height="${h}" fill="${d.hero ? ACCENT : INK_SEC}"/>`;
}).join("");
```

```js
// 2) 精确圆弧 / 100 刻度表盘环（d3.arc 直接产出矢量 path d）
const d3 = ctx.libs.d3;
const arcPath = d3.arc().innerRadius(150).outerRadius(182).startAngle(0).endAngle(Math.PI * 2 * pct * ease)();
const ring = `<g transform="translate(260,260)"><path d="${arcPath}" fill="${ACCENT}"/></g>`;
```

```js
// 3) 平滑趋势曲线 / 哑铃连线（d3.line + curveCatmullRom 消除手算折角）
const d3 = ctx.libs.d3;
const sx = d3.scalePoint().domain(pts.map(d => d.q)).range([90, 1100]);
const sy = d3.scaleLinear().domain([minV, maxV]).range([420, 60]);
const lineD = d3.line().x(d => sx(d.q)).y(d => sy(d.v)).curve(d3.curveCatmullRom.alpha(0.5))(pts);
const svgLine = `<path d="${lineD}" fill="none" stroke="${ACCENT}" stroke-width="3.5"/>`;
```

## 五、零翻车硬底线
- **分区硬隔离**：主标、副标、绘图区、标注与底部来源划分显式不重叠区域（留足 `24–36px` 间距），散点标签外推或拉短引线，严禁压盖邻近点或刻度。
- **数学与视觉诚实**：面积编码用 `d3.scaleSqrt()`；柱状图严禁断轴夸大；所有数字来自真实资料，严禁编造。
- **可读字号底线**：1920×1080 下主标题 `44–64px`、核心 KPI `56–84px`、数据值 `20–28px`、轴标签与说明 `≥14–16px`。
- **锐度守卫**：高密度数据图严禁套用辉光/色散后处理（出版物纸感仅可用零辉光纸纹）；导出前抽检高清落定帧核验零叠压。
