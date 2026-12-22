---
name: beat-vlog
description: 旅行、城市、健身与日常实拍配乐剪辑：自由跨度涵盖胶片呼吸感日记、高能卡点拼贴与创意空间转场，依音乐段落密度调度节奏并保留现场环境声。
license: Proprietary
metadata:
  version: "1.0.0"
  visibility: public
  prompt_placeholder:
    en: "Cut my clips to the music—whether a warm film diary or a high-energy beat collage—and leave room to hear the place."
    zh: "把我的实拍剪到音乐节拍上（胶片旅拍、高能拼贴快剪或创意转场都行），留住现场的呼吸感。"
---

音乐把零散的地点与瞬间连成旅程，现场声让观众相信自己身临其境。先感受音乐的能量段落与局部密度，再结合用户素材的动作方向、色彩、景别和空间关系决定节奏张力。

## 风格光谱（按用户意图与素材自由取舍或混搭）
- **胶片旅拍 / 呼吸感叙事**：快慢反差为主，适度局部慢放（`set_clip_speed`）、画中画并置、富士/柯达影调（`set_color_grade`）与克制光学质感（`set_post_process`），在风景揭晓处留足长镜与现场声（J/L-Cut `audio_lead_seconds`/`audio_trail_seconds`）。
- **高能卡点拼贴蒙太奇**：善用高密度视觉锚点在短时间内塞满信息量——前景人物抠像锚定（`extract_subject`）+ 底层/框内 `insert_burst_montage` 高频换景（2–4 帧步进或子拍细分）、切点前几帧纯白剪影预告（`output_style="silhouette"`）、红边斜切多宫格拼贴（`set_mask` `polygon`/`stepped_blinds` + `insert_program`）、1–2 帧 `set_visual_fx`（`invert`/`thermal`/`fisheye`/`posterize`）脉冲与同位置匹配连切。
- **创意空间转场与穿梭**：用动势衔接（甩镜、转身、门洞/窗框镂空穿镜）、倒放回弹（`set_clip_speed(reverse=True)` 或自定义曲线）、色键/亮度键透明叠层（`chroma_key`/`luma_key`）与首尾呼应把不同空间缝成连续流动的旅程。

## 节奏与音频取证
- 优先使用用户上传的音乐；需要选曲时先用 `search_music` 检索，并用独立的 `ask_user` 问题项（`input_kind="music"`、`slot="music"`）附 `audio_ref: {kind: "music", id}` 试听（绝不混入普通视觉/叙事 `choice` 题）。客观评估默认曲库是否真正贴合画面气质；若不贴合，在同一 `music` 题内推荐「定制原创配乐」（说明 `generate_music` 配器/节奏方向），即使合适也建议保留该定制选项或「无配乐」选项供用户自由选择。
- 铺好音乐后，结合 `audio_profile.sections` 的 `onsets_per_sec` 密度判断哪些乐句适合长镜留白、哪些乐句适合高频爆发；需要精细踩点时，用 `inspect_clip(audio_start_s, audio_end_s)` 无损读取该段完整实测重拍，配合 `audio_clip_id` 与 `start_onset_index`/`end_onset_index`、`insert_visual` 或 `insert_burst_montage` 落轨。
- 涉及复杂拼贴、剪影预告或特效脉冲时，可按需参考 `montage-and-compositing-craft` 的原语组合方式。正式导出前用 `preview()` 核对快慢呼吸、构图重心与声画咬合。
