# 作品中的声音 · 统一音频与 AI 原生 DAW 架构

> **设计北极星（见 [产品架构北极星](ARCHITECTURE_NORTH_STAR.md)）**：重新审核 **AE / PR / FCP / DaVinci（Fairlight）** 里真正决定成片上限的那 20% 音频能力，打造 **AI 时代的剪映**——与上代剪映“给人手点滑块做减法”不同，Rookie **把 LLM 算不准、调不好、容易忘的物理与声学脏活（响度校准、中频避让、对数淡化、循环相位锁定、50ms 词轴强对齐、4090 显存互斥与队列调度）全沉进 L1 默认行为，只把纯表达「故事 × 情绪」的高语义动词与少量正交曲线留给导演**。

声音可以来自用户素材、策展曲库、录制、AI 扩散分轨原创配乐或确定性 DSP/实录音效库。全链路采用统一的资源模型、**正交 `AudioObject`**、**「干净扩散 → 0.35s 4-Stem 分轨 → 0ms 确定性推子编排」AI 原生 DAW 管线**、确定性四总线 v2 混音（含采样级 `vacuum_windows` 听觉真空、零相位偏移无缝循环与独立等响度对数淡入淡出）与双轨音频 QA（Track A 确定性体检 + Track B 可选原生听感审片）。作品模型和唯一写口见 [Video Project](VIDEO_PROJECT.md)。

## 1. 统一音频资源模型与现役来源

| 角色（`role`） | 来源、试听交互与引擎 | 入轨与核心能力 |
|---|---|---|
| `dialogue` | 先用 `search_voices` 按**纯物理声学维度**（`gender`、`pacing`、`query` 音区/共鸣/呼吸感/清晰度，彻底无 `use_for` / `compatible_styles` 场景池，优先排序用户自有声纹、零 `use_count` 马太效应）检索永久音色库。平台标杆音色库采用**「质感 × 语种彻底正交解耦」**架构：**10 条全语种声学原型**（5 男 5 女，含全员可用的 `Sylas`，`source_kind="rookie_curated"`、`provider="rookie"`，由 `seed_default_voices` 启动对账保证多环境零漂移），每条由 1 份 8–12s 绝对中性 24kHz 无损 `reference.wav` 母带经线上同款 `Qwen3-TTS-1.7B-Base` 闭环合成多语种试听 `preview_{zh,en}.mp3`（存入 `Voice.meta["previews"]` 并附 72 柱 `waveform_peaks` 与实测时长）。写稿前将「是否配旁白 + 选哪条声线」合并为 **1 个独立 `input_kind="voice"` 的 `ask_user` 项**，挑出 2–3 条声学反差鲜明的声线（附 `audio_ref={kind:"voice", id, language?}`，服务端按本片目标语种自动注水对应语种试听音轨与 72 柱波形，全语种 100% 所听即所得；私密声纹走 1h 预签名 URL / 鉴权流）并保留「无旁白」；`QuestionDock` 自动在尾部附加同构「**用我自己的声音**」行内 5–15s 录音/上传卡经 `POST /api/v1/voices/clone` 保存私密 `scope="user"` 声纹。落轨调用 `generate_voice` 经 `MediaJob` 使用 **`qwen3-tts-1.7b`**（自托管默认，**2 积分/次**、单次封顶 ≤ 1,500 字，`x-vector` 全语种去口音复刻 + 原生 `<#0.35#>` 确定性静音拼接 + 动态 `max_new_tokens` 上限 + 50ms `Qwen3-ForcedAligner-0.6B` 词轴直落 `READY` `NarrationAlignment` + 后台自动换 seed 防乱停顿重抽 0 额外费用；仅裸 MiniMax stock 音色或显式非中性 `emotion` 回落 MiniMax，报价与执行完全一致）。可在 Composer `ModelPicker` 切换 MiniMax **`speech-2.8-turbo`**（\$60/百万字）/ **`speech-2.8-hd`**（\$100/百万字）；Chat Composer 麦克风听写走 `POST /api/v1/voices/transcribe`（CPU `Faster Whisper`，0 积分、≤ 10 MB、`Semaphore(2)`） | `insert_audio(role="dialogue", narration_alignment_id=...)`（可省略 `source_id`，自动反查音频快照）；全片词轴字幕统一用 `set_subtitles` 写入唯一 `SubtitleTrack` 自动跨全部对话轨对齐 |
| `music` | 优先 `search_music`（**16 首全量预分 4-Stem 的 `ACE-Step 1.5` 平台标杆纯器乐** + 用户自有曲目，8 首 `voice_friendly=true` + 8 首 `voice_friendly=false`，每首 65–80s、`-15.0 ± 1.0 LUFS` 统一母带、BeatGrid v2 精确校验、实测能量 `sections` 与精华段起播点、开箱 `stems=ready`，按纯声学维度 `query` / `voice_friendly` / `energy` / `texture_family` / `bpm_min..bpm_max` 检索，零视觉风格标签）。写稿前按需开 1 个独立 `input_kind="music"` 的 `ask_user` 项，挑出 2–3 首不同质感的现成试听曲，并平等保留「定制原创配乐（`ACE-Step 1.5` 按分幕情绪创作 + 4-Stem，9 积分/首）」与「无配乐 · 纯人声与拟音」（真人口播默认置顶推荐无 BGM）。原创配乐走 **`generate_music`**（默认 **`ace-step-1.5`**，**9 积分/首**，自动持久化 4-stem 分轨；可在 Composer `ModelPicker` 切换 **`minimal-underscore-v3`** 0 积分程序化铺底） | `insert_audio(role="music")` 支持 `start_section` / `align_section_at`（兼容 `start_seconds`/`start_s` 与 `name`/`label`/`role`）、单片段 `loop=true` 零偏移无缝循环、独立等响度淡入淡出、**`vacuum_windows`** 0ms 听觉真空与四总线动态分频侧链闪避；任意平台曲或原创曲可随时经 **`arrange_music`**（0 积分、~0.2s，平台曲零等待直接读预分 4-Stem）按幕抽鼓/推高潮/留白并支持 `clip_id` 原地热替换；`load_audio_profiles` 支持跨桶自动反查 `Music`/`SourceSnapshot` 并按需补算缺失 profile |
| `ambience` | `@rookie/sound-engine` v3 长环境/铺底配方（`durationMs` 最高 `60000`、`loopable: true`）或 CC0 长环境实录，统一经 `search_sfx_library` 检索 | `insert_audio(role="ambience")` 或 `insert_sfx`，单片段 `loop=true` 平滑铺底，自动归入低干扰环境总线 |
| `foley` / `effect` | **统一音效池**：36 条启动自动入库的 CC0 实录 Foley（`apps/api/assets/sfx/manifest.json`）+ 85 个 `@rookie/sound-engine` v3 确定性 DSP 预设 | `search_sfx_library` 先为整片挑选 3–6 个质感统一的调色板（不向 LLM 倾倒 `params_schema` / `tune_schema`），再经 `insert_sfx` 原声批量落轨；传 `at_seconds` 自动按 `sync_cue` 对齐起音或峰值。LLM 侧隐藏盲调旋钮（详见 §5），人类用户在 Studio `SoundLab` 可用 7 根安全护栏滑块微调 |

