# 作品中的声音 · 统一音频与 AI 原生 DAW 架构

声音可以来自用户素材、策展曲库、录制、AI 扩散分轨原创配乐或确定性 DSP 合成。全链路采用统一的资源模型、**8 个正交字段 `AudioObject`**、**「干净扩散 → 0.35s 4-Stem 分轨 → 0ms 确定性推子编排」AI 原生 DAW 管线**、确定性四总线 v2 混音（含采样级 `vacuum_windows` 听觉真空）与双轨音频 QA（Track A 确定性体检 + Track B 可选原生听感审片）。作品模型和唯一写口见 [Video Project](VIDEO_PROJECT.md)。

## 1. 统一音频资源模型与现役来源

| 角色（`role`） | 来源与检索 | 入轨与核心能力 |
|---|---|---|
| `dialogue` | 先用 `search_voices` 检索永久音色库（经独立 `input_kind="voice"` 的 `ask_user` 项附 `audio_ref={kind:"voice", id}` 波形试听，并支持在选音色卡 / 音色库直接**现场录音 5–15 秒**经 `POST /api/v1/voices/clone` 保存为私密 `scope="user"` 的 `qwen_clone` 声纹）；再用 `generate_voice` 经 MediaJob 调用 **`qwen3-tts-1.7b`**（自托管默认，**2 积分/次**，`x-vector` 中英去口音复刻 + 50ms `Qwen3-ForcedAligner-0.6B` 毫秒级词轴 + 后台自动换 seed 防乱停顿重抽 0 额外费用，本地无 GPU 自动复用 `ROOKIE_PROD_API_KEY` 回落调生产 `POST /api/v1/voices/render`），或可在 Composer `ModelPicker` 切换 MiniMax **`speech-2.8-turbo`**（\$60/百万字）/ **`speech-2.8-hd`**（\$100/百万字）；Chat Composer 同步提供 AffectUI Clean 麦克风按钮（`POST /api/v1/voices/transcribe`，0 积分） | `insert_audio(role="dialogue", narration_alignment_id=...)`（可省略 `source_id`，自动反查音频快照）；全片词轴字幕统一用 `set_subtitles` 自动跨全部对话轨对齐生成 |
| `music` | 优先 `search_music`（26 首现代高质感策展曲库，支持 `voice_friendly` / `texture_family` 筛选，含段落 `sections` 元数据）；导演需**客观批判默认曲库**：合拍则放入独立 `input_kind="music"` 的 `ask_user` 波形试听项并附「定制原创配乐」/「无配乐」选项；不够贴合则直说不足并推荐 **`generate_music`** 原创纯器乐（默认 **`ace-step-1.5`**，9 积分/首，自动持久化 4-stem 分轨；可在 Composer `ModelPicker` 切换 **`minimal-underscore-v3`** 0 积分极简代码铺底） | `insert_audio(role="music")` 支持 `start_section` / `align_section_at` 对齐乐段、单片段 `loop=true` 无缝循环、淡入淡出、**`vacuum_windows`** 0ms 听觉真空与四总线动态分频侧链闪避；已有配乐或曲库歌曲可随时用 **`arrange_music`**（0 积分、0.2s）做按幕抽鼓/推高潮/留白重编并支持 `clip_id` 原地热替换；`gain_db=0` 即为已校准平衡基准 |
| `ambience` | `@rookie/sound-engine` v3 长环境/铺底配方（`durationMs` 最高 `60000`、`loopable: true`）或 CC0 长环境实录，统一经 `search_sfx_library` 检索 | `insert_audio(role="ambience")` 或 `insert_sfx`，单片段 `loop=true` 平滑铺底，自动归入低干扰环境总线 |
| `foley` / `effect` | **统一音效池**：85 个 `@rookie/sound-engine` v3 确定性 DSP 配方（含 5 个长环境/riser 铺底）+ 36 条启动自动入库的 CC0 实录 Foley（`apps/api/assets/sfx/manifest.json`） | `search_sfx_library` 先为整片挑选 3–6 个质感统一的调色板，再经 `insert_sfx` 批量落轨；传 `at_seconds` 自动按 `sync_cue`（`onset` / `energy_peak` / `end_peak`）对齐起音或实测峰值，兼容 `edit_audio_clip` 单实例精修 |

