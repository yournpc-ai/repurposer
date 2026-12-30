# RAM-4 情绪叙事模型 × L1 OKLCH 电影色彩管线 × D3 电影蓝图（`#1 #2 #3`）工程与产品合同

> **状态**：P0 + P0.5 + P1 + 真片端到端验收与可视化定稿已全量交付（2026-12-30 · 实测 1080p@60fps 样片 `Carbon: Graphite vs Diamond` 全链路闭环验证）
> **定位**：确立 Rookie 跨「编导过稿 → 制片落轨 → 预览审片 → LiveBench 返修」全链路的统一情绪叙事物理语言、L1 确定性反 PPT / 色域传感器、电影级 OKLCH 色彩管线与 D3 双平面蓝图可视化契约。
> **关联文档**：[Chat 架构](../CHAT_ARCHITECTURE.md) · [Agent 架构](../AGENT_ARCHITECTURE.md) · [视频编辑与局部预览](../VIDEO_EDITOR.md) · [UI 视觉规范](../UI_GUIDELINES.md) · [下一代引擎主规划](nextgen-video-engine-and-creation-plan.md)

---

## 1. 学术溯源与架构决定映射（Research Provenance & Design Lineage）

本架构并非经验拍脑袋，而是系统吸收了**计算电影学/色彩科学 5 项经典基石**与 **2025–2026 前沿论文（arXiv / CVPR / NeurIPS / IEEE VIS / ACM IUI）**的可落地机制，并结合 Rookie 铁律（模型无关、零 Prompt 禁令、零重型后处理 ML 依赖）做了明确取舍：

### 1.1 经典理论与物理算法基石

| 论文 / 理论出处 | 吸取的核心机制 | 刻意剔除或改造的部分 | 落地代码模块 |
| --- | --- | --- | --- |
| **Russell (1980)** *A Circumplex Model of Affect* | 连续二维情绪流形 `Valence ∈ [-1, +1]`（冷暖极性）× `Arousal ∈ [0, 1]`（唤醒张力），替代一维张力标量与粗糙离散标签 | 不引入第 3 轴 `Dominance`（90% 被 `Arousal × 景别/故事角色` 吸收，避免 LLM 填写噪声） | `affective_analysis.py`、`schemas.py`、`DirectorAffectiveBlueprint.tsx` |
| **Reagan et al. (2016)** *The emotional arcs of stories are dominated by six basic shapes* (EPJ Data Science) | 对 `Valence(t)` 归一化序列做余弦模板匹配，宏观诊断 6 种经典叙事弧（`Man in a Hole` / `Cinderella` / `Rags to Riches` / `Icarus` / `Tragedy` / `Oedipus`） | 新增 **`steady` 豁免态**：对低方差静谧片/纪录片/治愈 Vlog 明确豁免，绝不强逼所有片子戏剧反转 | `affective_analysis.py`（`classify_narrative_arc`）、`semanticTimeline.ts` |
| **Foote (2000)** *Automatic Audio Segmentation Using a Measure of Audio Novelty* (ICME) | **24×24 自相似矩阵（SSM）+ 高斯加权 Checkerboard Novelty 卷积核**，确定性检出真实物理转折点、中段水时长僵滞块与首尾呼应 | 后端 `< 2ms` 纯 NumPy 确定性产出，并在 LiveBench `情绪蓝图` 左翼演化为**高对比感知热力 24×24 结构矩阵**（替代与下方弧线重复的 360° 节奏环）：配 `p12→p98` 自动拉伸 + `gamma 1.65`、十字聚焦压暗（`100% / 68% / 22%`）、顶/左 5px 显著度加权真实电影色彩条与 `createPortal` 人话即时解读浮卡 | `affective_analysis.py`（`compute_ssm_structure`）、`preview.py`、`DirectorAffectiveBlueprint.tsx` |
| **James Cutting et al. (2010–2016)** 电影节奏与 $1/f$ 粉红噪声动力学 | 镜头时长、明度与视觉运动量的有层次快慢交替决定沉浸感；连续无变化死静与持续过密均破坏观感 | 提炼为轻量 L1 衍生不变量 `Cognitive Rhythm R(t)` 与非收尾僵滞/静帧检测，不设死板硬红线 | `preview.py`、`affective_analysis.py` |
| **Björn Ottosson (2020)** *A Perceptual Color Space for Image Processing (OKLab / OKLCH)* | 在感知均匀的 OKLab/OKLCH 空间计算帧明度/色温/彩度并派生全片色板，实现 **Tinted Neutrals（微倾中性灰）** 与等明度谐和色 | 彻底淘汰 sRGB 纯黑白线性混色（`mix_hex` 易产生死灰与脏二次色），Python 与 TS 逐字节同构 | `apps/api/app/editing/styles.py`、`packages/video-spec/src/styles.ts`、`tailwind.ts` |

### 1.2 2025–2026 前沿论文吸收与取舍

