# 下一代视频引擎与创作主规划 · 四维正交架构与并发泳道

> 当前施工合同 · 更新于 2026-12-01。排期入口见 [PROGRESS §0](../PROGRESS.md)。作品与工具的长期约束见[作品模型](../VIDEO_PROJECT.md)、[渲染合同](../RENDERING.md)、[Agent 合同](new-agent.md)与 [Chat 架构](../CHAT_ARCHITECTURE.md)。

## 四层职责

| 层 | 导演可以控制什么 | 独立变化的边界 |
| --- | --- | --- |
| HTML/WebGL 渲染与动效内核 | 将结构化场景、固定素材和逐帧参数编译成可随机定位的画面与声音 | HTML 是编译产物。作品身份、对象、时间窗和撤改留在不可变的 `CompositionVersion` |
| FCP 多轨原子时间轴与 Word Ruler | 在视觉、人声、字幕、音乐、音效轨上独立落位。可用 Zero-Voice Hook 开场、用 Show-Don't-Tell 留白，做 J-Cut/L-Cut、跨幕连读，也可让一幕或一个文字对象精确踩词 | Scene 标记叙事范围。作品时间用版本 timebase，源时间用 90 kHz 整数 tick，帧号在编译时量化 |
| Style System v2 | 借鉴 Opus Agent 的美术指导包。`Auto` 依据素材和创作意图选画风，`Add style` 让用户补充参考。包内记录生图媒介、字体、调色、光影和运动质感 | 同一画风可以做不同构图、声画节奏和字幕密度。布局、切点、配乐及是否说话由导演逐段决定 |
| 导演总账本、Skills 与视觉自检 | 在既有 `creative_state` 保存创作意图、用户决策、素材证据、待修对象与审片结果。7 个 Skill 经原生工具执行，现役审片读取所选历史 Output 的 3×3 Contact Sheet | 现有 Chat、版本、费用授权和导出作业各自保有身份。所有内容变更经 `apply_composition_edits`，不引入 Workflow/Graph/Run 表 |

用户在对话中定方向，在画面上框选对象，通过中途拍板卡与版本对照精修。多轨时间轴供工具操作，Workbench 保持直接操作画面的入口。

## 依赖与并发

```mermaid
flowchart TD
    A["Phase 0A · Motion 14 / D3 7 / Three.js"] --> B["Step 0B 已定 · 自研画面内核 + HyperFrames 混音核"]
    A --> F["支线 · FCP 原子落位与统一词尺"]
    A --> Q["支线 · 现有输出抽帧与 Contact Sheet"]
    B --> K["0.5 天闸口 · 冻结 HTML 运行时薄契约及样例"]
    K --> R["泳道一 · Render 内核与音频"]
    K --> W["泳道二 · Web Live iframe 与对象反查"]
    K --> S["泳道三 · Style v2 与蒙版卡点原语"]
    F --> D["导演账本与 7 大 Skills 联调"]
    Q --> D
    S --> D
    R --> T["Composition 级编号色块模板工具"]
    F --> T
    S --> T
    T --> P["Phase 4 · 标杆片与公开模板"]
    D --> P
    W --> P
    R --> P
```

FCP 支线以现有 Composition 和编译器验收。自检支线从已有可播放输出取样。两条支线均独立于渲染和混音底座。Step 0B 选型已定，下一道闸口用半天锁定运行时包入口、资源清单与 digest、对象/幕 ID、统一时钟与 `seek(t)`、音频总线及 iframe 消息的版本和错误语义。用同一最小样例验证时间、对象与资源可在三个消费者之间往返。

**三条防返工红线**

1. 生产 Render 接口与 Web Live 播放桥须等薄契约冻结后开工。冻结期间停止扩建旧 Remotion MotionBlock、motion-kit 和 `@remotion/three`。
2. 薄契约冻结后，Style v2、蒙版与卡点原语才绑定运行时能力。保留既有风格版本回放，不向旧预设追加临时 `style_dna`。
3. 新内核、混音、词尺、风格、自检、实时精修和编号模板工具共同验收后，才批量生产标杆片及公开 `Use template` 卡。Phase 0 仅做一支技术验证片。

## Phase 0 · 渲染、混音与动效选型

