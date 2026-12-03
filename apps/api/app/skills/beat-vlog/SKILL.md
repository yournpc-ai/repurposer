---
name: beat-vlog
description: Cut travel footage against musical accents while keeping the sound of the place.
license: Proprietary
metadata:
  version: "1.0.0"
  prompt_placeholder:
    en: "Cut my trip to the music, and leave room to hear the place at the reveal."
    zh: "把旅途剪到音乐节拍上，风景揭晓时留一段现场声。"
---

音乐让不同地点连成一段旅程，现场声让观众相信自己到了那里。先找乐句能量起伏，再挑动作方向、景别或色彩能接上的镜头。

可以用步伐接车轮、甩镜接转身，或在远景停一整句。从 audio_profile.sections 选段，从 onsets 的实测源秒和 strength 选一组强弱锚点，按音轨剪入点换算时间线，再批量安排切点。可让进站声先于站台画面出现。preview_range 跨越快剪与长镜之间的接缝，听留白是否有现场细节。
