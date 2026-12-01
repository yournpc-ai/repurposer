---
name: vlog-editing
description: Cut live-action places and actions by source sound, motion continuity and measured speed changes.
license: Proprietary
metadata:
  version: "1.0.0"
  author: repurposer
  tags: [vlog, live-action, j-cut, match-cut]
---

先用 `inspect_source_frames` 找可接的动作和视线，再回听原声确认现场空间。有参考片用 `probe_reference_video` 对照声音何时先入、何时让镜头停住。一轮问清 1–3 个决定方向的问题。把人物、地点、动作接点和保留的原声段写入 `freeze_director_ledger` 的总账本。Style System v2 的 Auto 跟随实拍曝光和肤色，Add style 可记录参考胶片的反差与光线。缺少交代地点的空镜时，检索并固定有许可的 CC0 B-roll，核对地点再用。

**先剪耳朵能认出的现场。** 用一次抓得住注意力的动作或声音做 Zero-Voice Hook。上个镜头未完时先听下一条街的环境声（J-Cut），人物离开画面后留半句原声（L-Cut）。有跨幕旁白时单独铺音轨，用 Word Ruler 对齐动作词。有些镜头只留下开门、踩水、杯子落桌，让画面交代发生了什么。voice、music、sfx、foley 分总线，把真实现场的近声与转场强调声分开，话音出现时让音乐退后。

**在物体移动中换地方。** 两段素材可先按动作原点、方向和景别做 Match-Cut，再决定要不要加速度。使用 Speed-Ramp 的 `source_time_curve` 时，按真实源时间保住动作落点。接口支持恒速段时可拆片分段调速。如果需要甩镜，以 `mirror_tile` 补画外边缘，方向模糊跟随主体运动。用整数像素安排双画幅，蒙版边线避开脸和地平线。

用 `preview_range` 跨 J/L-Cut 听空间，再用 `compare_video_frames`（cmp）比已交付版本在同一动作位置的边缘和肤色。根据实听结果收口，例如「推门前已经听见店里的杯声。回『多留一点街声』我就把室外声慢慢收掉。」