> **真人口播纯人声优先**：默认允许全程干净无 BGM，或仅在开场定调、情绪转折、收束留白处由 `DirectorLedger.rhythm_axis` 与情绪弧线驱动 BGM/SFX 的进出、呼吸、`vacuum_windows` 断拍与侧链闪避，绝不机械全程铺底乐或胡乱堆叠 whoosh。

## 2. AI 原生可控配乐、语音 2.0 与单卡 4090 并发调度

为同时实现**录音棚级真实器乐/去口音双语人声**与**单卡 RTX 4090（24 GB）在多会话并发下的零 OOM、零超时、0ms 导演级控制**，Rookie 采用以下架构：

```
LLM Director (generate_voice / generate_music / arrange_music)
  │  MediaJob 持久化队列（Postgres 零新表：单卡 4090 共享 1 个 GPU 执行位 + 无状态同类连跑亲和 max=4）
  │  实时向工具卡片推送 queue_position / queue_ahead / estimated_wait_seconds
  ▼
[L1 GPU Sidecars on sabma]（Docker 内网零宿主机端口，共享命名卷 rookie_gpu_lock + 300s 空闲卸载）
  ├── services/music-gen (http://music-gen:8001, mem_limit 10g, expandable_segments=True)
  │     ├── studio_auto (唯一扩散路径): ACE-Step 1.5 SFT (40 steps, CFG=7.0) + acestep-5Hz-lm-1.7B
  │     └── torchaudio HDEMUCS_HIGH_MUSDB_PLUS (~0.35s) → drums / bass / other / vocals（跑完退回 CPU）
  └── services/voice-gen (http://voice-gen:8002, mem_limit 8g, expandable_segments=True)
        ├── Qwen3-TTS-12Hz-1.7B-Base (x_vector_only, SDPA, 动态 max_new_tokens, 原生 <#pause#> 拼接)
        └── Qwen3-ForcedAligner-0.6B (~50ms 词轴 + 自动防乱停顿重抽)
  │  智能显存水位互逐：加载前检查 mem_get_info()，余量够装（voice >=9GB / music >=14GB）时 0 秒双常驻，
  │  仅余量吃紧时经 POST /v1/unload?peer=1 互逐对端；每次推理结束立刻 empty_cache() 释放碎片
  ▼
[L1 Deterministic Stem DAW & Alignment]
  ├── apps/api/app/tools/music/stems.py：4-stem 存 Music.meta["stems"]（平台曲 `music/{id}/stems/`，私曲 `{uid}/library/`），
  │     按幕 acts[] 逐轨推子 + 超长循环无缝平铺 + 256k MP3 单份落盘 + BS.1770-4 lufs 实测
  └── apps/api/app/tools/video/alignment_store.py：ForcedAligner 词轴直落 READY NarrationAlignment（绕开 CPU Whisper）
```