| 前沿论文 | 吸取的核心思想与算法 | Rookie 的架构转化与取舍 | 落地代码模块 |
| --- | --- | --- | --- |
| **`StoryEngine`** (Wang et al., arXiv:2609.33627, 2026.09) | **State-Grounded Agentic Storytelling**：将权威语义叙事状态（Planned Story State）与原始视觉观测（Measured Observation）严格解耦并闭环比对 | 彻底根治旧 `semanticTimeline.ts` 把 `0.34*Plan` 混进 `Actual` 的自循环污染；`/storyboard` 中 `planned_beats` 与 `measured_samples` 物理分轨 | `director_score.py`、`semanticTimeline.ts` |
| **`VIVID`** (Yu et al., arXiv:2611.20688, 2026.11) | 证明前沿通用 Agent 无需重训或堆砌硬编码规则，只需装配精准的 **Visual Harness（视听观测与时间定位仪器）** 即可做好后期剪辑 | 严守 `video_editor.j2` **0 新增禁令**，把 OKLab 色彩体检、SSM 结构听诊与 2D 偏差向量作为只读客观仪表回执给导演与审片官 | `style_frames.py`、`preview.py`、`plan_turn.py`、`review.py` |
| **`CutClaw`** (Zhao et al., arXiv:2603.29664, 2026.03, Tencent ARC) | 分层多模态分解 + 显式音画同步目标函数 $\mathcal{Q}_{\text{sync}}$（将视觉切点与高潮锚定到音乐重拍与乐段切换） | 转化为 RAM-4 纯 L1 衍生不变量 **`Cross-Modal Sync C(t)`**（视觉/音效/词重音与 `beat_grid` 对齐及极性一致度），不增加 LLM 参数负担 | `affective_analysis.py`、`director_score.py` |
| **`VideoMaster`** (IEEE VIS 2026) & **`DataMagic / DVSpec`** (Xie et al., arXiv:2606.20388 / 2609.33403) | 声明式叙事中间态（`VideoSpec` / `DVSpec`）与 **Narration-Indexed Triggering（词轴语义锚定）** | 将极简可选结构化节拍 `arc_beats` 提前沉入编导稿 `DirectorDocument`，过稿后由 `freeze_director_ledger` 无缝继承，并与 `SubtitleTrack` 词轴协同 | `schemas.py`、`plan_turn.py`、`video_turn_seats.py` |
| **`AIM-Bench`** (arXiv:2604.10454, 2026.04) & **`C-MET`** (CVPR / arXiv:2604.09455) | 证明细粒度情感控制必须依托 **连续 Valence-Arousal 空间** 与底层视觉/声学连续特征，而非离散情感标签（`happy`/`sad`） | **彻底与任何单一 TTS（如 Qwen/MiniMax）专有 `emotion` 枚举解耦**；用连续物理特征与 OKLCH 双极 `@theme` 槽（`tone_cool`/`tone_warm`）落地 | `styles.py`、`tailwind.ts`、`affective_analysis.py` |
| **`VIVA / Edit-GRPO`** (Cong et al., arXiv:2512.16906, CVPR 2026) & **`Unified Agentic Video Editing`** (Nath et al., arXiv:2609.12769, NeurIPS 2026) | 群组相对奖励（指令忠实度 + 时序连贯性）优于绝对打分；信息覆盖度（Narrative Coverage）与情绪唤醒度（Engagement）正交 | 所有情绪诊断一律采用**相对导演自身意图的偏差评估（Relative-to-Intent Delta）**，并将认知密度 $R(t)$ 与情绪唤醒 $A(t)$ 解耦观测，杜绝 Goodhart 过拟合 | `director_score.py`、`reviewer.j2`、`affective_analysis.py` |
| **`Doki`** (arXiv:2603.09072, 2026.03) & **`Rewriting Video`** (Wang et al., arXiv:2601.08565, ACM IUI 2026) | **Text-Native Document Interface**：将文稿文档本身变为控制成片与情绪蓝图的一等工作面 | 编导稿 `MarkdownArtifactView` 严守**纯规划态隔离**：顶部仅嵌约 `110px` 极简「横向叙事弧线导读条」（零实测曲线、零“未达预期”告警、零冗余 Mermaid 流程图），点击幕点平滑滚动定位至正文对应分幕；成片复盘蓝图统一收口在 LiveBench 右侧 | `WorkbenchPane.tsx`、`DirectorAffectiveBlueprint.tsx` |
| **AV Congruence & Cognitive Load (2025–2026)** | 音画情感极性冲突或高信息率无停顿会拉高外源认知负荷；转折前短时留白 + 瞬态声画同步（Surprise）是最低成本注意力锚 | 落地为 `valence_clash` 软提示、`pacing_overload` 观测与 `vacuum_windows` 视觉切口，且允许反讽/黑色幽默等刻意反差不阻断导出 | `affective_analysis.py`、`CinemaMasteringDeck.tsx`、`DirectorAffectiveBlueprint.tsx` |

---

## 2. RAM-4 2+2 正交情绪叙事模型

为消除一维「能量条」无法区分「冷压悬疑」与「暖燃高潮」、以及主观标签难以被引擎实测验证的缺陷，Rookie 确立 **RAM-4（Rookie Affective Model · 2+2）** 作为编导规划、L1 物理遥测与 LiveBench 可视化的统一坐标语言：

