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

优先用用户上传的音乐。用 prepare_video_materials 固定音频并读取 audio_profile，以 insert_audio(role="music") 铺满目标时间窗，利用循环、淡入淡出与人声闪避。需要选曲时用 show_music_candidates 试听平台曲库，选中的 music_id 可直接交给 create_video。

可以用步伐接车轮、甩镜接转身，或在远景停一整句。从 audio_profile.sections 选段，从 onsets 的实测源秒和 strength 选一组强弱锚点，按音轨剪入点换算时间线，再批量安排切点。可让进站声先于站台画面出现。preview_range 跨越快剪与长镜之间的接缝，听留白是否有现场细节。

用户只问开场时，用已读到的镜头和重拍给建议，等用户拍板再落稿。做密集卡点初稿时，把选中的重拍换算成输出帧，相邻两帧位之差就是一个镜头的长度。整组剪辑一次写入 create_video.shots，每个镜头填写已有 snapshot_id 和源片内的起止秒；music_source_id 与 bgm_source_start_seconds 在同一次调用中对齐音乐。