> **真人口播纯人声优先**：默认允许全程干净无 BGM，或仅在开场定调、情绪转折、收束留白处由 `DirectorLedger.rhythm_axis` 与情绪弧线驱动 BGM/SFX 的进出、呼吸、`vacuum_windows` 断拍与侧链闪避，绝不机械全程铺底乐或胡乱堆叠 whoosh。

## 2. AI 原生可控配乐与 4-Stem DAW 管线

为同时实现**录音棚级真实器乐音质**与**0ms 导演级逐幕控制**，Rookie 采用经 4 轮 RTX 4090 实证锁定的「干净扩散 → GPU 4-Stem 分轨 → 确定性推子与听觉真空」管线：

```
LLM Director (generate_music / arrange_music)
  │  prompt, bpm, keyscale, mode, duration_seconds, acts[], vacuum_windows[]
  ▼
[L1 Diffusion Sidecar] services/music-gen (RTX 4090, internal-only http://music-gen:8001)
  ├── studio_auto (默认): ACE-Step 1.5 SFT (40 steps, CFG=7.0) + acestep-5Hz-lm-1.7B
  ├── harmony_cover (可选和声锚定): ACE-Step 1.5 Turbo Cover (audio_cover_strength=0.40, cover_noise_strength=0.0)
  └── torchaudio HDEMUCS_HIGH_MUSDB_PLUS (~0.35s) → drums / bass / other / vocals
  │
  ▼  持久化 4-stem 对象键到 Music.meta["stems"]（零新增 SQL 表）
[L1 Deterministic Stem DAW] apps/api/app/tools/music/stems.py
  ├── 按幕 acts[] 逐轨推子（drums / bass / melodic，平滑 20ms 交叉过渡，支持角色预设如 sparse_intro / voice_pocket / tension_build / climax / clean_outro）
  ├── 静默压制纯器乐残余 vocals 伪影（mute_vocals=true）
  ├── 烘焙可选 vacuum_windows（hard_stop_keep_tail 带暖感房混尾音 / full_vacuum / lpf_dive）
  └── measure_audio_acoustics() 实测 BS.1770-4 lufs 写入 Music & SourceSnapshot
```

### 实证反模式红线（严禁触碰）
- **严禁将裸正弦波/白模经 `cover_noise_strength > 0` 混入扩散潜空间**：会导致「半合成半写实」声学恐怖谷；和声引导必须固定 `Turbo + audio_cover_strength=0.40 + cover_noise_strength=0.0`。
- **严禁在 `SFT` 模式下使用高 CFG Cover（`CFG=7.0`）**：会导致失真发爆；`studio_auto` 走纯净文本扩散（`SFT 40-step + 1.7B LM`），一切逐幕减法、抽鼓与听觉真空统一交给后段 4-Stem 推子与四总线确定性引擎。

### LLM 音乐创作工具面
- **`generate_music`**：走异步 `MediaJob`（默认 `ace-step-1.5` **9 积分/首**，可在 Composer `ModelPicker` 切换 `minimal-underscore-v3` **0 积分**）。除 `prompt` / `bpm` / `duration_seconds` 外，支持 `keyscale`、`mode`（`"studio_auto" | "harmony_cover"`）、`acts[]`、`vacuum_windows[]`、`seed`；生成完成后将 4 轨 stem 永久存入对象存储并记入 `Music.meta["stems"]`，后续跨片零积分复用。
- **`arrange_music`**（**0 积分**，~0.2s）：对任意已有生成曲目或策展曲库歌曲执行按幕 4-stem 重编（曲库歌曲若尚未分轨，首次调用时自动静默走 `POST /api/v1/music/separate` 懒分轨并永久缓存到 `Music.meta["stems"]`）。支持传 `clip_id` 原地热替换当前时间线上的音乐片段并原子提交新版本，无需整首重生成。
- **`insert_audio` / `edit_audio_clip`**：支持直接声明或精修 `vacuum_windows[]`，在不重渲音频文件的前提下于四总线渲染/预览期实现 0ms 精确抽空断拍。