**画面采用自研极薄内核。** 宿主按 PTS 定位，实测偏差为 0 帧。分段滑窗在窗口移过后回收帧资源（GC），多个 Chromium 页面并行抓帧。缓存以幕为单位，按 `scene_digest` 复用未变片段。生产依赖排除 `@hyperframes/producer` 及其 `studio-server`。

**混音直接复用 Apache-2.0 的 `@hyperframes/core` 与 `@hyperframes/engine`。** 预览与导出共享 Web Audio Graph 和零前瞻 `worklet-compressor`。`adelay` 用一行修正按采样数对齐延迟。宿主保留 `encodeBaselineMp4` 和 `verifyAudioWindow` 封装，在 macOS Seatbelt 或 Linux 无网 Sidecar 中使用完整标准 FFmpeg。TTS、ASR、`@repurposer/sound-engine` 和 36 条 CC0 Foley 继续提供固定声源。

**动效与 3D 主栈全部采用 MIT/ISC 许可。** Motion 14 负责通用动效与嵌套时间线抢占，D3 7 负责地图、力导向图、层级布局和 Voronoi 图，Three.js 负责 3D。宿主为内置 AE 纯数学函数 `wiggle`、`overshoot`、`followDelay`、`speedGraph` 提供时钟和所需随机种子，使同一帧可重复求值。Anime.js v4 在 R3/R4/R5/R7 高阶用例失效，退出主栈。Babylon.js 因 9.3× 包体开销退出 3D 选型。WAAPI 仅用于宿主可暂停和定位的局部 CSS 动画。`GSAP MorphSVG` 仅列为带孔复杂图标变形的候选，是否启用取决于 R7-MIT 子路径补测及法务结论。

**生产验收**沿用同一支 15–20 秒验证片，深测所用完整 API。九帧乱序 seek 须与顺序导出像素一致，并核对音频窗口、内存与磁盘上界、资源白名单和断网隔离。重度 3D 透射幕单测显存与每帧成本，常规 CPU 幕单测文字、图表和合成的帧时与并发量，两类分别预算。[自研画面内核实验](../experiments/mg-render/native-css/REPORT.md)

## 时间轴与导演支线

`create_video.shots[]` 的任一幕可省略旁白。单幕旁白和 `slot_blueprint_v1` 的原有填槽仍有效。自由落位时，`insert_audio` 接收项目内固定快照、`narration_alignment_id`、作品起点和可选源裁剪窗，将一次连续录音放在 `trk_dialogue`，其 `scene_id=None`。需要时用 `captions=true` 同次建立全局词级同步字幕。未占用的人声时间窗自然留白，局部视觉替换与删除保留全局音轨和字幕坐标。

`inspect_clip(clip_id, include_word_timings=true)` 在所选版本返回句词的作品绝对秒数、相邻词间隙及可供 BGM 闪避的说话区间。源可来自固定的 READY/ALIGNED 配音词轨，也可来自上传播客音频、口播视频的 ASR。以裁剪后的源窗、播放速率和实际落点统一换算。导演可以取单词起点落文字、按全片词轨铺字幕，或把画面提前/延后若干毫秒。字幕与读尺共用同一组词边界。对齐记录中插值的词保留标记，闪避区间只取有声学边界的词。需要压低配乐时，将区间的绝对起止秒数传给 BGM Clip 的 `edit_audio_clip.duck_windows`。历史版本可依原数据回放。

现役 `review_video` 由用户显式 `@output` 选定已交付文件。默认以 PyAV 抽每幕稳态中点，3×3 图格标记实际幕与时间，多于九幕分页；定点和单幕动作审阅使用单帧高清图。审片员结合执行时间轴的幕长、人声覆盖和视觉层次评估，硬缺陷建议优先修复重出，审美建议由用户选择。导出成功仍在同一事务结算并自动交付。交付前自动阻断门独立排在 Phase 2B，待新渲染内核、按幕缓存及重渲授权和计费边界就绪后复用同一观察与审片内核。**0.2 秒是抽帧拼图性能目标**，需记录输入大小、冷热缓存与实测耗时。导演看图检查黑屏、文字溢出、对比度与画中画遮挡，命中问题回到指定版本和对象修正。转场、词同步与听感用短窗回放核实。