### 实证反模式红线（严禁触碰）
- **严禁将裸正弦波/白模经 `cover_noise_strength > 0` 混入扩散潜空间**：会导致「半合成半写实」声学恐怖谷；当前已彻底收敛至纯净文本扩散 `studio_auto`（已删除空壳 `harmony_cover` 与 `MusicActSpec.chords`），一切逐幕减法、抽鼓由后段 4-Stem 推子完成，所有听觉真空统一收归时间轴 `AudioObject.vacuum_windows` 非破坏性渲染。
- **严禁在 `SFT` 模式下使用高 CFG Cover（`CFG=7.0`）**：会导致失真发爆。

### LLM 音乐创作工具面
- **`generate_music`**：走异步 `MediaJob`（默认 `ace-step-1.5` **9 积分/首**，单次封顶 ≤ 90s；可在 Composer `ModelPicker` 切换 `minimal-underscore-v3` **0 积分**；模型选择器按真实出处显示 `Qwen`、`OpenAI Whisper`、`ACE-Step` 与 `Rookie` 独立品牌徽标）。支持 `prompt` / `bpm` / `keyscale` / `duration_seconds` / 按幕 `acts[]` / `seed`；4 轨 stem 永久缓存于 `Music.meta["stems"]`，后续跨片零积分复用。
- **`arrange_music`**（**0 积分**，~0.2s）：对任意生成曲或策展曲执行按幕 4-stem 重编（未分轨曲目首次自动静默走 `POST /api/v1/music/separate` 懒分轨并永久缓存至共享前缀 `music/{music_id}/stems/`）。传 `clip_id` 原地热替换时间线音乐片段时：按时间轴秒对齐全长（超长循环自动 150ms 余弦无缝平铺后再逐幕推子雕塑，链式重编锁定原 `source_start_s` 零漂移，保留 `beat_grid` 与 BPM，默认 `fade_out_seconds=0` 避免与时间线淡出双重叠加）。
- **`insert_audio` / `edit_audio_clip`**：唯一拥有 **`vacuum_windows[]`**（局部预览 `project_video_scrub` 与时间轴切片/移动/波纹/变速自动平移与裁剪坐标）以及独立于 `audio.gain` 的等响度对数 **`fade_in_seconds` / `fade_out_seconds`**（`afade qsin / iqsin` 与关键帧曲线相乘不覆盖）。

### 生产真实计费端点、Cloudflare 524 免疫与本地回落（零特殊后门）
- **生产真实计费端点**（常规登录态或 `rookie_...` 个人 API Key 鉴权，原子 `hold_media`/`settle_media`，取消/断连 via `finally + asyncio.shield` 兜底释放预占，余额不足返回结构化 `402`）：
  - `POST /api/v1/music/render`（**9 积分/首**，≤ 90s）与 `POST /api/v1/voices/render`（**2 积分/次**，≤ 1,500 字）：支持 `Accept: application/x-ndjson` **每 12 秒流式心跳保活**（0ms 吐 `started`，结束原子结算并吐 `done`），彻底免疫 Cloudflare Tunnel 100s HTTP 524 网关超时；普通 `Accept: application/json` 保持向后兼容。
  - `POST /api/v1/music/separate`（**0 积分**，≤ 15 MB）、`POST /api/v1/voices/clone`（**0 积分**，3–25s 录音/上传）、`POST /api/v1/voices/transcribe`（**0 积分**，≤ 10 MB，`Semaphore(2)`）。
