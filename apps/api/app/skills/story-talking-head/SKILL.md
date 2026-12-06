---
name: story-talking-head
description: Interleave a personal experience, a concrete detail and the speaker’s reflection.
license: Proprietary
metadata:
  version: "1.0.0"
  prompt_placeholder:
    en: "Keep my first reaction, then cut to the detail that changed my mind."
    zh: "保留我的第一反应，再切到让我改变看法的那个细节。"
---

叙述交代发生了什么，议论让观众知道它为何重要。选一处讲者改变判断的原话，把前后的经历留得足够具体。

可以先听一句反应再揭示物件，也可以让手部特写先出现，声音从上一镜延续。inspect_source_frames 能核对手势和物件是否对应；词轴帮助在回忆与点评之间找到落点。需要氛围过渡时，可用 generate_video 补一段环境运镜（扣费确认由系统全局设置自动处理）；亲历细节仍由用户实拍承载。