本地基准使用 Apple M2、PyAV 17.1、H.264 30 fps / GOP 30，每幕 1 秒。横屏 1920×1080 和竖屏 1080×1920 各测 9、16 幕。最终一轮每组各 10 次新进程首跑和 10 次同进程强制重算，抽帧拼图冷 / 热 p95（ms）分别为横 9 幕 102.2 / 75.8、横 16 幕 187.1 / 140.3、竖 9 幕 99.6 / 86.0、竖 16 幕 176.2 / 153.5。9 幕冷存证从 9 次写入降至 1 次，16 幕从 16 次降至 2 次。对象 I/O、PCM 检查和模型调用另计；200 ms 仍是样本性能目标。

| Skill | FCP / AE 导演要点 |
| --- | --- |
| generative-motion | 用可 seek 的曲线、延迟与镜头层次组织视觉运动 |
| brand-promo | 用静默开场、产品特写与独立旁白建立品牌节奏 |
| kinetic-launch | 让蒙版、音乐强拍、速度曲线和剪切点分别可调 |
| text-animation | 将原生文本片段落到词边界，保留可编辑文字与字形动效 |
| knowledge-explainer | 允许一句跨图解与证据镜头，为阅读留白 |
| vlog-editing | 用原声 J/L-Cut、环境声与跨幕旁白衔接现场 |
| talking-head-video | 按实拍 ASR 读词剪停顿，让 B-roll 盖在连贯口播上 |

## 薄契约冻结后的三条泳道

- **Render** 将 `video-spec` 编译为受控 HTML 资源包，正式导出走服务端隔离 Chromium 与 FFmpeg。2–8 秒模块可按幕缓存，`scene_digest` 纳入影响该幕输出的全局音画窗口、转场、资源、运行时版本。验收比较局部重编与全片重编。局改导出的性能目标为 5–8 秒。历史 Remotion 版本继续按固定引擎回放。
- **Web Live** 以 `sandbox="allow-scripts"`、断网 CSP 与受控 `postMessage` 接入同一运行时包。播放、暂停、seek 与画面框选均带版本身份。反查返回幕与语义 `object_id`。验收同一帧在预览与导出的时钟、坐标和层序一致，编辑预览无需等待正式导出。
- **Style v2 与蒙版卡点** 将美术指导包映射为字体、生成媒介、色彩、光影与动效参数。布局由画面内容决定。蒙版、关键帧、节拍锚与词锚可独立编排。同一时间轴换风格须保留剪点和人声。同一风格须可创作播客、静默快剪与混合编排。AI 抠像 `extract_subject` 暂缓，当前五支参考片均未要求。

## Phase 4 前置 · Composition 级一键数字色块脱敏模板

输入为任意已授权的固定 `CompositionVersion`。按作品时间、轨道层序、稳定对象与槽位路径确定性编号 `1..N`，包含嵌套布局、画中画、蒙版内素材及重复引用。生成与槽位纵横比匹配的编号莫兰迪色块底图，按槽位替换可换视觉媒体。保留 **100% 原时间线、层序、蒙版、裁剪、变速、关键帧、转场及各音轨编排**。同版本重跑的编号、映射与蓝图摘要一致。

一个操作从同一份已脱敏映射生成模板演示片与可公开的 `slot_blueprint_v1`。验收以源版本对照导出帧、轨道与音轨时间窗，并用新用户填槽重建。公开包只包含许可公开的字节与参数，移除私有快照 ID、位置、URL 和私有嵌入内容。色块只覆盖视觉槽位。保留的录音、配乐、文字与内嵌图像亦须具备公开资格。有隐私、许可缺口或不可展开的私有媒体时给出具体槽位与原因，保留私有预览，待替换或取得授权后再公开两项产物。既有蓝图和模板实例化继续按 v1 合同读取。

## Phase 4 · 标杆成片与公开卡

五个首页 Tab 的样片按同一套导出、自检和脱敏门禁交付。优先制作 motion-design 动态设计师 Showreel、split-match 圆形蒙版快剪、9:16 探店双屏 Vlog（A-roll、画中画、kodak_warm、胶囊字幕）、9:16 视觉化口播（ASR 去停顿、karaoke_focus 与轻推镜），按需刷新 product-promo、vlog 和 swiss-grid。商业宣传、社论方版和动态文字宣言可保存为公开模板，卡片经 `showcase_demos.template_reference` 与 `TemplateFillDialog` 指向确切版本，跨用户访问限于该公开版本。`Use prompt` 继承可覆盖的风格起点。实拍类卡标明素材数量，提供可随卡使用的免版权体验素材。
