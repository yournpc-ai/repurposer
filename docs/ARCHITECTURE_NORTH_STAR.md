# 产品架构北极星 · 做 AI 时代的剪映

> **最高架构共识（所有查看 `docs/` 了解项目、评审需求或设计新工具的 Agent 必先读）**

Rookie 让用户通过自然语言与 AI 剪辑导演合作，**本质定位是：重新审核 AE、Premiere Pro（PR）、Final Cut Pro（FCP）、DaVinci Resolve（含 Fairlight）里真正决定成片上限的那 20% 专业能力，打造「AI 时代的剪映」**。

我们以**「同一简报下，用户裸用前沿模型不应做出比 Rookie 更好的成片」**作为衡量全部 Object、Clip 与工具设计的终极标尺。

## 一、AI 时代剪映 vs 上代剪映的本质区别（第一性原理）

上个非 AI 时代的剪映之所以按 28 定律赢下专业软件，是把 AE / PR / FCP / DaVinci 的高频优势翻译成了**“给人手点滑块做减法”**的傻瓜按钮。

而在 AI 时代，操作时间线的主体变成了 **AI 导演（与人类共导）**，这决定了 Rookie 的核心架构律令：

> **把 AE / PR / FCP / DaVinci 里真正决定成片上限的 20% 能力拆成三层：凡是 LLM 算不准、调不好、容易忘的物理与工艺脏活，全部下沉进 L1 确定性默认行为（开箱即电影级）；L2 只保留少量正交、高语义、纯表达「故事 × 情绪」的导演动词与曲线；L3 以真画面、真声波、双轨审片与联合 Trace 做实证闭环。**

### 四大专业软件的 20% 能力映射（画面 × 声音）

| 专业标杆 | 真正决定成片上限的 20% 核心能力 | Rookie 的 AI 时代吃法（L1 确定性默认 + L2 极简导演动词） |
|---|---|---|
| **After Effects（AE）** | 空间景深与 3D 摄像机、蒙版/轨道遮罩、物理弹簧动力学、程序化图形动效、声画峰值咬合与动态曲线 | `Visual` + 统一 HTML/CSS/SVG/WebGL `Program` 舞台 + `set_camera`/`set_mask`/物理弹簧；声音侧提供 `vacuum_windows`、峰值自动对齐 `sync_cue`、默认等响度对数淡化与 `audio.gain`/`audio.pan` 曲线（演进方向：Clip 声学进出场与 `audio.lpf_hz` 滤波扫频） |
| **Premiere Pro（PR）** | 连续剪辑主干（J/L-Cut、变速曲线）、词轴驱动字幕、**Remix 智能贴合片长与尾拍收束** | `set_sequence`、`SubtitleTrack` 唯一词轴字幕层；音乐侧以实测 `beat_grid` + `sections` 驱动 `align_section_at`（演进方向：L1 确定性尾拍缝合与混响收束，彻底消灭“半截机械淡出感”） |
| **Final Cut Pro（FCP / Logic）** | 角色化磁吸轨道、**分轨与按幕动态起伏**（口播抽鼓、揭示推满、收口留白） | `ACE-Step 1.5` + `0.35s` GPU `4-Stem` 分轨 + `acts[]` / `arrange_music` 0ms 推子雕塑 |
| **DaVinci Resolve（Fairlight）** | 广播级调色与光学质感、**四总线动态分频侧链与响度校准（-16 LUFS）**、实拍人声降噪隔离 | `set_color_grade`/`set_post_process` + 四总线 v2（实测 BS.1770-4 自动 Gain Staging、350Hz–3.2kHz 动态人声挖槽侧链、0ms 听觉真空；演进方向：实拍 `VideoObject` 原声轻量降噪与人声增强） |

> **克制红线**：坚决不把专业软件里 80% 面向人类手工微调的复杂旋钮（10 段参量 EQ、压限阈值/比率、盲调底层合成器图/8 轴 DSP 参数、怪兽/花栗鼠搞笑变声、通用插件平台）暴露给听不见声音的 LLM（LLM `insert_sfx` 仅保留原声预设 + 轻度安全混音微调，Studio `SoundLab` 则给人类留 7 根拧不坏的护栏滑块）；**减法的前提是用更强的 L1 默认能力替代旧的，绝不误砍高杠杆好能力。**

---

## 二、四条长期产品哲学

1. **四原语正交 × 现代 Chromium 表达力**：外层坚持 AE/FCP 级 `Composition` + 四总线 FFmpeg 混音守住专业合成、摄像机、蒙版、抠像、调色与声音下限；内部以像素 `Visual`、统一全能 HTML/CSS/SVG/Three.js 舞台 `Program`、四总线 `Audio` 与全片唯一结构化词轴字幕层 `SubtitleTrack` 构成四原语，彻底退役 `ShapeObject` 与逐条独立 `TextObject` Clip 及画布点选包袱，并经 `ctx.subtitles` 让极端创意字幕可直读真实词轴。
2. **彻底 Agentic 与做减法**：导演自主取证、按需批量读取、选样式、拍板编排、真视频审片精修，用低摩擦正交原语替代 Prompt 禁令，拒绝僵化流水线与冗余门禁；内置 Skill 收缩至 9 个正交核心。
3. **激发而非限制（Story × Emotion 主轴）**：立高品位标尺、命名平庸敌人、以原生 Chromium CSS/WebGL、物理动效与真人口播纯人声留白释放创造力，不把审美写死为固定套路或强加空底板花哨特效与机械全程铺底乐。
4. **打开 AI 之前与实证主义**：新片经 `submit_proposal` 共同过稿与 5 关键时刻并发风格帧对齐方向，获批后默认 60fps 自动交付 MP4，续改直通且支持线性无损回溯；不迷信纸面架构或单测，声音与画面结论回归真实导出成片、声学指标与 Cloud/Desktop 统一 Turn Trace。

---

## 三、领域边界与文档入口

Project 提供素材和会话上下文，Composition 保存作品，CompositionVersion 固定每次编辑结果。Agent 自主选择下一项工具，服务端检查参数、权限、版本和授权；重型计算交给各业务 Worker，可见结果、费用结算与失败恢复都指回实际操作的持久身份。Renderer 消费版本编译出的 video-spec，媒体复用依赖固定来源与摘要。

- 执行与工具闭环：[执行架构](AGENT_ARCHITECTURE.md)、[Chat 架构](CHAT_ARCHITECTURE.md)
- 声音与 AI 原生 DAW：[声音与 DAW 架构](MUSIC_ARCHITECTURE.md)
- 作品领域与制片标准：[作品领域合同](VIDEO_PROJECT.md)、[十项制片原则](DIRECTING.md)
- 演进与开放项：[2027 架构与字幕层重构合同](tasks/subtitle-track-and-2027-editing-arch.md)、[进度与开放事项](PROGRESS.md)
