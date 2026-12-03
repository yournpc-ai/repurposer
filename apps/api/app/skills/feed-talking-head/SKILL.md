---
name: feed-talking-head
description: Open on a payoff and cut repetitions around the speaker’s breath.
license: Proprietary
metadata:
  version: "1.0.0"
  prompt_placeholder:
    en: "Open with my strongest line and highlight the payoff in captions."
    zh: "用最抓人的一句开场，把重点剪紧，给关键词加花字。"
---

信息流里的第一句要让人知道听下去有什么收获。回听两次重说，选语气最像讲者、上下文仍然成立的一次。

开场可以用一句反问配近景，也可以先看操作结果再切回说话的人。用词轴找到否定词和数字，用 audio_profile 的 valleys 找两次表达之间的换气处，跨切口听一次辅音和尾音。转折词适合用可编辑 spans 加重；想让字从肩后经过时，可用 extract_subject 取透明人像，按原声时点把字夹在两层画面之间。
