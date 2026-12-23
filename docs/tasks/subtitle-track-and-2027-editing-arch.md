# 2027 顶级 AI 剪辑架构演进：退役 `TextObject` → 一等 `SubtitleTrack` 与底座提效（Milestone 1 施工合同）

> **状态**：Milestone 1 已完成并经真实 Chat 端到端出片验收（`DONE` · 2026-12-23，验收项目 `c583d95f-ee70-476a-8e0f-a3e4186cae9b` / Output `cae21009-96a3-535c-a662-6a306099dab3`，EBUR128 `-16.0 LUFS` / `-1.9 dBFS` True Peak）  
> **前置基线**：`main @ 2afacccb`（已落地按 Step 汇报门控、1M DeepSeek 上下文、按需批量 `load_audio_profiles`、负余额结算与立即中断、独立工具计时）  
> **原则**：**不破不立、不背历史草稿兼容包袱、零 Prompt 禁令、正交原语 + 确定性下限 + 无限代码上限**。

---

## 1. 战略定位：为什么坚持 `Composition` + CDP + 四总线（对比 HyperFrames / Resolve / Remotion）

- **外层骨架保留 AE / FCP 级 `Composition`**：这是相对纯 HTML 方案（如 HeyGen HyperFrames）的核心护城河——支撑专业四总线混音（确定性 LUFS 校准、350–3200Hz 动态分频侧链、`sync_cue` 峰值提前咬合、J/L-Cut、变速保调）、60fps 帧同步变速、色键/亮度键抠像、AE Track Matte 跨层遮罩、全局统一 3D 摄像机（`camera.z` / `transform.z` / `blur_px`）、运动跟踪与电影光学后处理，并保障长片/实拍混剪的局部无损迭代与确定性 QA。
- **内部视觉画笔坚持 HyperFrames 级 `ProgramObject`（CDP 渲染）**：一切大标题、花字、卡片、数据可视化、2D/SVG/Canvas/Three.js 3D 舞台与 `video_slots` 60fps 真视频融合，全部由统一 HTML 舞台承担。
- **必须彻底做减法的历史包袱——`TextObject`**：
  - 随着前端移除画布点选文字功能，`TextObject` 作为「通用标题/花字图层」的价值已归零（被 `ProgramObject` 全面超越）；
  - 而将其作为「口播字幕载体」（25–150 条独立 `clp_txt_*` Clip）在真实成片 Trace（`0233a31c` v18 → v27）中集中暴露了四大结构性病灶：
    1. **字号与位置漂移**：每条 Clip 独立携带 `style`/`layout`，v18 的 25 条字幕混出 7 种字号（`26~38`）；
    2. **时间线污染**：几十至上百条 `clp_txt_*` 淹没 `inspect_timeline`，逼迫模型分页读取；
    3. **高摩擦力倒逼模型逃去手搓 HTML**：面对 12 段独立 dialogue clips，`insert_text(from_audio_clip_id=...)` 需反复拆配，且 `backdrop-filter` 磨砂材质被错误绑死在 `background_mode="pill"` 上——最终 DeepSeek-Flash 删除全部原生字幕、用 `insert_program` 写死 `width: 800px; height: 176px` 巨型空壳，引入句间叠字重影与无字空卡片，且下游审片失去词轴；
    4. **行业共识**：DaVinci Resolve（Subtitle Track vs Text+）、Premiere Pro（Caption Track + Track Styles）与 Remotion（`CaptionPage[]` 词轴数据流 + 确定性渲染组件）早已一致证明，字幕在数据模型上必须是**全片唯一的结构化字幕层**，而非几十个独立画布文字 Clip。

### 2027 终极四原语时间线模型

```text
Timeline（唯一真相源）
├── Visual Clips      ── 像素媒介：实拍 / 图片 / 录屏 / 抠像（insert_visual）
├── Program Clips     ── 代码媒介：一切标题、花字、卡片、动态排印、数据图、2D/SVG/Three.js 3D 舞台（insert_program）
├── Audio Clips       ── 声音媒介：旁白（自带实测词轴）/ 配乐 / 环境声 / 拟音（四总线自动混音）
└── Subtitle Layer    ── 全片唯一结构化词轴字幕层 Timeline.subtitles（彻底退役 TextObject！）
       ├── style      ── 全局唯一样式（物理杜绝字号乱跳与位置漂移；几何与磨砂材质正交）
       ├── cues[]     ── 有序字幕条（自动跨全片多段 dialogue 拼词轴对齐；区间强制互斥零重影）
       └── render     ── 默认 builtin 确定性精品层（95%）；极端创意（5%）可设 program 并由 ProgramObject 直读 ctx.subtitles
```

