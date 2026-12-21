---
name: data-visualization-craft
description: Internal visual craft reference for data charts, KPI comparisons, probability curves, rankings, and analytical graphics in SVG/D3 or WebGL. Color-agnostic and optional—consult when planning any data or chart scene.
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

## 四、3 段极简 D3 几何起手式（替换成当前项目语义色即可）
优先 `kind="svg"` + `libs.d3` 保证矢量锐利，所有生长与高亮由 `localTime` / `localProgress` 配合缓动（如 `quarticOut`）帧精确驱动，前 25%–40% 完成错峰生长，后 60% 留足阅读。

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

## 五、零翻车硬底线
- **分区硬隔离**：主标、副标、绘图区、标注与底部来源划分显式不重叠区域（留足 `24–36px` 间距），散点标签外推或拉短引线，严禁压盖邻近点或刻度。
- **数学与视觉诚实**：面积编码用 `d3.scaleSqrt()`；柱状图严禁断轴夸大；所有数字来自真实资料，严禁编造。
- **可读字号底线**：1920×1080 下主标题 `44–64px`、核心 KPI `56–84px`、数据值 `20–28px`、轴标签与说明 `≥14–16px`。
- **锐度守卫**：高密度数据图严禁套用辉光/色散后处理（出版物纸感仅可用零辉光纸纹）；导出前抽检高清落定帧核验零叠压。
