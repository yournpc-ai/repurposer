# 作品中的声音 · 统一音频架构

声音可以来自用户素材、曲库、录制或合成。全链路采用统一的资源模型、黄金 7 字段 `AudioObject`、确定性四总线 v2 混音与双轨音频 QA（Track A 确定性体检 + Track B 可选原生听感审片）。作品模型和唯一写口见 [Video Project](VIDEO_PROJECT.md)。

## 统一音频资源模型与现役来源

| 角色（`role`） | 来源与检索 | 入轨与核心能力 |
|---|---|---|
| `dialogue` | 先用 `search_voices` 检索永久音色库（经独立 `input_kind="voice"` 的 `ask_user` 项附 `audio_ref={kind:"voice", id}`，直连 TOS 播放波形试听），再用 `generate_voice` 经 MediaJob 调用 MiniMax T2A（默认 **`speech-2.8-turbo`** \$60/百万字，可在 Composer `ModelPicker` 切换 **`speech-2.8-hd`** \$100/百万字），输出固定音频、实测 BS.1770-4 `acoustics.lufs` 与连续词轴对齐 | `insert_audio(role="dialogue", narration_alignment_id=...)`（可省略 `source_id`，自动反查音频快照）；全片词轴字幕统一用 `set_subtitles` 自动跨全部对话轨对齐生成 |
| `music` | 优先 `search_music`（支持 `voice_friendly` / `texture_family` 筛选），导演需**客观批判默认曲库**：合拍则放入独立 `input_kind="music"` 的 `ask_user` 波形试听项（直连 TOS、`start_seconds` 精华段秒响 + 48 柱波形）并附「定制原创配乐」/「无配乐」选项；不够贴合则直说不足并推荐 `generate_music` 原创配乐（当前 `music_generation_provider="programmatic"` 默认零积分纯代码合成，待接入专用音乐 API 后可一键切换，生成后自动入库跨片复用） | `insert_audio(role="music")` 支持 `start_section` / `align_section_at` 对齐乐段、单片段 `loop=true` 无缝循环、淡入淡出与四总线动态分频侧链闪避；`gain_db=0` 即为已校准平衡基准，已移除常规 `duck_windows` |
| `ambience` | `@rookie/sound-engine` v3 长环境/铺底配方（`durationMs` 最高 `60000`、`loopable: true`）或 CC0 长环境实录，统一经 `search_sfx_library` 检索 | `insert_audio(role="ambience")` 或 `insert_sfx`，单片段 `loop=true` 平滑铺底，自动归入低干扰环境总线 |
| `foley` / `effect` | **统一音效池**：85 个 `@rookie/sound-engine` v3 确定性 DSP 配方（含 5 个长环境/riser 铺底）+ 36 条启动自动入库的 CC0 实录 Foley（`apps/api/assets/sfx/manifest.json`） | `search_sfx_library` 先为整片挑选 3–6 个质感统一的调色板，再经 `insert_sfx` 批量落轨；传 `at_seconds` 自动按 `sync_cue`（`onset` / `energy_peak` / `end_peak`）对齐起音或实测峰值，兼容 `edit_audio_clip` 单实例精修 |

## 黄金 7 字段 `AudioObject`

除基础 `source` / `range` / `fade_in_seconds` / `fade_out_seconds` 外，音频片段统一暴露 7 个正交创作字段：

1. `gain_db`：相对四总线自动校准基准的创意微调（默认 `0.0 dB`，无需手动扣 `-14.5 dB`）；
2. `muted`：无损单片段静音开关；
3. `loop`：单片段 O(1) 三角淡入淡出无缝循环（替代多段碎切复制），适配 `music` 与 `ambience`；
4. `pan`：立体声声像定位（`-1.0 .. 1.0`，并支持 `audio.pan` 关键帧/弹簧/摇晃动态声像扫动）；
5. `pitch_semitones`：音高微调（复用同一 Foley/SFX 做出自然轻重变化）；
6. `tone`：预设音色塑造（`muffled` / `telephone` / `warm` / `crisp`）；
7. `duck_mode`：总线避让策略控制（常规旁白避让由四总线动态分频侧链自动完成，已移除繁琐的常规 `duck_windows`）。

## 四总线 v2 确定性 Gain Staging 与混音

渲染器 `apps/render/src/four-bus.ts`（`engine_version="rookie-four-bus-v2"`）与浏览器实时预听 `apps/web/src/lib/fourBusWebAudio.ts` 共用同一套四总线 v2 参数：

- **统一确定性增益基准（Gain Staging）**：所有音源（含 `generate_voice` 旁白、`generate_music` 原创配乐、曲库音乐与 SFX/Foley）落盘即经 `measure_audio_acoustics()` 写入实测 BS.1770-4 `lufs` / `active_db_35ms`，渲染端按各音源实测响度自动校准到各自总线基准电平，模型默认写 `gain_db=0` 即可获得 `-16.0 LUFS` 人声清晰、背景托底、音效不炸耳的开箱混音。
- **动态分频人声挖槽侧链（Multiband Vocal-Pocket Sidechain）**：`music` 总线经 Linkwitz-Riley 二阶 `acrossover=split=350 3200:order=2nd` 分频，在人声活跃时重点动态闪避中频人声主窗（`350–3200 Hz`），同时保留低频脉动与空气感，并在气口平滑回弹；`ambience` 归入 `foley` 总线温柔避让。
- **客观掩蔽与健康度测量（`measureFourBuses`）**：输出分窗能量、严格掩蔽阈值（`-14/-10 LU`）、`midband_clash_lu`、`loudness_arc_10`、`max_silence_gap_s`、`abrupt_ending` 与 `health` 指标供预览与审片消费。