---

## 2. 实证根因补充：`0–22s severe_voice_masking` 音频校准缺失 Bug

在 `0233a31c`（Output `c5622f65`）实测中，独立审片连续两次因 `0–22s severe_voice_masking` 阻断交付（人声总线 `-23.418 LUFS`、音乐总线 `-24.636 LUFS`，音乐相对人声 `p50=-5.68 LU / p90=+1.6 LU`）。查实 `render_spec` 与 `apps/render/src/four-bus.ts` 后确认这是**真实管线缺陷而非误报**：
- SFX 片段均携带 `source.acoustics.lufs`，但 **`generate_voice`（MiniMax TTS）与 `generate_music`（程序化 `minimal-underscore-v3` 及部分生成音乐）未将 `measure_audio_acoustics(data)["lufs"]` 写入快照 / `Music` 表 `acoustics` 字段**；
- 导致 `four-bus.ts` `calibrationDb()` 读到 `source_lufs = undefined` 返回 `0 dB`：MiniMax TTS 停在原始 `-23.4 LUFS`（未抬至 `-16 LUFS`，也难以稳定驱动侧链压缩阈值），音乐停在 `-24.6 LUFS`（未压至人声下的 `-34 LUFS`）。
- **修复契约**：在 `generate_voice`、`prepare_programmatic_music`、`prepare_minimax_music` 落盘时统一调用 `apps/api/app/tools/music/loudness.py::measure_audio_acoustics()` 写入 `lufs`（并在 `video_spec.py::_compile_source_acoustics` 补充读取兜底），确保 100% 生成人声与原创配乐吃满四总线自动响度校准。

---

## 3. Milestone 1 冻结契约

### 3.1 数据契约：`SubtitleTrack`（退役 `TextObject`）
- **彻底删除**：`TextObject`、`TextStyle`、`TextTreatment`、`TextGradient`、`TextMotion`、`TextPartTarget`、`CaptionDerivation`、`SourceCaptionDerivation`、`insert_text`、`edit_text`、前端画布文字点选逻辑、`text-layer.ts` 旧花字动画分支。
- **新增 `Timeline.subtitles: SubtitleTrack | null`**（同步编译为 `VideoSpec.subtitles`）：

```ts
export type SubtitleStyle = {
  preset: "clean" | "outline" | "yellow_pop" | "glass" | "subtitle_box" | "label_strip";
  font_id?: string;              // 缺省按语种与主题自动匹配已绑定字体
  font_size?: number;            // 缺省按画幅自动给最佳字号，全片锁定唯一值
  position: "bottom" | "center" | "top";
  y_offset_px?: number;          // 可选微调，默认落横竖屏对称安全区
  color?: string;                // 主行文字色
  highlight_color?: string;      // `**关键词**` 与卡拉OK高亮色（缺省跟随主题 accent）
  karaoke: boolean;              // 第一行逐词高亮
  // 几何与磨砂材质正交：box=圆角卡片 / pill=单行胶囊；凡 background_opacity < 1 自动带克制 backdrop-filter 磨砂玻璃
  background?: string | null;
  background_mode?: "box" | "pill";
  background_opacity?: number;
  background_radius?: number;
  border_color?: string | null;
};

export type SubtitleCue = {
  cue_id: string;
  start_s: number;               // 严格单调互斥 [start_s, end_s)，物理杜绝重影与空卡片
  end_s: number;
  text: string;                  // 单语或双语 "EN\n中文"，支持内联 **重点词** 标记（双语两行皆可）
  words?: { text: string; start_s: number; end_s: number }[];
};

export type SubtitleTrack = {
  style: SubtitleStyle;
  cues: SubtitleCue[];
  render_mode: "builtin" | "program"; // 默认 builtin；选 program 时隐藏内置层，由 ProgramObject 直读 ctx.subtitles
};
```

### 3.2 渲染契约：`subtitle-layer.ts` + `ctx.subtitles` 注入
- **`apps/render/src/html-runtime/subtitle-layer.ts`**：
  - 永远 `width: fit-content; max-width: 100%` 紧包裹文字，彻底消灭巨型固定空盒；
  - `glass` 预设改为 `background_mode: "box"` + `background_radius: 16` + 精致细边框；凡 `background && background_opacity < 1`（无论 `box` 或 `pill`）原生应用克制 `backdropFilter: blur(14px) saturate(1.25)` 与微阴影；
  - 解析内联 `**重点词**`（中英文两行皆可标亮，且高亮片段不触发第二行二次压暗），保持舒适双语行距；
  - 严格按 `[start_s, end_s)` 互斥切换，零淡化叠字重影、零无字空卡片。