| 层级 | 维度 / 不变量 | 物理取值与语义 | 产出来源 |
| --- | --- | --- | --- |
| **核心轴 1（导演可控）** | **Arousal（唤醒度 / 张力）** $a(t)$ | `[0, 1]`（界面映射 `0.0–10.0`）：静谧低缓 ↔ 紧绷高燃；融合运动量、音轨/瞬态能量、切镜节奏与**纯物理叙事驱动力 `story`（口播信息流 + SSM/切点转折脉冲 + 实测效价跃迁，零 Plan 污染）** | 规划态来自 `arc_beats` / `emotion_energy`；实测态由 L1 `director_score.py` 统一计算并向前端同源透出 `arousal` 与 `story` |
| **核心轴 2（导演可控）** | **Valence（效价 / 冷暖极性）** $v(t)$ | `[-1, +1]`：`-1` 冷压/悬疑/冲突/警示 ↔ `0` 冷静阐释/留白 ↔ `+1` 暖燃/明朗/释怀/赞叹 | 规划态来自 `arc_beats` / `emotion_valence`；实测态来自 L1 OKLab 色彩极性、光影反差与声学动态 |
| **衍生不变量 1（纯 L1）** | **Cognitive Rhythm** $R(t)$ / **Clarity（呼吸）** $1 - R(t)$ | `[0, 1]`：由词速（WPM）、切点频率、画面运动能量、画布文字块密度与 `0ms` 留白呼吸共同推导的认知负荷节奏，识别「画布抢旁白（PPT 感）」与「中段发呆」；在 LiveBench 中脊直出第 5 维 **`呼吸` / `Clarity`** 百分比（`< 45%` 暖金轻提示） | 仅由 L1 引擎实测计算，**绝不暴露给 LLM 手填** |
| **衍生不变量 2（纯 L1）** | **Cross-Modal Sync** $C(t)$ | `[0, 1]`：衡量视觉切点/动效峰值与配乐 Onset、音效瞬态、口播关键词重音及真空窗的跨模态咬合度 | 仅由 L1 引擎实测计算，**绝不暴露给 LLM 手填** |

### 2.1 Reagan 六大经典情绪弧型与 `steady` 豁免

L1 蓝图体检与结构诊断以 Kurt Vonnegut / Reagan 六种基础情绪弧型为宏观参照，同时硬编码 **`steady` 豁免规则**，确保艺术静谧片不被公式化绑架：

- **六种经典弧型**：
  1. `rags_to_riches`（持续上升：铺垫 → 递进 → 明朗爆发）；
  2. `tragedy`（持续下探：温暖日常 → 反转失落 → 沉静余韵）；
  3. `man_in_a_hole`（先抑后扬：常态 → 坠入痛点/困境 → 破局回升，适合产品/观点叙事）；
  4. `icarus`（先扬后抑：高开炫技/红利 → 拐点暴露代价 → 冷静警示）；
  5. `cinderella`（升-落-升：希冀 → 挫折真空 → 终局释放）；
  6. `oedipus`（落-升-落：危机开场 → 短暂解脱 → 深刻余震）。
- **`steady` 豁免机制**：当编导稿显式或自然呈现低方差平稳气质（如极简静物陈列、禅意/冥想纪录片、克制品牌宣言、ASMR 工艺记录），L1 体检识别为 `steady` 豁免态——**不触发「弧线平淡/缺乏起伏」警告**，转而聚焦 `R(t)` 呼吸均匀度与色域一致性。

---

## 3. L1 隐形结构传感器（24×24 RAM-4 SSM + Foote Checkerboard Novelty）

Rookie 不依赖 LLM 自我汇报「结构好不好」，而是在 L1 层运行确定性、零额外 Token 成本的隐形结构传感器：

### 3.1 算法机制与实测精度补强
1. **统一时间重采样 + 显著度加权真实电影色带**：将 60 帧真实解码帧转为 OKLab 序列，并以显著度加权 RGB 均值（$w = 0.12 + 0.88 \cdot \text{clip}(L,0,1) + 3.2 \cdot C$）替代旧 `np.median` 生成 `barcode_hex`，彻底解决深黑曜石影棚暗场片色带退化成全黑 `#000000` 的盲区（纯黑帧仍精确输出 `#000000`）；
2. **短时真空中点注入**：在 `director_score.py` 统一合并 `vacuum_windows` 与静音乐段（`role="silent"` / `stem_shift="silence"` / 全分轨 `<= 0.05`），当短时留白（如 `0.5s` 金句真空）落在 60 帧稀疏采样间隔之间时，自动在真空中点确定性注入 `in_vacuum: True`、`arousal <= 0.12`、`story: 0.0` 样本，确保前后端与 `review_video` 精准捕捉每一拍呼吸；
3. **24×24 RAM-4 自相似矩阵（SSM）+ Foote Checkerboard Novelty**：将 60 帧 OKLab 视觉序列 + 4-Stem/12-bin Chroma 声学特征 + 词速/切点曲线归并至 24 个标准化时间格，计算相似度矩阵 $S \in \mathbb{R}^{24 \times 24}$ 并沿主对角线卷积高斯棋盘格核，确定性定位真实幕间转折点（`◆`）、长时僵滞块与首尾呼应（`bookend_echo`）；
4. **L1 确定性反 PPT / 认知负荷传感器**（零 Prompt 禁令，纯 DOM/像素物理测量）：
   - `cdp-renderer.ts` 扩展 `DomTelemetry` 实测 `canvas_text_block_count`、`canvas_text_x_center`、`has_subtitle_text` 与 `subtitle_copy_duplication`（Latin 4-gram / CJK 6-char 与底部字幕复读检测）；
   - `preview.py`（`summarize_dom_telemetry`）确定性检出 `canvas_text_overload`（`>36` 词或 `>22` 词且 `>=5` 块）、`canvas_competes_with_narration`（口播字幕在场时画布同时堆砌 `>16` 词且 `>=4` 块，无字幕纯标题卡豁免）与 `subtitle_copy_duplication`；
   - `style_frames.py` 在 `submit_proposal` 过稿前执行跨帧批检 `_detect_repeated_layout_template`（`>=3` 帧且 `>=50%` 帧将多块文字栈锁死在同一侧时回传 `batch_telemetry` 提醒）；
   - `reviewer.j2` 审片意见上限由 `3` 扩至 `5` 条，上述指标一律归 `upgrade` 软建议、绝不阻塞导出；
