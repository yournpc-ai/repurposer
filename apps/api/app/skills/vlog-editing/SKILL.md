---
name: vlog-editing
description: High-craft live-action Vlog, travel film, cafe/daily split-screen, and rhythmic match-cut editing using source frame inspection, video PiP, geometric masks, keyframe camera motion, local speed changes, film color grading, and Foley/BGM ducking.
license: Proprietary
compatibility: Repurposer create_video, inspect_source_frames, insert_visual, update_visual, set_layer_order, animate_object, set_mask, set_clip_speed, set_color_grade, editorial_grid_frame, generate_sfx, and edit_audio_clip.
metadata:
  version: "1.0.0"
  author: repurposer
  tags:
    - vlog
    - travel
    - live-action
    - color-grade
    - pip
    - mask
---

## 实拍 Vlog 与创意短片剪辑方法论

用用户上传的真实视频与照片创作富有电影感与呼吸感的实拍成片，追求胶片质感、节奏精度与空间层次，避免生硬的商业 MG 卡片堆砌。

### 1. 先看片、再下刀（禁止盲剪）
- 先用 `prepare_video_materials` 固定所有上传的视频、图片与参考资料，并对核心实拍素材调用 `inspect_source_frames`（查看构图、主体在归一化网格中的中心坐标、光线情绪与废镜头区间）。
- 若多段实拍存在明显取舍（例如保留原声 vs 纯音乐快剪、哪几段作为开场钩子、风格偏日系富士还是暖调柯达），用 2–3 句讲清你从画面里看到的亮点，再通过 `ask_user` 请用户拍板。

### 2. 前 2 秒强钩子 + 节拍主时钟
- **开场钩子（0–2.0s）**：优先用 2–4 个极速卡点闪切（每镜 0.35–0.6s）或一个强视觉隐喻镜头开场，配干净利落的叠层片名与切点音效（`swoosh_cut` / `velvet_pass`）。
- **主段落节奏（1.5–3.0s / 镜）**：紧贴音乐 BPM 重拍切镜；在情绪高点或动作瞬间用 `set_clip_speed` 插入 1–2 处局部慢动作（`0.5x`–`0.75x`，保调 `preserve_pitch=true`）或转场前快放（`1.5x`–`2.0x`），制造张弛有度的呼吸感。

### 3. 点睛空间技法（每支片精选 1–2 个，克制但出彩）
- **画中画与双屏叙事**：用 `insert_visual` 叠加第二段实拍视频或静图（如居中竖屏画中画叠在模糊/动态底片上，或 `split_left`/`split_right` 探店细节对比），配圆角（`corner_radius: 20–32`）与柔和阴影（`shadow: "soft"`）；后续随时用 `update_visual` 微调圆角、裁切或混合模式，用 `set_layer_order` 保护字幕层始终在最上。
- **几何蒙版与相似形匹配快剪**：做圆形匹配或拉帘揭示时，先按 `inspect_source_frames` 对齐主体中心到 `(0.5, 0.5)`，再组合 `set_mask(shape="circle"|"linear_wipe")` + `animate_object`（`mask.size` / `mask.progress` / `transform.scale` / `filter.motion_blur`）+ 三层切点音效。
- **瑞士动态网格实拍大片**：用户要求网格排版时，直接使用支持视频源的 `editorial_grid_frame` 原生块，按拍点传 `grid_beats_s`，保证底层模糊视频、清晰视口、3×3 红点细线与磨砂字条零漂移同步。

### 4. 电影调色与声音层次
- 先调 `search_color_grades` 挑选最契合画面的 Top 10 调色预设（旅拍清新选 `fuji_classic`，探店暖感选 `kodak_warm` / `golden_hour`，城市电影选 `cinema_teal_orange`，黑白极简选 `editorial_mono`），再用 `set_color_grade(scope="composition", ...)` 统一全片色调，单镜偏暗/过曝可用 `scope="clip"` 局部微调。
- **A-Roll 原声与 BGM 协同**：有人声或精彩环境音的镜头保留原声，用 `edit_audio_clip` 将 BGM 在对应区间平滑闪避至 `-24 ~ -26 dB`；在关键切点与画中画弹出处用 `generate_sfx` 贴少量克制轻音效（`-14 ~ -10 dB`）。
- 字幕优先简洁清爽（`cinema_clean` / `cinema_glass` / 轻巧标题），不遮挡画面主体。