- **`apps/render/src/html-runtime/programs/pen.ts`**：
  - 在 `ProgramContext` 注入 `ctx.subtitles: { active: SubtitleCueRuntime | null; cues: readonly SubtitleCueRuntime[] }`（含解析好的行/高亮段与当前帧逐词 `words`），让 5% 极端创意字幕（3D 空间透视、流体排印）零手抄时间戳直读词轴。

### 3.3 唯一导演字幕工具：`set_subtitles`
- **原子替代 `insert_text` + `edit_text` + 25 次 `remove_clip`**：
  - `clear: bool = False`：一键清空整轨字幕；
  - `style: SubtitleStyleArgs | None`：全局样式（增量合并或首次设定）；
  - `lines: list[str] | None`：单/双语句子数组（如 `"plan a **three-day trip to Tokyo**.\n策划一趟**东京三日游**。"`）；省略且首次生成时自动按旁白词轴断句；省略且已有 `cues` 时原地保留 `cues` 仅更新 `style`；
  - `dialogue_clip_ids: list[str] | None`：缺省自动按时间线顺序拼接**全部** `dialogue` 片段的实测词轴，无论 1 段还是 12 段旁白，**1 次调用对齐全片**；
  - `render_mode: Literal["builtin", "program"] = "builtin"`。
- **`inspect_timeline`**：仅投影 1 条极简 `subtitles` 摘要（条数、全局样式、起止时间、前几句示例），不再撑爆时间线与上下文。

### 3.4 同步落地的底座提效（源自 `0233a31c` Trace 实证）
1. **批量 `inspect_clip(clip_ids=[...])`**：保持单传 `clip_id` 兼容并新增数组批量读，与 `load_skill` / `load_audio_profiles` 心智统一，把 9 轮串行读压缩为 1 轮。
2. **`update_steps` 按工序复杂度触发**：修改 `apps/api/app/prompts/chat/video_editor.j2`（严守 L1–68 与 `<cinema_motion_taste>` 两处 SHA-256 锁定区）——不再绑死“首次过稿开工”，任何包含 **≥3 个跨阶段工序**的新片制作或老片重度返工（如重铺字幕 → 逐幕构图避让 → 审片精修 → 导出），首轮接话同时拉起 `update_steps` 并自动接入 Step 汇报门控；1–2 步轻改/问答/风格帧保持不开。
3. **音频 `acoustics.lufs` 补全**：修复 `generate_voice` 与 `generate_music` 缺失实测 LUFS 的问题，确保四总线自动校准与动态分频侧链生效。

---

## 4. 并行施工切分（4 路 100% 文件互斥模块 · `Gemini Helium (High)`）

| 模块 | 写入边界（互斥） | 核心交付与自测 |
|---|---|---|
| **Module 1：协议与渲染内核** | `packages/video-spec/*`、`apps/render/src/html-runtime/*`（不含 `four-bus.ts`） | `SubtitleTrack` Zod schema、移除 `TextObject`、`subtitle-layer.ts`、`ctx.subtitles` 注入 `pen.ts`、`tsc --noEmit` + 渲染单测 |
| **Module 2：编辑内核与对齐引擎** | `apps/api/app/editing/*` | `schemas.py`、`video_spec.py`、`revisions.py`、`edits.py`、`validators.py`、`narration_audio.py`（跨多段 dialogue 拼词轴 + `**...**` 解析）、`storyboard.py`、`text_presets.json` |
| **Module 3：Agent 工具、Prompt 与音频 LUFS** | `apps/api/app/chat/*`、`apps/api/app/tools/video/*`、`apps/api/app/pipeline/media_jobs.py`、`apps/api/app/prompts/chat/video_editor.j2`、`apps/api/app/skills/*` | `set_subtitles` 工具、批量 `inspect_clip(clip_ids)`、`inspect_timeline` 字幕摘要折叠、`update_steps` 复杂度触发规则、`generate_voice`/`generate_music` `acoustics.lufs` 落盘、SHA-256 红线校验 |
| **Module 4：前端瘦身与适配** | `apps/web/src/*` | 移除 `MediaLightboxStage` 文字点选、`i18n` 与预设展示适配 `set_subtitles` / 字幕预设、`tsc --noEmit` + Vitest |

---

## 5. Milestone 2 预留（2027 构图感知闭环）
- 利用 `/preview-frames` 已有 `dom_telemetry`，自动计算每一幕画面底部主体包围盒与 `SubtitleTrack` 安全区的实时重叠面积并在 `preview` 诊断中精确回报受影响幕次，让导演无需盲猜或重画全片即可定点微调构图。
