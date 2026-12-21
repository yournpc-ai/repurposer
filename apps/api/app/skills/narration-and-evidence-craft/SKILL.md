---
name: narration-and-evidence-craft
description: 跨口播、深度解说、访谈与旁白产品片的通用剪辑文法：A/B-Roll 自由交换、J/L-Cut 声画交错、蒙版转场与动势衔接、伴随 PiP 形态自由与圆框几何防呆、多点逐拍揭示、Tailwind v4 统一舞台与独立海报封面。
license: Proprietary
metadata:
  version: "1.0.0"
  visibility: internal
  capabilities: [native_motion_graphics, mixed_real_video, set_mask, extract_subject, insert_shape]
---

# 叙事与证据舞台通用剪辑文法（跨题材 · 100% 画风中立）

凡是“人声或旁白把一件事讲清楚，同时用画面证明它”的影片（知识口播、深度解说、产品演示或访谈），底层共享同一套电影剪辑文法。本指南只立视听因果与空间规律，不绑定任何视觉流派或固定版式。

## 1. A/B-Roll 自由交换与空间呼吸
- **锚点与证据自由轮换**：保持主轨人声/旁白连贯，在**满幅信任锚点**（真人讲述或主场景）、**全屏证据舞台 / 实拍 B-Roll**（产品操作、数据图表、档案高亮或代码动效）、**伴随 PiP** 与**前景破框景深**之间按语义重心自由交换；拒绝把整片锁死在同一种「左字右卡」幻灯片或固定小方框里。
- **逐拍揭示（反提前剧透）**：多点论述、流程拆解或数据对比随讲述**逐拍揭示、一拍一幕**——绝不把尚未讲到的条目提前铺成空目录表剧透，说到哪一条再带动作登场或切入对应单幕。

## 2. J-Cut / L-Cut 声画交错
- **打破机械同帧硬切**：切场时优先用 **J-Cut**（新画面、实拍 B-Roll 或关键轻音效提前 `0.2–0.4s` 抢拍切入，人声自然跟进）或 **L-Cut**（本句原声延展跨过切点带入下一幕证据），让叙事流像电影剪辑一样咬合顺滑；未静音实拍也可直接用 `audio_lead_seconds` / `audio_trail_seconds` 实现声画交错，叠在主声上的 B-Roll 务必 `muted=True`。

## 3. 蒙版转场与动势衔接（Mask Transitions）
- **硬切打底，蒙版定转折**：句内推进用克制硬切 + J/L-Cut；大章节转折、证据揭幕、前后对比或空间穿越时，善用 `set_mask` 几何拉帘与形变（`diagonal_wipe` / `stepped_blinds` / `iris_circle` / `inset_pill` / `polygon` 配 `to_points` 与 `mask.progress` 关键帧）、跨层 Track Matte（`shape="matte"` + `matte_clip_id`）及 `invert=True` 镂空穿镜，与硬切形成快慢反差，拒绝全片千篇一律慢速 `crossfade`。

## 4. 伴随 PiP 正确工艺（形态自由 + 几何防呆）
- **形态由画面气质决定**：全屏证据舞台需要讲者或对照画面持续陪伴时，可自由选用**圆形头肩 PiP**、**前景动态抠像破框**、**圆角伴随卡**或**干净分屏**，绝不把人物关进笨重空底小方框。
- **圆框几何防呆与活人原则**：采用圆形 PiP 时严禁对全屏视频打小圆洞——先把片段缩为**正方形 `box`**（像素宽高相等，如 `9:16` 上 `420×420` 或 `width:"39%", height:"22%"`），配 `fit="cover"` + 头肩裁切 `crop={"x":0,"y":0,"width":1,"height":0.62}`，再设 `corner_radius=500` 或 `mask={"shape":"circle","center":[0.5,0.5],"size":[1,1]}`；持续说话镜头必须用活视频（`insert_visual` / `video_slots` / 动态抠像），单帧静图仅用于定格强调。

## 5. HTML 舞台统一性与独立海报封面
- **Tailwind v4 + 全局 `@theme` 优先**：编写 `insert_program(kind="html")` 时默认优先使用离线 Tailwind CSS v4 工具类与项目 `@theme` token（`bg-bg`、`bg-surface`、`text-ink`、`text-muted`、`text-accent`、`border-line`、`font-display`、`font-sans`）统一排版与间距，仅把 inline `style` 留给逐帧动态插值；小光栅 Logo 禁硬放大超过 `1x`，白字字幕压到亮白界面须加暗底衬或避让。
- **独立海报封面 PNG**：正式交付默认经 `export_video(cover_frame=...)` 附带一张不带零散字幕的高信噪比独立封面 PNG（写入 MP4 `attached_pic` 且可单独下载，不影响 `0:00` 正常开播）。
