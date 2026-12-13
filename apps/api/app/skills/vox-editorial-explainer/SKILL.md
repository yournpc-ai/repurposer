---
name: vox-editorial-explainer
description: Connect a question to evidence with annotated maps, charts or footage.
license: Proprietary
metadata:
  version: "1.0.0"
  prompt_placeholder:
    en: "Explain the main claim in my material with a chart and a concrete example."
    zh: "用一张图和一个具体例子，讲清资料里的核心观点。"
---

围绕一个读者能复述的问题组织证据。例如讲通勤时间，可以先看同一路线前后的耗时，再引出影响它的变量。单位、出处和图例给观众判断尺度。

候选画面包括地图定位、并列坐标、实拍局部放大。让同一对象在两种视图里保留颜色或位置；用 insert_shape 标注差异，用独立文字层放单位。词轴里的因果动词是揭示关系的候选点，图表可以跨句停留。需要定制几何推演时，可在可用的 HTML ProgramObject 里按时间绘制。
