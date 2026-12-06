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

优先用用户上传的音乐。用 prepare_video_materials 固定音频并读取 audio_profile，用 insert_audio(role="music") 铺满目标时间窗，利用循环、淡入淡出与人声闪避。需要选曲时先用 search_music 检索平台曲库，再在 ask_user 选项中通过 audio_ref 让用户内联试听选择，选中的 music_id 直接交给 insert_audio。

可以用步伐接车轮、甩镜接转身，或在远景停一整句。从 audio_profile.sections 选段，从 onsets 按 strength 选择整数 idx，配合已铺音轨的 audio_clip_id 批量安排切点。铺好音乐，直接取入轨回执中的 clip_id 和重拍 idx。需要细看某一乐句时，用 inspect_clip 读取该段的实测重拍。把整段镜头序列写进同一个 insert_visual.items，每项从不同的实拍源取景，相邻镜头共用 end_onset_index 和 start_onset_index；原声可提前到前一镜末尾。草稿在 Live Workbench 实时播放。正式导出前的一次多窗 preview_range 可跨越快剪与长镜之间的接缝，听留白是否有现场细节。

用户只问开场时，用已读到的镜头和重拍给建议，等用户拍板再落稿。做密集卡点初稿时，把选中的重拍换算成输出帧，相邻两帧位之差就是一个镜头的长度。先插入音乐，再按 audio_clip_id 与 onset 索引批量 insert_visual。
