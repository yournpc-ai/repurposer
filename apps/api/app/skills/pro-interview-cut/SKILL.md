---
name: pro-interview-cut
description: Build a self-contained answer from an interview, with its evidence and qualifications.
license: Proprietary
metadata:
  version: "1.0.0"
  prompt_placeholder:
    en: "Cut one complete insight from this interview and keep the example that supports it."
    zh: "从访谈里剪出一个完整观点，保留支撑它的例子。"
---

访谈的可信度来自观点、理由和适用条件之间的关系。从 ASR 词轴回到原声，听清『可能』『只在』之类改变结论的词。问题本身交代前提时，让提问尾音带入回答。

可以保留有思考感的停顿，也可以用资料画面覆盖同义重说的剪口。双机位按视线接，只有单机位时，实物、数据或原话摘录也能承接。用 inspect_clip 看词窗，把引语排成独立文字层，在正式导出前的一次多窗 preview_range 中从问题末尾听到答案开头。