5. **具体物理归因与无截断分镜**：`diagnostics[].cause_hint` 输出精确物理归因（动量 %、叙事推进 %、画面/配乐效价、认知负荷 %）并经前端中文化呈现；`_clean(value, 640)` 按词/标点边界安全截断，根治长分镜说明半词截断。

### 3.2 三处消费出口

| 出口 | 触发时机 | 消费内容与作用 |
| --- | --- | --- |
| **1. `submit_proposal` 0ms 体检 + `render_style_frames` 批检** | 编导稿呈交前/瞬间（零视频渲染） | 风格帧期回报 `color_telemetry` 与 `repeated_layout_template`；过稿瞬间 0ms 识别 `arc_beats` 弧型轮廓与 `steady` 豁免，编导稿顶部仅呈纯规划态极简横向导读条 |
| **2. `preview()` → `review_video()` 软建议** | 首次整片预览与独立审片（≤5 条 finding） | 整片预览采集 60 帧 OKLab 序列、`affective_structure`（SSM + Foote 新颖度）、`color_telemetry`、`dom_telemetry`（防 PPT / 复读）与 `affective_model`（含 `causal_shift`），仅作 `upgrade` 软建议 |
| **3. LiveBench 可视化与 2D 返修闭环** | 桌面/移动端成片审片与返修 | 投影为 `#1` 24×24 热力结构矩阵、`#2` 玻璃等高情绪象限（Plan→Actual 偏差矢量）与 `#3` 5 维情绪地平线 + 单排胶片带 + 28 格母带 PPM 声场表；点击任意元素携 2D 坐标与多模态快照注入 `@mention` 精准返修 |

### 3.3 四条代码化架构护栏

1. **防 Goodhart 表演化**：`affective_structure` 与 `color_telemetry` 在 `review_video` 中**严格仅允许归类为 `upgrade` 软建议，绝不允许误判或升级为 `blocked` 阻塞导出**；不向 LLM 输出「情绪评分排行榜」，杜绝模型为了刷高分刻意制造浮夸反转或虚假噪点；
2. **相对画风中心化 + 黑白降权**：计算 60 帧 OKLab 序列时，先以本片自身的中位数 $(L_0, a_0, b_0)$ 做画风中心化（保证暗调黑曜石片与暖白纸面片处于平等标尺）；当整片中位彩度极低（黑白/单色胶片）时，自动降权彩度通道权重，改由明暗反差、镜头切点与声学动态主导；
3. **过饱和彩度隔离**：高彩度荧光/霓虹像素（极端 OKLCH $C$ 值）**绝不线性放大 `Arousal` 或正向 `Valence`**，而是被强制隔离进 `color_telemetry` 的过饱和/脏色告警字段，阻断「靠辣眼荧光拉高情绪」的逆向激励；
4. **诚实物理口径**：L1 数据结构严格区分 `planned`（来自编导意图）与 `actual`（来自像素与声学实测）——缺少规划时绝不倒推伪造计划线，缺少后端 60 帧数据时诚实标注降级来源。

---

## 4. L1 OKLCH 电影色彩体系与去 AI 丑色根治

根治「AI 视频默认死黑/死白 + 廉价高饱和蓝紫/荧光色 + 选了 Curated Look 却在正片里掉色」三大顽疾，全部在 L1 确定性代码层完成，不靠 Prompt 禁令：

1. **修复 `CuratedLook.to_composition_style()` 丢色 Bug**：
   - 旧实现仅向 `CompositionStyle` 传递 `{theme, canvas_bg, accent_color}`，静默丢弃了策展配方里精心设计的 `surface_bg`、`ink` 与 `accent_secondary`；
   - 现全链路无损透传完整调色板字段，`ask_user(look)` → `render_style_frames(look_id)` → `configure_timeline(look_id)` → 60fps HTML 运行时实现 100% 像素级色板一致。
2. **升级 [styles.py](../../apps/api/app/editing/styles.py) 与 [styles.ts](../../packages/video-spec/src/styles.ts)（Py↔TS 镜像契约）至 OKLCH**：
   - **OKLCH Tinted Neutrals（微倾中性灰）**：放弃 sRGB 线性混色（`mix_hex` 易发灰发脏），改在感知均匀的 OKLCH 空间基于画布底色/主色极微量注入色相倾向，派生 `surface_bg`、`ink`、`secondary_ink`、`line_color`，同时维持 W3C WCAG `>= 4.5:1` 文本可读性；
   - **谐和 `accent_secondary`**：用户或 Look 未显式指定副强调色时，在 OKLCH 空间按受控色相偏移与等明度彩度收敛自动推导高级谐和副色（避开廉价互补撞色与荧光过饱和区间）；
   - **本片专属双极 `@theme` 情绪槽（`tone_cool` / `tone_warm`）**：由当前片色板在 OKLCH 空间确定性派生一对契合本片底色的冷压色 `tone_cool` 与暖燃色 `tone_warm`，自动注入 HTML 运行时 Tailwind CSS v4 `@theme`（`--color-tone-cool`、`--color-tone-warm` 等），供 `ProgramObject` 动效舞台直接选用，避免模型在写代码时回落到廉价硬编码 RGB。