### 生产服务拓扑与本地回落机制（无特殊内部后门）
- **`services/music-gen/`**：挂载在 `sabma` 的 Docker 内网（`http://music-gen:8001`，不暴露任何宿主机端口），通过 `services/music-gen/docker-compose.gpu.yml` 挂接持久化卷 `rookie_music_models`（缓存 `acestep-v15-sft` / `acestep-v15-turbo` / `acestep-5Hz-lm-1.7B` / `vae` / `Qwen3-Embedding-0.6B` / `HDEMUCS_HIGH_MUSDB_PLUS`）。
- **生产真实计费端点**（`apps/api/app/pipeline/routes/music.py`）：
  - `POST /api/v1/music/render`：常规登录态或 `rookie_...` 个人 API Key 鉴权，走 `hold_media` / `settle_media` 原子扣费 **9 积分/首**（`\$0.06 × 1.5 × 100`），返回主混 WAV + 4-stem 分轨。
  - `POST /api/v1/music/separate`：常规鉴权，**0 积分** GPU `HDemucs` 4-stem 分轨。
- **本地开发自动回落**（`apps/api/app/providers/music_gen.py`）：当 `MUSIC_GENERATION_PROVIDER=auto`（默认）时，先探活 `MUSIC_GEN_LOCAL_URL` 的 `/health`；本地无 GPU 时自动携带 `ROOKIE_PROD_API_KEY` 请求生产 `ROOKIE_PROD_MUSIC_URL`（如 `https://rookie.neuronworks.co.uk`），直跑生产真实鉴权与积分结算；两者均未配置时优雅降级为 `minimal-underscore-v3`（0 积分）。

## 3. 8 个正交字段 `AudioObject`

除基础 `source` / `range` / `fade_in_seconds` / `fade_out_seconds` 外，音频片段统一暴露 8 个正交创作字段：

1. `gain_db`：相对四总线自动校准基准的创意微调（默认 `0.0 dB`，无需手动扣 `-14.5 dB`）；
2. `muted`：无损单片段静音开关；
3. `loop`：单片段 O(1) 三角淡入淡出无缝循环（替代多段碎切复制），适配 `music` 与 `ambience`；
4. `pan`：立体声声像定位（`-1.0 .. 1.0`，并支持 `audio.pan` 关键帧/弹簧/摇晃动态声像扫动）；
5. `pitch_semitones`：音高微调（复用同一 Foley/SFX 做出自然轻重变化）；
6. `tone`：预设音色塑造（`muffled` / `telephone` / `warm` / `crisp`）；
7. `duck_mode`：总线避让策略控制（常规旁白避让由四总线动态分频侧链自动完成，已移除繁琐的常规 `duck_windows`）；
8. **`vacuum_windows`**（`<= 16` 段）：关键转折前 0.15–0.35s 的 0ms 精确听觉真空窗，每段含 `start_s`、`end_s`、`mode`（`"hard_stop_keep_tail"` 骤停留暖感房混尾音 / `"full_vacuum"` 彻底死寂 / `"lpf_dive"` 低通水下沉底）与可选 `tail_ms`（`40..1200`）。

## 4. 四总线 v2 确定性 Gain Staging 与混音

渲染器 `apps/render/src/four-bus.ts`（`engine_version="rookie-four-bus-v2"`）与浏览器实时预听 `apps/web/src/lib/fourBusWebAudio.ts` 共用同一套四总线 v2 参数：