- **本地无 GPU 自动回落**（`apps/api/app/providers/{music_gen,voice_gen}.py`）：先探活本地 `MUSIC_GEN_LOCAL_URL` / `VOICE_GEN_LOCAL_URL` 的 `/health`；本地无 GPU 时自动携带 `ROOKIE_PROD_API_KEY` 携带 NDJSON 头直调生产真实计费接口；若远端仍返回旧版 524/504 且旁白超过 160 字，`voice_gen.py` 自动按 `<#pause#>` / 句号切分为 ≤ 175 字短段顺序合成并无缝拼接 MP3 与平移词轴。两者均未配置时配乐降级 `minimal-underscore-v3`（0 积分）、旁白降级 MiniMax。

## 3. 8 个正交创作字段 `AudioObject`

除基础 `source` / `range` 与独立解耦的等响度 **`fade_in_seconds` / `fade_out_seconds`** 外，音频片段统一暴露 8 个正交创作字段：

1. `gain_db`：相对四总线自动校准基准的创意微调（默认 `0.0 dB`，无需手动扣 `-14.5 dB`）；
2. `muted`：无损单片段静音开关；
3. `loop`：单片段零相位偏移无缝循环（保留曲头 0ms 首拍，接缝采用 150ms 等功率 `qsin` 交叉淡化），适配 `music` 与 `ambience`；
4. `pan`：立体声声像定位（`-1.0 .. 1.0`，支持 `animate_object(property="audio.pan")` 关键帧/弹簧/摇晃动态声像扫动）；
5. `pitch_semitones`：音高微调（`insert_sfx` 面向 LLM 安全收窄至 `[-4, +4]` 半音防连击机械感与电子变味）；
6. `tone`：预设音色塑造（`muffled` / `telephone` / `warm` / `crisp`）；
7. `duck_mode`：总线避让策略控制（常规旁白避让由四总线动态分频侧链自动完成，已移除繁琐的常规 `duck_windows`）；
8. **`vacuum_windows`**（`<= 16` 段）：关键转折前 0.15–0.35s 的 0ms 精确听觉真空窗，每段含 `start_s`、`end_s`、`mode`（`"hard_stop_keep_tail"` 骤停留暖感房混尾音 / `"full_vacuum"` 彻底死寂 / `"lpf_dive"` 低通水下沉底）与可选 `tail_ms`（`40..1200`）。

## 4. 四总线 v2 确定性 Gain Staging 与混音

渲染器 `apps/render/src/four-bus.ts`（`engine_version="rookie-four-bus-v2"`）与浏览器实时预听 `apps/web/src/lib/fourBusWebAudio.ts` 共用同一套四总线 v2 参数：

- **统一确定性增益基准（Gain Staging）**：所有音源落盘即经 `measure_audio_acoustics()` 写入实测 BS.1770-4 `lufs` / `active_db_35ms`，渲染端按各音源实测响度自动校准到各自总线基准电平，模型默认写 `gain_db=0` 即可获得 `-16.0 LUFS`（解码 AAC 复核真峰值 ≤ `-1.5 dBTP`）开箱混音。
- **动态分频人声挖槽侧链（Multiband Vocal-Pocket Sidechain）**：`music` 总线经 Linkwitz-Riley 二阶 `acrossover=split=350 3200:order=2nd` 分频，在人声活跃时重点动态闪避中频人声主窗（`350–3200 Hz`），同时保留低频脉动与空气感，并在气口平滑回弹；`ambience` 归入 `foley` 总线温柔避让。
- **零相位偏移无缝循环 + 独立等响度淡化**：`four-bus.ts` 循环保留 `[0..150ms]` 原位起播（0ms 首拍偏移），循环接缝采用等功率 `qsin` 交叉淡化并与 `video_spec._compile_rhythm` 步长对齐；`AudioObject.fade_in_seconds` / `fade_out_seconds` 经 `afade qsin / iqsin` 对数曲线独立渲染（WebAudio 侧独立 `fadeIn`/`fadeOut` `GainNode`），与 `animate_object(audio.gain / audio.pan)` 曲线相乘不互相覆盖。
- **采样级 `vacuum_windows` 离线与实时一致**：FFmpeg 离线混音与 WebAudio 实时预听同步解析 `vacuum_windows`，局部预览与时间轴切片/移动/波纹/变速自动平移与裁剪坐标，并完整纳入 `computeAudioDigest` 音频缓存键。
- **客观掩蔽与健康度测量（`measureFourBuses`）**：输出分窗能量、严格掩蔽阈值（`-14/-10 LU`）、`bus_snr`、`midband_clash_lu`、`vacuum_windows_measured`、`loudness_arc_10`、`loudness_dynamic_range_lu`、`max_silence_gap_s`、`abrupt_ending` 与 `health` 指标供预览、审片与 Turn Trace 消费。

