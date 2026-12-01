---
name: text-animation
description: Animate editable type against measured word or music timing with variable weights, masks and path strokes.
license: Proprietary
metadata:
  version: "1.0.0"
  author: repurposer
  tags: [kinetic-typography, beat-led, editable-text]
---

先分清哪几个字承载转折，哪一行需要读完。有参考片时用 `probe_reference_video` 看字重变化与停读时间。用一轮 1–3 个拍板点确定原文、语气或节奏，将不可改的措辞、断句和入拍写入 `freeze_director_ledger` 的总账本。Style System v2 的 Auto 从文本气质定字族，Add style 记录指定字体及真实支持的可变轴范围。纯文字可以独立成片，需要实景衬底时再检索并固定许可清楚的 CC0 B-roll。

**让文字能改，也能读。** 用 `insert_text` 排原生文字轨上的正文和字幕，留给 `edit_text` 逐句精修，音乐、旁白、声音提示各占其轨。带声音的词用 `inspect_clip(include_word_timings=true)` 读取 Word Ruler，音节起点显字，词尾收笔。无旁白则用音乐重拍和乐句留白。Zero-Voice Hook 可以只给一行，留出读完的拍长。连读的上下两句可用 J/L-Cut 让声音跨画面，字幕在实际词边界换行。

**用字面变化表达语义。** 先固定基线和整数像素位置，用字重 `wght` 逐步压实观点，用 `letter_spacing_px` 和 `line_height` 给长句留空间。强调词可以静止在原位，由 `clip-path` 揭露字面。确需描写字形时把 SVG 的描边行程落在实际词窗，正文仍可单独选中。将不同字号放在同一画幅检查最小字。四总线以 music 或 voice 为主，sfx 只轻点句子的重音，foley 在有对应动作时进场。

用 `preview_range` 看片头、最长句和落版，再用 `compare_video_frames`（cmp）对已交付版本的同一词尾核对基线、行距和裁边。收口给一句看片后的选择，例如「末句的『此刻』已经停在鼓点上。回『让此刻再停一拍』或『用现在的停顿』。」