- **统一确定性增益基准（Gain Staging）**：所有音源（含 `generate_voice` 旁白、`generate_music` 原创配乐、`arrange_music` 分轨成品、曲库音乐与 SFX/Foley）落盘即经 `measure_audio_acoustics()` 写入实测 BS.1770-4 `lufs` / `active_db_35ms`，渲染端按各音源实测响度自动校准到各自总线基准电平，模型默认写 `gain_db=0` 即可获得 `-16.0 LUFS` 人声清晰、背景托底、音效不炸耳的开箱混音。
- **动态分频人声挖槽侧链（Multiband Vocal-Pocket Sidechain）**：`music` 总线经 Linkwitz-Riley 二阶 `acrossover=split=350 3200:order=2nd` 分频，在人声活跃时重点动态闪避中频人声主窗（`350–3200 Hz`），同时保留低频脉动与空气感，并在气口平滑回弹；`ambience` 归入 `foley` 总线温柔避让。
- **采样级 `vacuum_windows` 离线与实时一致**：FFmpeg 离线混音与 WebAudio 实时预听同步解析 `vacuum_windows`（含 `hard_stop_keep_tail` 指数尾音衰减、`full_vacuum` 零增益静音与 `lpf_dive` 低通下潜），并完整纳入 `computeAudioDigest` 音频缓存键。
- **客观掩蔽与健康度测量（`measureFourBuses`）**：输出分窗能量、严格掩蔽阈值（`-14/-10 LU`）、`bus_snr`、`midband_clash_lu`、`vacuum_windows_measured`（每个真空窗实测跌落 dB）、`loudness_arc_10`、`max_silence_gap_s`、`abrupt_ending` 与 `health` 指标供预览、审片与 Turn Trace 消费。

## 5. 共享纯 TS 分层音效引擎（`@rookie/sound-engine` v3）

- **前后端同构**：纯 TypeScript 数学合成（零浏览器/Headless Chrome 依赖），输出 48 kHz 立体声 PCM16 WAV；TS 与 Python（`apps/api/app/editing/catalog.py`、`apps/api/app/catalog/sound_engine_catalog.json`）通过单次 Node 子进程校验目录与 `canonicalSoundSpecJson` 逐字节一致。
- **85 个内置配方**：涵盖交互、影视转场与 5 个可循环长环境/riser 铺底。
- **长声音与自由合成图**：`normalize_custom_sound_graph` 与 `generate_sfx` / `insert_sfx` 均支持 `durationMs`（`25..60000`）、长包络/modal 衰减（`60000ms`）、`tailFadeMs`（`1..5000`）与 `loopable: boolean`。
- **8 维调音 `SoundTune`**：`pitch_st`、`tone_pct`、`length_scale`、`space_pct`、`punch_pct`、`variation_pct`、`volume_db`、`peak_ratio`（`0..0.92`，将峰值能量重塑到指定时长比例）。
- **结构化声学特征**：快照自动写入 `duration_ms`、`peak_offset_ms`、`peak_dbfs`、`rms_dbfs`、`lufs`、`active_db_35ms`、`tail_ms`、`bright_ratio`、`sync_cue` 与 `energy`。

## 6. 双轨音频 QA（Track A + Track B）与双端联合 Turn Trace

### Track A：确定性体检（`apps/api/app/tools/video/preview.py`）
- **峰值修正音画同步 `_av_sync_deltas(spec, source_metas)`**：对 `effect` / `sfx` / `foley` 音轨使用 `start_frame / fps + peak_offset_ms / 1000` 计算真实峰值时刻再与画面切点比对。
- **`audio_health` 诊断指标**：
  - 分类计数：`dialogue_count`、`music_count`、`ambience_count`、`foley_count`、`sfx_count`、`vacuum_windows_count`、`music_clips`（含每段曲目 `vacuum_windows` 摘要）；
  - 密度与克制度：`sfx_per_10s`、`sfx_oversaturated`（有旁白且时长 `≥ 10s` 时每 10s 超过 `2.5` 个）；
  - 高频疲劳：`high_freq_ui_ratio`、`max_consecutive_high_freq_ui`、`high_freq_ui_overload`（`bright_ratio ≥ 0.45` 或 `select`/`notify`/`pop`/`callout` 占比超 `35%` 或连续 `≥ 3` 次）；
  - 音色真实度：`synthetic_ratio`、`all_synthetic_palette`（`≥ 8` 个合成 SFX 且 `0` 个实录 Foley）；
  - 拥挤与错位：`sfx_cluster_collisions`（非打字音效峰值间距 `< 0.30s`）、`sfx_peak_misaligned`（`peak_offset_ms ≥ 200ms` 的起势音效贴着切点起播导致峰值晚于切点 `≥ 200ms`）；
  - 汇总 `warnings` 列表直接注入 `composition_diagnostics` 与独立审片 `deterministic_checks.audio_health`。

