# 视频编辑与局部预览

Agent 组织像素视觉（`VideoObject` / `ImageObject`）、统一全能 HTML 舞台（`ProgramObject`，承担全部场景动效、标题与排印）、调整层（`AdjustmentObject`）、四总线音频（`AudioObject` / `SpeechObject`）与全片唯一结构化字幕轨（`Timeline.subtitles: SubtitleTrack`）。工程自带空时间线，首稿与局部修改均经统一编辑工具（支持扁平单条或 `items[1..64]` 批量原子写入）保存新版本。

> Status: Chat 修订现行，精确编辑验收开放。作品模型见 [VIDEO_PROJECT](VIDEO_PROJECT.md)，渲染见 [RENDERING](RENDERING.md)，当前引擎与创作主规划见 [下一代视频引擎与创作主规划](tasks/nextgen-video-engine-and-creation-plan.md)。

## 1. 编辑入口

普通新片按[创作确认协议](CHAT_ARCHITECTURE.md#4-页面与交互)过稿。独立请求按指定操作执行，单次调用可包含用户要求的一批素材。素材报价允许用户改写后重报，同一操作的已有回执优先复用。版本携带[批准稿与工程版本依据](VIDEO_PROJECT.md#批准稿与工程版本)，音效落轨与模板实例化同样遵守。

[风格帧](VIDEO_PROJECT.md#批准稿与工程版本)由同一 Chat 并发试排（`render_style_frames` 支持批级/帧级 `@theme` 色板与可选同源 L1 `SubtitleTrack` 单/双语字幕预览，样式上限与 `set_subtitles` SSOT 对齐 `background_radius <= 999` / `line_height <= 2.5`，以及 L1 `dom_telemetry` 暗区/撞字/竖屏底部 22% 侵入与 Canvas/WebGL `subtitle_canvas_clash` 像素穿帮检测）。用户直接说改图意见，导演从当前提案读回原图、素材选择和程序。提案预计时点只定位构思，不是工作草稿的精确帧号。改图保留旧消息，开拍时从获批画面展开镜头、动作与声音（连续实拍主干可用 `set_sequence` 一次原子无隙排轨并输出 `source_s → timeline_s` 映射与分镜 `crop`，叠加视觉与程序舞台支持声明式 `enter`/`exit` 揭幕、`scale_pop` 动势、原位抠像精准对齐 `match_clip_id`、全屏 `>4s` 静图 `still_warning`、精确正圆 `pip_circle_*` / 柔边圆窗 `pip_soft_*` 与语义 `clip_id` 同轮联调），再在正式预览中复核。

在同一 Chat 指认作品、版本、目标对象或时间范围。用户有明确引用时服务端必须钉该目标；定位有实质歧义时先问。修订基于当前版本，检查 owner、来源权限、时间窗、对象与 base_ref，通过唯一内容写口保存新的不可变 CompositionVersion。旧消息与交付继续打开原来钉定的版本；过期编辑请求保留冲突语义。

画面、声音与全片结构化字幕可以独立修改。播放源码必须可流式读取和寻址；字幕与口播选段依赖真实 ASR / 旁白词级时间。全片字幕统一存储于顶层 `Timeline.subtitles`（`SubtitleTrack`，已彻底退役逐条独立 `TextObject` Clip 与画布文字点选）：由 `set_subtitles` 一次跨全片所有对话轨拼词轴对齐单/双语字幕（支持广电标点清洗 `format_caption_punctuation`、`**关键词**` 双行内联高亮与可选行 1 `karaoke=true`），渲染端走 `apps/render/src/html-runtime/subtitle-layer.ts` 确定性渲染（全局锁定统一字号、双语副行按画布短边 `2.5%` 兜底、对称安全区、CSS 反向 `[v,h]` padding 自动纠正与胶囊左右弧帽安全留白、行级合并 `Range` 收缩贴合防 `text-wrap: balance` 宽空边、任意半透明 `box`/`pill` 底板正交启用 `backdrop-filter: blur(14px)` 与柔和 `0.18` 边框、区间严格 `[start_s, end_s)` 互斥零重影，且 `scene-cache.ts` 按场景重叠字幕与样式精确入哈希确保局部重渲染零陈旧缓存）；极端创意字幕可设 `render_mode="program"` 由 `ProgramObject` 直读 `ctx.subtitles`。3D 舞台支持 `search_3d_models` 零积分自主检索并导入离线 `.glb` 模型（经 `ctx.models[id].clone(targetSize)` 自动归一化加载），并以 **Studio WebGPU 一等标准**原生支持 Three.js `0.188.0` TSL 节点着色器（`ctx.libs.THREE_WEBGPU`/`TSL`/`await ctx.getWebGPURenderer()` 自动探测硬件 WebGPU，无卡环境自动回退 WebGL2）、双模物理路径追踪 **`ctx.createPathTracer(renderer, opts)`**（`WebGPUPathTracer` + 离线内联 `1.8 MB` Intel `OIDNDenoiser` + `pt.featherCanvas()` 物理软影羽化）、后处理（`UnrealBloomPass`/`BokehPass`）与 4 档统一 HDR 影棚光场预设。`extract_subject` 支持按源区间 `[start_seconds, end_seconds]` 本地零积分抠出透明前景（返回从 `0.0s` 起播的无声 WebM 并回报归一化 `subject_bbox` 占位区间）；`preview()` 除常规碰撞外同步按动态 `safe_zone_profile` 检出 9:16 平台安全区越界（`feed_safe_zone`）与全屏静态挖洞遮罩（`fullscreen_hole_mask`），且右侧审片台竖屏监看与 `/ops` 社媒发布台共享单源平台安全区与交互式真机手机预览组件（`PlatformPhonePreview` / `PlatformSafeZoneOverlay`），局部预览 `project_video_scrub` 同步裁剪并重映射字幕时间窗。`inspect_timeline`（支持 `version_id` 查看任意历史版本并附精简 `subtitles` 摘要）与 `inspect_clip`（支持单条 `clip_id` 或批量 `clip_ids[1..24]` 读取 `ProgramObject` 源码、全属性动画与音频 `audio_profile`）投影当前状态；`update_visual` 负责静态布局/变换（`x`/`y`/`scale`/`rotation`）与 J/L-Cut（`audio_lead_seconds`/`audio_trail_seconds`），`animate_object` 负责全属性关键帧与动效预设，`trim_clip` 支持单条或 `items[1..64]` 批量裁切及延长无动画静态图片/程序/调整层，`remove_clip` 仅从时间线移除片段并返回 `media_preserved: true`（底层项目素材与快照保持完整），`set_mask` 支持几何蒙版与跨层 AE Track Matte（`shape="matte"`），`insert_adjustment` 支持跨多镜头调整层与 Power Window 局部调色。增删或移动关键帧、更换缓动、蒙版与跟踪均需对应的帧级验收。

参考视频须先固定为项目 SourceSnapshot。探测结果提供采样画面、估算切点和可辨识的音轨结构，实拍或三维资产的可复刻程度由画面证据与用户提供的源素材决定。缺少视觉空镜时可检索并导入许可明确的图片或视频。导入保留来源、署名和内容摘要；候选本身不占时间线。

## 2. 分镜和局部预览

成片批注与连播复看的目标见[制片原则第九条](DIRECTING.md#9-在看到问题的地方直接给意见)。[任务 F、G](tasks/directing-and-review.md)在下列现有能力上施工。

成片与实时草稿在右侧 LiveBench 工作台共用两态审片交互：默认收起态为纯净全宽播放、进度条悬停帧预览与画面点选/拉框（底部「拖拽框选 · 指哪改哪」提示条默认展示、hover 进画面平滑滑出避让）；桌面展开态跨全画幅（9:16 / 16:9 / 1:1）呈现**「上层语义平面 + 下层宏观地平线」双平面导演总谱**（默认下区占高 `40%`）——上区紧贴视频主舞台，右侧顶部常驻随播放针与悬停联动的 **实时编排镜（`LiveChoreographyLens`）**（接通 5 信号故事角色与暖金张力分、完整无截断导演思路、Visual Look 色板锚点与仅保留真正细粒度手写子动效的可点胶囊），下方接 Opus Clip 连续逐字文稿（官方 AffectUI 阶梯：普通词 `62%`、重音词加粗 `90%`、单 GPU 暖金活动框、可点击 `0ms` 留白呼吸符与 4px 协同锚点；无口播纯视觉片自动切换为可收折的 **视觉节拍表 `VisualBeatSheetPanel`**）；下区以纯 AffectUI 单色 + 暖香槟金（`--warning`）渲染两端对齐 `36px` 播控中脊（左显实时呼吸 `情绪张力 X.X/10 · 阶段`，右显实时 `故事 / 动效 / 配乐 / 人声` 四信号占比）、**全高 5 信号 `MonotoneX` 情绪地平线**（叠加「导演意图 vs 实测」斜纹缺口差值带、1D 弹性防碰撞结构锚点 `★ 峰值` / `偏平 · 可拉升` / `0.Xs 留白` + `1px` 导引线、`0ms` 真空缺口与音效瞬态针）、上沿同步星座图（`◆/○/▏`）、精装内边距暖金描边多帧真彩接触表（局部像素变率 2-pass 密采样，竖屏 44 帧 / 横屏 28 帧），以及右侧 **3 柱 16 段实时精密声场台（`人声` / `配乐` / `音效`）**（25fps 实时跳动，悬停展示 `storyboard.audio_mix` 真实声学参数与 16 段对数频谱轮廓，单击直接带声场快照批注）。后端 `/storyboard` 顶层只读挂载 `director_score` 与 `audio_mix`（零改 `presentation_digest`），词级时间优先采用校对后 `Timeline.subtitles`（含 `emphasis` 标记），缺省时按成片或草稿口播词轴换算；单击字词精准跳播，拖选词句、点击锚点/声场柱或横拖地平线立即弹出统一浮层批注框（三行齐边对齐、回车攒单进 Composer 或 `⌘↵` 直发，支持多框选组合 `@mention` 与全站统一 24px 单行引用芯片，并与 Composer 双向同步 `① ② ③` 编号导演标记栈）。同作品存在更早版本已导出成片时，顶栏按需提供零卸载瞬切 A/B 对比（按住钮或 `B` 键）与左右分屏卷帘。

分镜与节奏按需加载，不新增第二份可编辑时间线状态。历史版本从原消息链接回看并自动起播，任何画面、声音、配乐、字幕与节奏修改均通过带结构化 `@mention` 上下文的 Chat 对话交由原生编辑工具执行。Output / Draft 的 region mention 提供帧时间、源像素与归一化选区，服务端据此投影当前候选目标；选区本身不证明内部对象可编辑。保留取消、失败回滚、键盘操作与刷新恢复。

编辑能力保持有界。用户通过「框选 / 划词 / 划节奏带 + 自然语言或语音说明」经 Chat 操作轨道与对象，不复刻传统多轨自由拖拽 NLE 或手绘自动化曲线。高级合成与跟踪按实际工具和可验证的编辑粒度逐项验收；成品交付支持下载、公开分享链接与一键脱敏存为模板。

### 2.1 HTML 草稿点选与框选

Workbench 列出每个版本的 `content_digest` 与 `supports_html_runtime`。打开草稿时，向该项目和版本的 `runtime-bundle` 发布端点发起 POST，一次取得 API 入口、v1 清单与音频事件。API 校验所有者并从不可变版本编译，Render 校验包内字节并在统一确定性 HTML 运行时中执行。

浏览器凭限路径 HttpOnly Cookie 打开 API 代理入口。沙箱内的字体、媒体与宿主音频加载器凭短期票据读取包内资产。票据绑定登录会话和版本，最长有效 15 分钟，退出登录即失效。Render 通过 `ROOKIE_PREVIEW_MEDIA_ORIGINS` 配置远程素材的 HTTPS 源。代理透传入口的 CSP，沙箱 iframe 发出 `ready` 时即可在第 0 帧引用对象。[HTML 运行时契约](HTML_RUNTIME_CONTRACT.md#1-包入口身份与加载策略)

宿主播放音频，并按同一时钟逐帧 seek。点选或框选时暂停画面，命中框相对已提交帧的作品可视区。点选后可引用命中对象。框选松手后，命中对象与归一化选框一起作为一条引用直接进入 Composer，覆盖多层时保留各对象身份。移除这条引用会同时取消所有关联目标。空选区不创建引用。服务端依据所属项目及不可变版本核验摘要、帧、场景、clip 与对象，并检查选框的归一化边界。可信引用存入 opening 的 `intent`，仅在模型动态上下文中投影。气泡和刷新历史显示用户原文。切换版本清除待决请求、选区与播放状态。

预览按清单的四组 `audio_buses` 接线，与包内四个 `<rookie-audio-group>` 对应。宿主按采样事件的 `source_sha256` 读取包内资产，验摘要再解码。空事件保持静音。人声侧链闪避、保音高变速和时间曲线需要包提供已处理的预览音源。音轨无法按声明播放时，播放器提示音频错误，画面仍可定位和引用。

## 3. 验收

- 在真实上传视频中用 ASR 词轴定位，核对自然语言选段、原生字幕和字幕手改保护。对明确引用、歧义和模型与用户目标不一致的情况检查服务端钉版及零误写。
- 局部属性编辑应只改目标，覆盖预览、取消、Apply、409、键盘操作与刷新。比较同一版本的预览和成片实际帧及音频。
- 修订保存不触发制作或扣费。制作需要现有授权，交付读取该消息钉定的视频。精确编辑扩展和完整视听验收由当前视频合同跟踪。