3. **L1 `color_telemetry` 风格帧与成片色域体检**：
   - 在 `render_style_frames`（过稿前）与 `preview()`（整片实测）中，对真实渲染帧做 OKLab/OKLCH 像素分布体检：输出主色占比、中位明度与彩度、过饱和荧光像素比例、AI 常见紫蓝霓虹漂移提示及跨幕色温跳变；
   - 审片官与导演依据物理客观指标做克制微调，仍严守仅 `upgrade` 不 `blocked`。

---

## 5. 极简 LLM 暴露面纪律

贯彻 [DIRECTING.md](../DIRECTING.md) 反禁令工程铁律，本轮全栈升维严格控制对 LLM 的认知负担：

| 维度 | 契约上限 | 实际落地 |
| --- | --- | --- |
| **新增工具数** | **0** | 全部复用现有 `render_style_frames` / `submit_proposal` / `configure_timeline` / `freeze_director_ledger` / `preview` / `review_video` |
| **新增 Schema 字段** | **仅 3 个，全部可选** | ① `DirectorDocument.arc_beats`（编导稿情绪节拍，支持 0ms 体检与过稿前蓝图）；<br/>② `SceneMaterialPlan.emotion_valence`（幕效价 `[-1, +1]`，`freeze_director_ledger` 可自动从已过稿 `arc_beats` 继承）；<br/>③ `ConfigureTimelineArgs.accent_secondary`（可选副强调色，与 `look_id` / OKLCH 自动推导无缝协同） |
| **`video_editor.j2` 新增禁令** | **0 条** | 零色彩黑名单、零强制弧线配额、零公式化说教 |

---

## 6. 端到端数据流图（Mermaid）

```mermaid
flowchart TD
    subgraph Pre["1. Pre-Approval · 编导稿纯规划导读条与风格帧体检"]
        SF["render_style_frames(look_id?, style?)<br/>并发 5 帧 + L1 color_telemetry + repeated_layout_template"]
        SP["submit_proposal(document + 可选 arc_beats)<br/>0ms RAM-4 蓝图体检 (Reagan 6 弧 + steady 豁免)"]
        DOC["编导稿 Tab · MarkdownArtifactView<br/>顶部约 110px 纯规划态横向叙事弧线导读条<br/>(零实测污染 · 零未达预期告警 · 自动去冗余 Mermaid)"]
        SF --> SP --> DOC
    end

    subgraph Prod["2. Production · OKLCH 确定性色彩与 DAW 联动"]
        FL["freeze_director_ledger<br/>自动继承 arc_beats -> emotion_valence & causal_shift"]
        CT["configure_timeline(look_id?, accent_secondary?)<br/>无损 CuratedLook 色彩 + OKLCH Tinted Neutrals<br/>+ 本片专属 tone_cool / tone_warm @theme 注入"]
        ED["四原语批量落轨 + 4-Stem / DAW 音频编排"]
        DOC -->|自然批准开工| FL --> CT --> ED
    end

    subgraph Sense["3. L1 Telemetry · 60 帧 OKLab、24x24 Foote SSM 与反 PPT 实测"]
        PV["整片 preview()<br/>60 帧显著度加权 MovieBarcode + 12-bin Chroma + DOM 防 PPT 遥测"]
        SSM["L1 物理传感器<br/>24x24 RAM-4 SSM + Foote Novelty + 短时真空中点注入<br/>+ canvas_competes_with_narration / subtitle_copy_duplication"]
        RV["review_video (findings ≤ 5)<br/>客观事实仅归 upgrade 软建议 · 永不误判 blocked"]
        ED --> PV --> SSM --> RV
    end

    subgraph Bench["4. Review & LiveBench · 四图统一聚焦压暗与 2D 返修闭环"]
        LB1["右上语义栏: 文稿 | 情绪蓝图 (无口播: 节拍 | 情绪蓝图)<br/>#1 24×24 热力结构矩阵 + #2 玻璃等高情绪象限 + 节奏建议<br/>(卡片外露单行图例 + 十字聚焦压暗 + Portal 视口防裁切人话浮卡)"]
        LB3["下区 CinemaMasteringDeck<br/>5 维中脊(故事·动效·配乐·人声·呼吸) + #3 45°斜纹情绪地平线<br/>+ 单排密集横向胶片带 + 28 格母带 PPM 声场表(dB刻度+Peak-Hold)"]
        MEN["点击幕点 / 矩阵格 / 地平线锚点 / 声场柱<br/>携带 2D (Arousal, Valence) 与多模态快照注入 @mention"]
        SSM --> LB1
        SSM --> LB3
        LB1 --> MEN
        LB3 --> MEN
        MEN -->|精准局部返修| ED
    end
```

---

## 6.5 LiveBench 与编导稿全量可视化面板规范（定稿）

全站色彩统一锚定 [styles.css](../../apps/web/src/styles.css) 源头单源 token（Dark `--aui-warning / --cinema-warm: #efb44c`、`--cinema-cool: #4f8fa6`；Light `#a86b14` / `#2e6a80`；TS 侧由 [d3TimelineMath.ts](../../apps/web/src/lib/d3TimelineMath.ts) `CINEMA_BIPOLAR_PALETTE` 1:1 镜像），暗色全局 Tooltip 统一为黑曜石 `#141518`（`1px` `white/14%` 描边），工作台全面禁绝原生浏览器灰色 `title=` 弹窗：