### Track B：原生听感审片（`apps/api/app/tools/video/review.py`）
- **`audio_available_to_model` 真实能力绑定**：依据 `attach_video`、音轨解码状态与客户端 `capabilities.understands_video_audio` 动态计算，消除硬编码 `False`。
- **可选主审视频模型切换**：通过 `review_video_provider`（`"bai"` / `"gemini"` / `"minimax"`）选择是否由具备原生视听能力的模型直审成片。
- **可选并行轻量音频 Critic**：当主审模型不具备原生听觉且配置 `review_audio_provider="bai"|"gemini"` 时，后台通过 `ffmpeg` 抽取 64 kbps 立体声 M4A 与主审并行运行 `run_audio_critic`，失败自动降级不阻塞审片，结果以 `channel="audio"` 合并进审片报告。
- **审片口径**：`severe_voice_masking` 归为 `correctness` 硬伤；`sfx_oversaturated`、`high_freq_ui_overload`、`all_synthetic_palette`、`sfx_peak_misaligned` 归为 `aesthetic_suggestion`（`upgrade`）；未实际听音的主审模型严格受幻觉防护约束，不得臆断主观听感。

### Cloud + Desktop 联合 Turn Trace 音频诊断（`apps/api/app/agents/tool_loop.py`）
- `_tool_span_debug` 统一记录 `generate_music`（`mode` / `bpm` / `keyscale` / `model` / `lufs` / `acts_count` / `vacuum_windows_count` / `stems_available`）、`arrange_music`（`music_id` / `clip_id` / `acts_count` / `vacuum_windows_count` / `separated_now` / `lufs`）、`insert_audio`、`edit_audio_clip`、`insert_sfx`（保持精确图层计数契约）与 `preview` 的 `audio_diagnostics`（`bus_lufs`、`bus_snr`、`midband_clash_lu`、`masking_codes`、`vacuum_windows_measured`、`music_clips`），与 `.summary.md` 顶部的 `## Story & Emotion (Director Spine)` 共同构成画面与声音双端联查基线。

## 7. 策展曲库品味收缩、CC0 Foley 与版权边界

- **品味收缩（26 首现代高质感纯器乐）**：`CURATED_MUSIC_CATALOG` 聚焦现代 editorial、科技/SaaS 极简、胶片质感与高能量节奏剪辑等高频情绪色板，每首均附清晰 `sections` 段落元数据；已下线 4 首圣诞节日曲目（`RETIRED_CURATED_MOODS`：`holiday-jingle-joy`、`holiday-nutcracker-doorstep`、`holiday-market-waltz`、`holiday-carol-rush`），`seed_default_music` 启动时仅做对象存储对账、分析与历史退役行归档，不调用付费生成 API。
- **36 条 CC0 实录 Foley**（`apps/api/assets/sfx/manifest.json`）在启动对账时自动入库（`engine_kind="sample"`，`origin.kind="library_sfx"`），与 85 条 DSP 配方共同组成统一检索池。
- **版权与隔离红线**：ACE-Step 1.5（MIT）与 torchaudio HDemucs 均经商业可用开源协议核验；严禁复制 ReactBits Sound Lab / LuminaBench 或任何第三方受限音源与预设。平台策展曲与用户/项目生成音频沿用原有租户隔离与删除保护；`Output.render_spec` 与 `SourceSnapshot` 按内容摘要独立固定音频字节，保证历史版本回放与重放一致。