## 5. 共享纯 TS 分层音效引擎（`@rookie/sound-engine` v3）与防电子怪声护栏

- **前后端同构**：纯 TypeScript 数学合成（零浏览器/Headless Chrome 依赖），输出 48 kHz 立体声 PCM16 WAV；TS 与 Python（`apps/api/app/editing/catalog.py`、`apps/api/app/catalog/sound_engine_catalog.json`）通过单次 Node 子进程校验目录与 `canonicalSoundSpecJson` 逐字节一致；共含 **85 个内置配方** + **36 条 CC0 实录 Foley**。
- **人机分层防电子怪声护栏（AI 剪映原则落地）**：
  - **LLM 侧（`insert_sfx` + `search_sfx_library`）**：因 LLM 调参时听不到真实输出波形，通过 `SkipJsonSchema` 对 LLM 隐藏 `graph`、`params`、`tune`、`seed`、`base_clip_id`、`label`（保留 Python 校验以兼容用户从 SoundLab 显式引用的参数），`search_sfx_library` 亦不再向 LLM 倾倒 `params_schema` 与 `tune_schema`；LLM 仅保留安全混音微调（`pitch_semitones ∈ [-4, 4]`、`gain_db`、`pan`、`tone` 及仅限连续推升/环境音的 `target_duration_ms`），优先原声直用实录 Foley 与干净预设。
  - **人类 Studio 面板（`SoundLabPanel.tsx`）与 DSP 算法（`packages/sound-engine/src/tune.ts`）**：面板剔除内部工程对齐轴 `peak_ratio`，仅展示 **7 根带安全护栏的音乐滑块**（`pitch_st ±4st`、`tone_pct ±50%`、短瞬态 `<250ms` 时长锁定 `0.75×–1.35×`、`space_pct / punch_pct ±60%`、`variation_pct 0–50%`、`volume_db -18..+3 dB`）；`applySoundTune` 移除 `punch_pct` 暗加的非线性失真 `drive`，将 `tone_pct` 滤波频移柔化至音乐级（`2**(tone/110)`）并将混响上限收敛至 `0.42`。
- **结构化声学特征**：快照自动写入 `duration_ms`、`peak_offset_ms`、`peak_dbfs`、`rms_dbfs`、`lufs`、`active_db_35ms`、`tail_ms`、`bright_ratio`、`sync_cue` 与 `energy`。

## 6. 双轨音频 QA（Track A + Track B）与双端联合 Turn Trace

### Track A：确定性体检（`apps/api/app/tools/video/preview.py`）
- **峰值修正音画同步 `_av_sync_deltas(spec, source_metas)`**：对 `effect` / `sfx` / `foley` 音轨使用 `start_frame / fps + peak_offset_ms / 1000` 计算真实峰值时刻再与画面切点比对。
- **`audio_health` 诊断指标**：含分类计数（`dialogue/music/ambience/foley/sfx/vacuum_windows` 与 `music_clips`）、密度克制（`sfx_per_10s` / `sfx_oversaturated`）、高频疲劳（`high_freq_ui_overload`）、音色真实度（`all_synthetic_palette`）、拥挤与错位（`sfx_cluster_collisions` / `sfx_peak_misaligned`），汇总 `warnings` 直接注入 `composition_diagnostics` 与独立审片 `deterministic_checks.audio_health`。