## 共享纯 TS 分层音效引擎（`@rookie/sound-engine` v3）

- **前后端同构**：纯 TypeScript 数学合成（零浏览器/Headless Chrome 依赖），输出 48 kHz 立体声 PCM16 WAV；TS 与 Python（`apps/api/app/editing/catalog.py`、`apps/api/app/catalog/sound_engine_catalog.json`）通过单次 Node 子进程校验目录与 `canonicalSoundSpecJson` 逐字节一致。
- **85 个内置配方**：涵盖交互、影视转场与 5 个可循环长环境/riser 铺底。
- **长声音与自由合成图**：`normalize_custom_sound_graph` 与 `generate_sfx` / `insert_sfx` 均支持 `durationMs`（`25..60000`）、长包络/modal 衰减（`60000ms`）、`tailFadeMs`（`1..5000`）与 `loopable: boolean`。
- **8 维调音 `SoundTune`**：`pitch_st`、`tone_pct`、`length_scale`、`space_pct`、`punch_pct`、`variation_pct`、`volume_db`、`peak_ratio`（`0..0.92`，将峰值能量重塑到指定时长比例）。
- **结构化声学特征**：快照自动写入 `duration_ms`、`peak_offset_ms`、`peak_dbfs`、`rms_dbfs`、`lufs`、`active_db_35ms`、`tail_ms`、`bright_ratio`、`sync_cue` 与 `energy`。

## 双轨音频 QA（Track A + Track B）

### Track A：确定性体检（`apps/api/app/tools/video/preview.py`）

- **峰值修正音画同步 `_av_sync_deltas(spec, source_metas)`**：对 `effect` / `sfx` / `foley` 音轨使用 `start_frame / fps + peak_offset_ms / 1000` 计算真实峰值时刻再与画面切点比对。
- **`audio_health` 诊断指标**：
  - 分类计数：`dialogue_count`、`music_count`、`ambience_count`、`foley_count`、`sfx_count`；
  - 密度与克制度：`sfx_per_10s`、`sfx_oversaturated`（有旁白且时长 `≥ 10s` 时每 10s 超过 `2.5` 个）；
  - 高频疲劳：`high_freq_ui_ratio`、`max_consecutive_high_freq_ui`、`high_freq_ui_overload`（`bright_ratio ≥ 0.45` 或 `select`/`notify`/`pop`/`callout` 占比超 `35%` 或连续 `≥ 3` 次）；
  - 音色真实度：`synthetic_ratio`、`all_synthetic_palette`（`≥ 8` 个合成 SFX 且 `0` 个实录 Foley）；
  - 拥挤与错位：`sfx_cluster_collisions`（非打字音效峰值间距 `< 0.30s`）、`sfx_peak_misaligned`（`peak_offset_ms ≥ 200ms` 的起势音效贴着切点起播导致峰值晚于切点 `≥ 200ms`）；
  - 汇总 `warnings` 列表直接注入 `composition_diagnostics` 与独立审片 `deterministic_checks.audio_health`。

### Track B：原生听感审片（`apps/api/app/tools/video/review.py`）

- **`audio_available_to_model` 真实能力绑定**：依据 `attach_video`、音轨解码状态与客户端 `capabilities.understands_video_audio` 动态计算，消除硬编码 `False`。
- **可选主审视频模型切换**：通过 `review_video_provider`（`"bai"` / `"gemini"` / `"minimax"`）选择是否由具备原生视听能力的模型（如经 `b.ai` 路由的 `gemini-4-neon` 或直连 `gemini-2.5-pro`）直审成片。
- **可选并行轻量音频 Critic**：当主审模型不具备原生听觉且配置 `review_audio_provider="bai"|"gemini"` 时，后台通过 `ffmpeg` 抽取 64 kbps 立体声 M4A 与主审并行运行 `run_audio_critic`，失败自动降级不阻塞审片，结果以 `channel="audio"` 合并进审片报告。
- **审片口径**：`severe_voice_masking` 归为 `correctness` 硬伤；`sfx_oversaturated`、`high_freq_ui_overload`、`all_synthetic_palette`、`sfx_peak_misaligned` 归为 `aesthetic_suggestion`（`upgrade`）；未实际听音的主审模型仍严格受幻觉防护约束，不得推断主观听感。

## 策展曲库、CC0 Foley 与版权边界

- `CURATED_MUSIC_CATALOG` 规划 16 首纯器乐旗舰曲库，`seed_default_music` 启动时仅做对象存储对账与分析，不调用付费生成 API。
- 36 条 CC0 实录 Foley（`apps/api/assets/sfx/manifest.json`）在启动对账时自动入库（`engine_kind="sample"`，`origin.kind="library_sfx"`），与 85 条 DSP 配方共同组成统一检索池。
- 平台策展曲与用户/项目生成音频沿用原有租户隔离与删除保护；`Output.render_spec` 与 `SourceSnapshot` 按内容摘要独立固定音频字节，保证历史版本回放与重放一致。
- 参考外部交互与声音设计仅作概念借鉴，严禁复制第三方受限音源或预设。