| 面板 / 组件 | 落位与状态 | 视觉形态与核心数据 | 交互与防误导机制 |
| --- | --- | --- | --- |
| **横向叙事弧线导读条** (`DirectorAffectiveBlueprint mode="document"`) | 编导稿 Tab 顶部（仅 `arc_beats >= 2`） | 约 `110px` 高单条横向 `MonotoneX` 规划张力曲线 + `01..0N` 幕节点 + 规划留白虚线 + 弧型/幕数/总时长 | **100% 纯规划态**（不拉取成片 `storyboard`，永不显示实测与“未达预期”）；自动剥离正文旧版冗余 `mermaid` 流程图；点击节点平滑滚动定位至正文对应幕 |
| **#1 24×24 结构矩阵** (`DirectorAffectiveBlueprint` 左翼) | LiveBench 成片右侧 `情绪蓝图` | 24×24 RAM-4 自相似热力方阵（`p12→p98` + `gamma 1.65`，冷钢蓝→香槟金→柔光象牙）+ 顶/左 5px 显著度加权 OKLab 主色条 + Foote 转折菱形 `◆` + 首尾呼应虚线框 + 底部单行图例 + 右上纯分值（`92%`） | **十字聚焦压暗**（悬停格 `100%`、对角镜像虚线格 `0.35`、同行/列 `68%`，其余 `22%`）；左侧 `createPortal` 人话浮卡标出双幕标题、6 类语义标签（拐点/播放头/首尾呼应/同幕一致/跨幕相似或反差）与镜像解释；`ssmGeometry` 与 `currentSeconds` 解耦仅算一次；点击任意格/色条直接跳播 |
| **#2 情绪象限 Mood Map** (`DirectorAffectiveBlueprint` 右翼) | LiveBench 成片右侧 `情绪蓝图` | 清晰十字直角坐标轴（`↑ 张力 0/5/10` × 冷暖调性）+ 4 个无重复象限名（`紧绷 / 高燃 / 沉静 / 舒缓`）+ 纯净无填充玻璃等高线 + 规划虚圆 `◌` 虚线折线 → 实测整幕均值实圆 `●` + 碰撞散开 `01..0N` 标号 + 底部单行图例（标明 `整幕均值`）+ 右上纯分值（`4.1/10`） | **与底部时间轴解耦**（不随播放跳动、点击幕点不拖拽底部主轴，明确表达整幕均值维度）；移除 59 点高噪黄色毛团轨迹；`phaseGeometry` 与 `currentSeconds` 解耦仅算一次；点击任意幕节点在最顶层（`z-[120]`）发起带 2D 坐标的修订批注 |
| **节奏建议 Pacing Notes** (`DirectorAffectiveBlueprint` 下区) | LiveBench 成片右侧 `情绪蓝图` 底部 | 中英双语具体物理归因卡片（标注 `整幕均值 9.0 → 2.7`，区分整幕均值与地平线单点极值） | 点击直接定位该幕并弹出修订批注框 |
| **#3 情绪主轴 + 5 维中脊** (`CinemaMasteringDeck`) | LiveBench 展开态底部左侧主区 | 36px 播控脊（左：悬停幕徽标 `Act NN` + `情绪张力 X.X/10 · 阶段`，右 5 维：`故事 · 动效 · 配乐 · 人声 · 呼吸`，`呼吸 < 45%` 暖金轻提示）+ 真像素 `railWidth × horizonHeight` 45° 斜纹缺口情绪曲线 + 3 类防碰撞结构锚点 + 8px 磁力吸附 | **按幕边界增量同步**：同幕内 Hover 仅本地更新 Arc 读分、激光线与右侧声场表（零上行重渲 `WorkbenchPane`），**仅跨入新幕或移出时**通知右上编排镜切换对应幕；聚光层走纯 GPU `transform` 无 Layout Reflow；点击锚点或横拖选段直发批注 |
| **单排密集横向胶片带** (`CinemaMasteringDeck` Band 2) | LiveBench 底部主轴下方 | `h-[48px]` 单排 `flex-nowrap` 密集横向胶片条（`videoFrameSampler` 108 横 / 84 竖帧采样池，单格 `26px` 横 / `18px` 竖，零纵向堆叠）+ 上沿同步星座图 | 悬停底部主轴时胶片带静态零闪烁（`useMemo` 冻结且复用内存 `stripFrames` 零 `<video>` 二次解码）；双击整幕直发批注 |
| **28 格母带 PPM 声场表** (`CinemaMasteringDeck` 右侧) | LiveBench 底部右下角 `声场 / MIX` | 居中「声场」标题 + 左侧 `0 / -6 / -18 / -36 dB` 刻度与像素对齐 `-6 dB` 细线 + `人声 / 配乐 / 音效` 3 柱 28 格同色系 OKLCH 色相/彩度渐进 LED（`opacity: 1` 无 alpha 衰减、锚定电影冷暖双极）+ 播放态 Broadcast Peak-Hold 峰值保持浮标 | Hover 时随光标实时联动预演三轨电平（暂停态 Peak-Hold 同步派生，彻底消除 `useEffect → setPeakHold` 级联双渲染）；悬停声场柱弹出含 16 段 `MonotoneX` 对数频谱与人声区参照线的暗色诊断卡；单击带声场快照发起批注 |

---

## 7. 渲染与算法债修复记录

本轮在交付 D3 电影蓝图（`d3-contour` / `d3-shape`）的同时，彻底清偿了 4 项关键渲染与数据诚实性债务，并无缝衔接最新基线收口（`49696729` / `c363b63c` / `f9ce2255` / `f2d001ec`）：

