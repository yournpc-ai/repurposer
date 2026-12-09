---
name: montage-and-compositing-craft
description: Cross-genre craft reference for high-density burst montage, subject-locked background cycling, freeze-frame silhouette teasers, diagonal/blinds multi-pane collages, 1–2 frame FX pulses, match cuts, and reverse speed ramps.
license: Proprietary
metadata:
  version: "1.0.0"
  visibility: internal
  capabilities:
    - insert_burst_montage
    - set_visual_fx
    - set_mask
    - extract_frame
    - extract_subject
    - set_clip_speed
    - track_motion
    - search_stickers
---

高密度剪辑之所以信息量极大却不令观众眩晕，靠的是「**视线锚点稳定 + 局部节奏爆发 + 空间分层**」的配合，而非盲目堆切点。以下技法适用于 Vlog、品牌大片、产品发布 Hook、口播高能开场与创意广告，按题材气质自由取舍与混搭：

## 1. 读清真实节奏密度再下刀
- 上下文里的音频摘要只展示宏观结构与每段 `onsets_per_sec` 密度。准备做密集卡点或爆发段时，用 `inspect_clip(audio_start_s, audio_end_s)` 无损读取该乐句的完整实测重拍；拆解高频参考片时，留意 `probe_reference_video` 返回的 `burst_windows`，按需传入局部时间窗与 `sample_fps`（最高 24fps）看清 2–4 帧微切。

## 2. 高信息密度视觉文法与原语映射
- **主体锁定 + 高频换景（Subject-Locked Background Cycling）**：视线焦点钉死在前景主体上，大脑就能轻松消化 1 秒 6–10 次的背景轮换。用 `extract_subject` 提取人物动态前景或单帧静态前景（`at_seconds`）置于上层，底层用 `insert_burst_montage`（`pacing_mode="frames"` 如 2–4 帧步进，或 `"sub_beat"` / `"onsets"`）在框内或满屏高速轮切素材，可搭配 `strobe_every` + `strobe_fx` 打出节奏脉冲。
- **定格剪影预告（Freeze-Frame Silhouette Teaser）**：在动作爆发或场景切入前 3–6 帧，先在当前画面叠一个纯色人物剪影预告落位，重拍一响无缝切换为实体动作。用 `extract_subject(at_seconds=..., output_style="silhouette", silhouette_color="#FFFFFF")` 一步生成透明剪影 PNG，再放至切点前几帧；需要普通定格静帧时直接用 `extract_frame`。
- **多宫格累加拼贴与形态切换**：用 `set_mask` 组合 `polygon`（支持 `to_points` 随 `mask.progress` 逐点形变）、`stepped_blinds`（百叶窗条带）、`diagonal_wipe`（对角斜切）、`iris_circle` 与 `inset_pill`，配合 `insert_shape(shape="path")` 勾勒醒目分割边框，按节拍逐块叠加多个时空画面，实现单帧多视角共振。
- **1–2 帧脉冲特效与色键叠层**：用 `set_visual_fx` 组合 `invert`（负片反相）、`thermal`（热成像伪彩）、`posterize`（波普色调分离）、`hue_rotate`、`fisheye`（鱼眼镜头畸变）、`mirror_tile`（万花筒镜像平铺）、`motion_blur`（径向/定向模糊）及 `chroma_key`/`luma_key`（绿/黑/白幕透明叠层）。需要 1–2 帧瞬间冲击时，可直接对片段用 `animate_object` 给 `fx.invert` / `fx.thermal` / `fx.fisheye` / `fx.posterize` 打 `hold` 关键帧脉冲，无需切碎轨道。
- **动势匹配、穿镜与倒放回弹**：同构图/同位置主体连切（路牌、门洞、动作方向衔接），用 `set_mask(invert=True)` 镂空门洞或屏幕中心配合推镜穿场；用 `set_clip_speed(reverse=True)` 或非单调自定义 `curve` 做倒放与正反回弹。
- **通用非人像抠物、3D 四角透视贴屏与本地运动跟踪**：`extract_subject(subject_mode="object")` 可直接把产品硬件、咖啡杯、建筑物件、纸面拼贴主体一键抠透明（配 `outline_px` + `tight_crop=true` 即成质感白边贴纸）；`insert_visual` / `update_visual` 传 `corner_pin=[[tl],[tr],[br],[bl]]` 或 `animate_object` 驱动 `transform.corner_tl/tr/br/bl` 可把 UI/海报/画面以真 3D 透视贴进倾斜手机屏、笔记本或桌面文档；实拍镜头有运动时，用本地零积分 `track_motion(mode="point"|"planar")` 提取关键帧直接喂给 `animate_object`，让标签跟紧移动主体、贴屏跟紧手持设备。
- **独立创意贴纸（与 UI 图标分家）**：需要手绘涂鸦或插画贴纸氛围时（如 Vlog、手账、趣味反应），用 `search_stickers` 看接触表挑图并导入透明 PNG（可选白边 `outline_px`），勿拿 `insert_shape` 的 UI 线框图标硬充创意贴纸；极简商务/硬核访谈等不适合卡通贴纸的题材保持克制。

快慢反差始终是张力核心：爆发脉冲前后留出呼吸长镜或干净落定画面，让节奏有起有落。
