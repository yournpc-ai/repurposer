---
name: kinetic-launch
description: Cut beat-led launches and UI teasers with independent music, cuts, speed changes and masks.
license: Proprietary
metadata:
  version: "1.0.0"
  author: repurposer
  tags: [product-launch, beat-led, sound-design]
---

从真实产品画面里选一个一眼就懂的变化。用 `probe_reference_video` 拆参考片的起拍、停拍与高潮，用 `search_music` 找乐句重音。方向有分叉时一轮请用户拍板 1–3 个决定，然后用 `freeze_director_ledger` 记下主节奏、产品证据和哪一拍让人看清。Style System v2 用 Auto 定色或 Add style 补对比度与运动曲线。需要现场空镜时，检索并固定有许可的 CC0 B-roll。

**把鼓点、动作和阅读拍分开剪。** Zero-Voice Hook 可让一个手势先于鼓点启动，动作完成时落第一记重拍。在观众第一次看见产品结果处留足阅读时间。声画各自占轨，短字留在原生文字轨。有旁白时用 Word Ruler 找出真实词尾，让尾音以 L-Cut 跨过下一记硬切。四总线中 music 建立速度，sfx 击中结果，foley 保留手指或实体机械的触感，voice 出现时给辅音让位。

**在速度最快处检查边缘。** 想在屏幕之间甩镜，先对齐运动方向和 Match-Cut 原点。Speed-Ramp 的 `source_time_curve` 描述输出时刻对应的源时间，速度峰与切点可分别移动。所用接口只提供恒速时，拆分速度段。用 `mirror_tile` 补足甩镜边缘，方向模糊沿运动矢量收束。以镜头中心推进时再用径向模糊。蒙版完成揭示时应能读清界面，亮暗骤变和重击不要吞掉关键字。

用 `preview_range` 跨切点看片和听声，再用 `compare_video_frames`（cmp）对已交付方案的揭示帧查黑边、对焦与可读性。收口用观众能判断的区别，例如「手指落下时界面正好亮起。回『多留一拍看结果』或『就用这个节奏』都行。」