| 编号 | 根因问题 | 本轮修复方案 |
| --- | --- | --- |
| **问题 A** | `CinemaMasteringDeck` 原以归一化 SVG `viewBox="0 0 100 H"` 非等比拉伸渲染 45° 斜纹缺口差值带，宽屏/窄屏下斜纹角度严重拉扁失真 | 通过容器实测真像素 `railWidth × horizonHeight` 建立 1:1 像素 SVG 坐标系与真像素 `<pattern>`，确保任意视口宽高下 45° 斜纹始终锐利等距 |
| **问题 B** | `plannedEnergyCurve` / `plannedValenceCurve` 原按幕边界分段阶梯硬切，导致预期线呈锯齿方波、在幕切点制造虚假跳变与差值阴影 | 改为提取每幕中心点作为控制节点，结合起止边界经 Fritsch-Carlson `MonotoneX` 平滑插值生成连续自然的 2D 预期曲线 |
| **Plan-Actual 污染剥离** | 旧逻辑在聚合实际情绪曲线时局部回落或混入了规划字段，造成「实测向计划靠拢」的自证偏差 | 物理拆分 `planned`（纯 `DirectorLedger` / `arc_beats`）与 `actual`（纯 L1 音画多模态实测），严禁跨通道互相填充 |
| **旧片零伪造 + 浏览器帧采样降级** | 历史旧片既无 `arc_beats`/`emotion_valence`，也无后端 60 帧 OKLab 序列，强行绘制计划线或空色环会误导用户 | 缺失规划数据时严格保持 `planned = null`（零伪造计划线、零虚假差值带）；缺失后端 60 帧色带时自动经前端 `videoFrameSampler` 抽帧像素平滑降级渲染真实 `MovieBarcode` 色环 |

---

## 8. P0（本轮已交付）与 P1 分期规划表