### Track B：原生听感审片（`apps/api/app/tools/video/review.py`）
- **`audio_available_to_model` 真实能力绑定**：依据 `attach_video`、音轨解码状态与客户端 `capabilities.understands_video_audio` 动态计算。
- **主审视频模型动态路由**：`video_reviewer` 默认跟随当前支持原生视频的主模型，不支持或本机 CLI 无进程内通道时自动回落至 MiniMax 视频审片模型（默认 `MiniMax-M4`）；运维可通过 `REVIEW_VIDEO_PROVIDER` 覆盖。
- **可选并行轻量音频 Critic**：当主审不具备原生听觉且配置 `REVIEW_AUDIO_PROVIDER="bai"|"gemini"` 时，后台抽取 64 kbps 立体声 MP3 与主审并行运行 `run_audio_critic`（结构化告警日志不静默吞错，`evidence_scope` 记录 `audio_critic_status` / `audio_critic_ran` / `audio_critic_findings_count`），结果以 `channel="audio"` 合并。
- **审片口径**：`severe_voice_masking` 归为 `correctness` 硬伤；`music_competing_with_voice`、`abrupt_ending`、`midband_clash_lu > -10`、`sfx_oversaturated`、`high_freq_ui_overload`、`all_synthetic_palette`、`sfx_peak_misaligned` 归为 `aesthetic_suggestion`（`upgrade`）。

### Cloud + Desktop 联合 Turn Trace 音频诊断（`apps/api/app/agents/tool_loop.py`）
- `_tool_span_debug` 统一记录 `generate_music`、`arrange_music`、`insert_audio`、`edit_audio_clip`、`insert_sfx`、`review_video`（含 `audio_critic_*`）与 `preview` 的 `audio_diagnostics`（`bus_lufs`、`bus_snr`、`midband_clash_lu`、`abrupt_ending`、`max_silence_gap_s`、`loudness_arc_10`、`loudness_dynamic_range_lu`、`masking_codes`、`vacuum_windows_measured`、`music_clips`），与 `.summary.md` 顶部的 `## Story & Emotion (Director Spine)` 共同构成画面与声音双端联查基线。

## 7. 平台标杆音色库、4-Stem 标杆曲库、CC0 Foley 与版权边界

- **平台标杆音色库（10 条全语种正交声学原型，`CURATED_VOICE_CATALOG`）**：彻底告别 `use_for` 场景池与按语种重复建库，以 5 男 5 女覆盖低醇/沉稳/温润/自然口语（含全员可用的 `Sylas`）/清亮全声学坐标；母带源自 Apache-2.0 `Qwen3-TTS-12Hz-1.7B-VoiceDesign` 与授权真人干声（8–12s 绝对中性 24kHz mono WAV），每条均经线上同款 `Qwen3-TTS-12Hz-1.7B-Base` 闭环合成 `preview_{zh,en}.mp3` 并通过双语长稿 ForcedAligner 稳定性门禁与盲听验收；`seed_default_voices` 启动对账与 `reset_db` 自动恢复保证多环境一致。
- **平台标杆 BGM 曲库（16 首全量预分 4-Stem 纯器乐，`CURATED_MUSIC_CATALOG`）**：彻底清零旧 MiniMax 曲目与空壳定义，以自托管 MIT 协议 `ACE-Step 1.5` 严选 **8 首人声友好（中频 350Hz–3.2kHz 天然留白）+ 8 首节奏驱动**共 16 首 65–80s 纯器乐（覆盖室乐钢琴、温暖电钢、好奇拨弦、原声木吉他、极简脉冲、纪录低音弦乐、宏阔氛围、当代东方留白、极简律动、清脆放克、城市胶片、真鼓乐队、响指快切、雕塑模块电音、暗场重拍与电影弦乐），入库一次性完成 HDemucs 4-Stem 预分轨（含 `vocals` 泄露拦截）、BeatGrid v2 精度校验、`-15.0 ± 1.0 LUFS` 母带响度对齐、72 柱波形与实测能量 `sections` 精华段起播点；`seed_default_music` 启动时仅做对象存储与 4-Stem 对账，不调用付费生成 API。
- **36 条 CC0 实录 Foley**（`apps/api/assets/sfx/manifest.json`）在启动对账时自动入库（`engine_kind="sample"`），与 85 条 DSP 配方共同组成统一检索池。
- **版权与隔离红线**：ACE-Step 1.5（MIT）、Qwen3-TTS / Qwen3-TTS-VoiceDesign / Qwen3-ForcedAligner（Apache-2.0）与 torchaudio HDemucs 均经商业可用开源协议核验，平台标杆音色库与曲库 100% 商用无版权灰区；严禁复制 ReactBits Sound Lab / LuminaBench 或任何第三方受限音源与预设。平台策展曲与用户/项目生成音频、私密声纹（`qwen_clone` / `minimax_clone` 严格限定 `scope="user"`，`rookie_curated` 用于平台公共标杆）沿用租户隔离与删除保护；`Output.render_spec` 与 `SourceSnapshot` 按内容摘要独立固定音频字节，保证历史版本回放与重放一致。
