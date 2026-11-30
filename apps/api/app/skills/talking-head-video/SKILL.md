---
name: talking-head-video
description: "High-craft visual talking-head editing from real footage: tight speech cuts, subtle breathing keyframe push-ins, rounded PiP reference overlays, split-screen mask comparisons, studio color polish, and word-highlighted karaoke captions."
license: Proprietary
compatibility: Repurposer create_video, inspect_source_frames, insert_visual, update_visual, animate_object, set_mask, set_color_grade, insert_text, edit_text, and current Editor.
metadata:
  version: "2.0.0"
  author: repurposer
  tags:
    - talking-head
    - vertical-video
    - captions
    - pip
    - keyframes
---

## 视觉化口播视频的创作方法

用用户的真实 VIDEO 口播录像创作具备专业频道质感的视觉化口播成片（竖屏 9:16 或按用户指定画幅）。保留讲者主体与原声表达，用克制的镜头呼吸感、参考浮窗与高可读动态字幕显著提升完播率。

### 1. 去气口与精准选段
- 结合转写文本与 `inspect_source_frames` 检查讲者画面构图与眼神位置，剔除明显冷场、重复口误与长停顿，保持说话节奏自然利落，不剪碎完整观点。
- 画面文案严格忠实于录音和用户要求，绝不编造引语、数据或未提及的主张。

### 2. 镜头呼吸感与视觉节奏
- **轻推镜呼吸感**：在长口播段落每 4–6 秒通过 `animate_object` 给主视频做轻微且顺滑的 `transform.scale` 缓动推镜（例如 `1.0 → 1.06`，`ease_in_out`），或配合切点做克制的微景别切换，消除长时间固定机位的呆板感。
- **圆角画中画浮窗**：讲到具体案例、数据、产品界面或对比素材时，用 `insert_visual` 叠加用户上传的图片/录屏/补充视频（`pip_top_right` / 居中上方浮窗，`corner_radius: 20–28`，`shadow: "elevated"`），配合 `set_mask` 柔和拉帘入场或 `animate_object` 轻弹入，讲完利落退场；用 `set_layer_order` 确保字幕轨始终不被遮挡。
- **画面清洁度**：按需用 `set_color_grade(preset_id="clean_studio", intensity=0.55)` 提亮通透肤色与对比度（原片已很干净时保持零滤镜）。

### 3. 高可读动态字幕与声画平衡
- 优先使用 `insert_text(from_audio_clip_id=..., preset_id="karaoke_focus")` 生成逐词高亮动态字幕（或按气质选 `cinema_glass` / `editorial_callout`），将字幕拆为简洁易读短语并避开底部安全区。
- 若叠加轻背景音乐，用 `edit_audio_clip` 压低至 `-26 ~ -24 dB` 并加首尾淡入淡出，绝不盖过人声清晰度。

### 输入与边界
- 至少需要一份处理完成且可读取的真实 VIDEO 素材，或一部正在修订的已有口播作品。
- 保留原声；新增旁白、生图或付费生成须经显式授权。没有真实录像时明确说明缺少输入，不得用虚拟人或无关宣传片替代。