| 分期 | 范围 | 核心交付物 | 状态 |
| --- | --- | --- | --- |
| **P0** | RAM-4 核心模型与 L1 传感器 | RAM-4 2+2 模型、Reagan 6 弧 + `steady` 豁免、24×24 SSM + Foote Checkerboard Novelty、4 条代码化护栏、60 帧 OKLab 与 `color_telemetry`、三处消费出口 | **已交付** |
| **P0** | L1 OKLCH 电影色彩管线 | 修复 `CuratedLook.to_composition_style()` 丢色、`styles.py`/`styles.ts` OKLCH Tinted Neutrals + 谐和 `accent_secondary` + `tone_cool`/`tone_warm` `@theme` 槽位 | **已交付** |
| **P0** | 极简 LLM 接口纪律 | 0 新工具、仅 3 个可选字段（`arc_beats` / `emotion_valence` / `accent_secondary`）、0 条 `video_editor.j2` 禁令 | **已交付** |
| **P0** | D3 Cinema Blueprint (`#1 #2 #3`) 与 LiveBench 收口 | 编导稿 Tab 可收折 `DirectorAffectiveBlueprint`、LiveBench 右侧 `文稿 \| 情绪蓝图` 双联蓝图（`d3-contour` / `d3-shape`）、2D 偏差矢量 `@mention`、问题 A/B 修复与 Plan-Actual 剥离、Studio 三层色彩边界契约、`49696729` 顶栏/文稿/编排镜收口 | **已交付** |
| **P0.5** | Story 因果脊柱 + 纯物理 `Story` 融入 `Arc` + `review_video` 闭环 + LiveBench 精修 | ① 吸收 `StoryEngine` (arXiv:2609.33627) 与 *Quantifying Information Gain in Narrative Stimuli* (OpenReview 2025/2026) 思想，在 `DirectorBeatOutline` / `SceneMaterialPlan` 增设可选字段 `causal_shift`（“但是/因此”状态跃迁），补齐 `Story × Emotion` 的叙事因果半边；② 后端 `director_score.py` 计算纯物理 `story_drive`（口播信息流 + SSM/切点转折脉冲 + 实测效价跃迁，零 Plan 污染）并直接并入实测 `Arc`（`arousal`）与 `measured_samples[].story`，前端 `buildEnergyCurve` 彻底移除 `plannedBeats` 实现左右读数严格同源；③ `review_video`（`video_turn_seats.py` + `reviewer.j2`）正式接入 `affective_model` 实测诊断与 `HIVE` 观众视角盲测，实测高潮塌陷或冷暖脱节且与视频观感一致时首审判 `needs_polish`（绝不乱 `blocked`）；④ 彻底删除 `/render-mp4` 超时静默退回静帧盲审及废弃 `review_proxy`，`render_timeout_seconds` 提至 `28800s`（8 小时）并取消 Render HTTP 超时兜底 60fps 影视级渲染，且 `review_video ↔ export_video` 命中 `scene-cache` 增量缓存；⑤ `programs.py` 补全 `ctx.libs.TSL` 原语清单并明示 `WebGPURenderer + TSL` 与 `WebGPUPathTracer` 能力边界；⑥ 修复双语字幕齐平与克制高亮、框选胶囊仅在 `Select` 模式顶部显现、8px 像素级时间轴磁力吸附、按真实 L1 标尺标定的 `★ 峰值` + `偏平 · 差值` + `留白` 三锚点、Retina 高清接触表（`384×216`）、创作者化蓝图精简文案、右侧面板默认加宽（`38% · 360–460px`）及竖向拖拽分割条 | **已交付** |
| **P1** | 声学调性维度升维 | 12-bin Chroma 调性/大小调轮廓分析（纯 NumPy `<15ms`，干净配乐 `audio_profile` 优先 + 成片 MP4 音轨回落），为纯器乐与配乐高潮提供真实的听觉 `Valence` 物理信号 | **已交付** |
| **P1** | 架构审查 Batch 1 全链路加固 | ① 修复 `run_preview_director_review` 与 Mode 2 `review_video` 透传 `affective_model`（含 `causal_shift`）并严格以 `steady`-豁免 `ssm_summary` 覆盖原始未豁免结构；② 统一 `in_vacuum` 后端 `arousal` 削减、`motion_norm` 与前端中脊口径、2D `@mention` 统一 `0–10` 标尺及地平线区间均值差；③ `story_drive` 升级为有/无口播自适应权重 + 变化率主导；④ JS `ctx.theme` 全量透出 `accentSecondary`/`toneCool`/`toneWarm`/`line`，并明确 `WebGPURenderer+TSL` vs `WebGPUPathTracer`（0.5× 导出预算）选型边界；⑤ 激活 `sync_miss` / `breath_unfulfilled` 哨兵并允许 `arrange_music` 缺省从 `DirectorLedger`/`arc_beats` 推导克制四分轨起伏；⑥ `dev_worker.py` + `worker.py` 落地白名单过滤与 `SIGUSR1` 优雅排空防 60fps 导出断连；⑦ 风格帧真实 OKLab 主色经 `ProposalFrame` 透传给编导稿蓝图 `seedSwatches`（不偷偷篡改像素色温）、编导稿移除重复 `<StyleFrames />`、砍除跨幕伏笔 `Arc Diagram`（保留 SSM `bookend_echo` 轻量「首尾呼应」徽标）、修复短幕中点采样与 `d3-contour` `<clipPath>` 裁剪及 LiveBench `UI_GUIDELINES` 细节 | **已交付** |
| **P1.5** | 60fps 真片实测闭环 × L1 反 PPT 传感器 × LiveBench 可视化定稿 | ① 自然 2 句用户 Prompt 跑通 45.35s 1080p@60fps 样片《Carbon: Graphite vs Diamond》（0 次 worker 重启、`/prepare-export` 1.435s 100% 命中 `scene-cache`、`verdict=ready`）；② 针对实片暴露问题落地：显著度加权 `barcode_hex` 修复暗场黑条、短时真空中点样本注入、L1 反 PPT 确定性传感器（`canvas_competes_with_narration` / `subtitle_copy_duplication` / `repeated_layout_template`）、`reviewer.j2` findings 扩至 5 条、`director_score.py` `_clean(..., 640)` 防半词截断与物理数字 `cause_hint`；③ LiveBench 全面定稿：24×24 高对比热力结构矩阵取代重复节奏环、玻璃等高情绪象限 + 右上实时总结 + 卡片外露单行图例 + `createPortal` 视口防裁切人话浮卡、5 维实时中脊（新增 `呼吸/Clarity`）、单排密集横向胶片带（108 帧采样池）、28 格多段渐变母带 PPM 声场表（`0/-6/-18/-36 dB` 刻度 + Peak-Hold）、四大可视化统一悬停聚焦压暗、全局深色 Tooltip `#141518` 与工作台清零原生灰色 `title=`；④ 编导稿 Tab 彻底隔离为约 `110px` 纯规划态横向叙事弧线导读条并移除正文冗余 Mermaid 流程图；⑤ 全站双极电影色从源头 `styles.css`（`--aui-warning: #efb44c` / `--cinema-cool: #4f8fa6`）与 `CINEMA_BIPOLAR_PALETTE` 单源统一 | **已交付** |
| **P1.6** | 独立审稿验收闭环 × 渲染缓存 GC/复用 × L1/RAM-4 标定 × LiveBench 零冗余重渲与 6 步导览 | ① 自然 Prompt 47.4s 1080p@60fps 实片《Leidenfrost Effect》v1→v2 全闭环验收（`verdict=ready`、`/prepare-export` 2.54s 100% 命中 `scene-cache`）；② 渲染缓存 LRU+TTL 自动 GC（`cache-gc.ts`）与启动孤儿目录清扫、转场重叠窗切片缓存复用（`expandTransitionCacheRanges`）、PyAV 零 Chrome 抽帧（`extract_preview_focus_frames_from_mp4`）、8 核宿主机默认并发收敛防 CPU 打满与 Metal CDP 光栅化实证回退；③ 分句级 `voice_generation_forbidden` 守卫、`WebGPURenderer.renderAsync`+空白 `<canvas>` 无条件审计、重复版式阈值 `bc>=2`、RAM-4 显著度暖度/面积主色/中位数效价中心化/抗压低配乐能量/同级留白子幕隔离与 `sfx` 角色识别；④ LiveBench 蓝图去噪、OKLCH 声场表、交互式文稿 `◆` 节点与零冗余重渲（Mood Map 解耦与去毛团、Structure Matrix 完整语义浮卡、`phaseGeometry`/`ssmGeometry` 脱离 `currentSeconds` 仅算一次、`stripFrames` 内存直读止住 Hover 反复 `<video>` 解码、按幕边界同步右上编排镜、同步派生 `effectivePeakHold` 消双渲染并保持 Hover 实时联动 MIX 声场表、`RegionNotePopover` `z-[120]` 置顶）；⑤ 展开态 Spotlight Tour 升级为 6 步全区导览（编排镜 → 文稿与 `◆` 节点 / 节拍表 → 自动切入情绪蓝图 → 情绪主轴 → 连续胶片带 → 三路母带声场表） | **已交付** |
| **P2** | 公开分享页 Film DNA 海报 | 在公开分享路由 `v.$token` 生成可下载的 **Film DNA** 电影基因海报卡片（融合 MovieBarcode + 情绪签名 + 制片规格） | **规划中（P2）** |
