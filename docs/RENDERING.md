# Rendering — video-spec 与交付链

正式成片上传至当前公开 TOS 桶的 exports/ 路径。交付消息绑定已审阅的 Output 和不可变版本。

> 作品与预览见 [VIDEO_PROJECT](VIDEO_PROJECT.md)，现行施工与视听验收见 [测试门禁](TESTING.md) 和 [进度 §0](PROGRESS.md)。

## 1. 一条链

`CompositionVersion → preview → export_video → ExportJob → Renderer → 实物校验 → Output 与原 Chat 回执自动交付`

export_video 在事务内固定版本、digest、授权上限与原生回执。Worker 按 token 和租约执行，编译后的 video-spec 只引用已固定的来源。上传后验证真实字节与流信息，成功时同事务提交成片与账本。

导出续行的审片输入包含固定版本及其直接父版的实际时长，逐个与解码文件核对。预览窗口和正式导出共用 compile_video_spec。作品关键帧使用片段局部 tick，Renderer 在局部帧上读取量化后的值。OxValue 第二镜头共 270 帧。v15 基线与 v14 已交付镜头对应；修复后的 v17 局部预览与同版正式 MP4 的第 105–374 帧分别解码对齐。按 384×216 RGB 比较，修复版平均绝对像素误差为 0.165/255。[双版本比对与画面](tasks/agent-editor-evidence/iteration-7/README.md)

## 2. 代码地图

| 座位 | 职责 |
|---|---|
| `apps/api/app/tools/video/export.py` | 固定版本的规格与报价 |
| `apps/api/app/editing/video_spec.py` / `packages/video-spec` | Python 编译与共享 TS schema、定时/动画契约 |
| `apps/render/src/html-runtime/` | 原生 HTML 编译、离线 Tailwind CSS v4 + `@theme` token 编译（`tailwind.ts`）、常驻热 Chromium 池（`chrome-pool.ts`）、浏览器运行时（一等 `SubtitleTrack` 确定性渲染 `subtitle-layer.ts`、Resolve 光学 LUT/Halation/色散、Adjustment Layer/Power Window、AE Track Matte、一等 `ProgramObject` 含 Three.js TSL/后处理/内联 `.glb` 加载、亚像素 `translate3d`、定向模糊转场）、实拍 PTS 索引（含转场 edge-clamp）及 Node/CDP 帧核 |
| `apps/render/src/server.ts` / `video/` | `/render`、`/prepare-export`、`/preview`、`/preview-frames`、`/runtime-bundle`、`/audit-program`（AST 静态审计 + 常驻真 Chrome 冒烟）与 `/upload`、场景分片缓存（`scene-cache.ts`，按场景重叠字幕/样式与资产摘要精确哈希）、四总线音频混音与无损 MP4 `attached_pic` 封面写入 |
| `apps/api/app/pipeline/rendering.py` / `render_probe.py` / `export_jobs.py` | 编排、探测、围栏、缓存重传与结果落库 |

### 确定性代码动效（单一全能 HTML `ProgramObject` 舞台）

代码动画统一运行于单一全能 HTML `<div>` 舞台（已移除 `program_kind` 四分与 `ShapeObject`），以 `export function render(ctx)` / `export async function render(ctx)`（兼容顶层 `function render(ctx)` 与裸函数体自动包裹）按片段局部时钟 `ctx.localTime` 采样绘制。`ctx` 暴露轻量封装 `ctx.spring(delaySec?, opts?)`、`ctx.mixColor(from, to, p)`、`ctx.keyframes(times, values, opts?)`、完整 Three.js 双管线（经典 `ctx.getThreeRenderer(canvasOrOpts?, opts?)` + `EffectComposer`/`UnrealBloomPass`/`BokehPass`/`OutputPass`/`RoundedBoxGeometry`/`GLTFLoader`/`THREE.ShaderMaterial`，以及现代 TSL 节点着色器 `await ctx.getWebGPURenderer(canvasOrOpts?, opts?)` + `ctx.libs.THREE_WEBGPU` + `ctx.libs.TSL` 含 `bloom`/`dof`/`chromaticAberration`/`film`；两者对跨帧新建 `<canvas>` 均无损复用热 GPU 上下文防 `WEBGL_lose_context`）、4 档影棚光场 `ctx.createStudioEnv(renderer, 'studio'|'warm_gallery'|'obsidian_rim'|'daylight_softbox')`、离线内联 `.glb` 自动归一化模型载入 `ctx.models[id].clone(targetSize)`（在 `connect-src 'none'` 严苛 CSP 下零 `fetch` 解析并通过 `TextureLoader` 无损还原 PBR 贴图），以及完整 `ctx.libs.motion` / `ctx.libs.d3` / `ctx.libs.rough`（60fps 需固定整数 `seed`）；[完整 Motion 导出列表](../apps/render/src/html-runtime/programs/motion.ts)。编译器经 `heavy3d.ts` AST 及 `.glb` 资产自动识别 WebGL/Three.js 场景并切换 `heavy_3d` 资源策略。宿主控制播放与跳帧，沙箱不开放自走的 `animate()` 和帧调度器。

```js
export function render(ctx) {
  const s = ctx.spring(0.05, { stiffness: 180, damping: 20 })
  const bg = ctx.mixColor("#F1EDE2", "#FF4B2B", ctx.keyframes([0, 0.5], [0, 1]))
  ctx.root.innerHTML = `<div style="background:${bg};transform:scale(${0.92 + 0.08 * s})">Luma</div>`
}
```

批量 `insert_sfx` 按完整配方摘要复用项目内已验证的声音快照。默认预设首次使用时生成并保存，重复落点各自保留片段、时长裁切和增益。更改种子、音色或合成时长会产生不同的配方。

`insert_program` 在视觉轨道创建代码动效片段，`layer` 控制叠放位置。原位修改传真实 `clip_id`。片段支持与实拍/图片相同的 `set_mask`、`set_transition`、`set_color_grade`、`animate_object` 与 `set_layer_order`。

- **编辑态毫秒级静态 + 常驻真 Chrome 3 帧冒烟与 `<canvas>` 探针审计**：写入版本前调用 `POST /audit-program` 先做 AST 静态安全检查（禁止 `Math.random`/`Date`/`performance`/`fetch` 等非确定性源），再在常驻热 Chromium 池（`chrome-pool.ts` 随服务启动预热，按请求隔离 `BrowserContext` 并行执行）中按需编译离线 Tailwind CSS v4（无 `class=`/`className=` 时快速跳过）与 `@theme` token 并渲染 `localFrame = 0 / mid / end` 3 帧，完整支持真实 DOM/SVG/Canvas2D/WebGL，校验中点非空并在存在 `<canvas>` 时采样 32×18 像素确认非全黑/非空白；通过即签发 SHA-256 并保存不可变版本。
- **预览/导出态统一 HTML 运行时与离线 Tailwind v4**：`ProgramObject` 与离线编译的按需 Tailwind CSS v4 工具类及项目 `@theme` token（`bg-bg`、`bg-surface`、`text-ink`、`text-muted`、`text-accent`、`text-accent-secondary`、`border-line`、`font-display`、`font-sans`）一并内联进 `runtime-bundle` 沙箱，入口提供片段局部时钟（`localTime`、`localFrame`、`localDurationFrames`、`localProgress`、`ctx2d`、`el`）与全局绝对帧时钟，预览与 CDP 导出像素级一致。

## 3. video-spec 字段契约

字段与类型由 `packages/video-spec/src/schema.ts` 和 API 编译器定义。时间、画幅、动画、图像、纯色彩调色（`color_grade`：`s_curve`/`shadows_tint`/`highlights_tint` 等）、独立正交后处理光学与物理介质栈（`post_process`：`bloom`/`bloom_threshold`/`anamorphic_streak`/`anamorphic_tint`/`halation`/`chromatic_aberration`/`grain`/`vignette`/`surface_texture`/`surface_opacity`/`caption_scope` 与单层 `post_process_bypass`）、调整层（`adjustment`）、跨层轨道遮罩（`mask.shape="matte"`）、声画交错（`audio_lead_seconds`/`audio_trail_seconds`）、一等代码动效（`program`）与音轨均由该合同定义；预览按确切版本切片。spec 只含最终合成需要的固定数据与媒体引用，不含业务数据库引用、生成请求或预签名上传控制字段。

**视觉对象收敛、顶层字幕轨、真 3D 时间线舞台与独立封面制品**：视觉轨道片段收敛为 **4 个正交对象**（`video`、`image`、`program`、`adjustment`；彻底退役 `ShapeObject`、`WebObject` 与独立 `TextObject` 片段，全片词轴字幕由顶层唯一 `SubtitleTrack` / `set_subtitles` 承载并向 `ProgramObject` 透传 `ctx.subtitles`），统一支持通用 `blur_px`（`filter.blur` 动画）与 `transform.z`/`camera.z` 真 3D 空间穿镜。网页采集直接提取页面原生 `<video>`、保留 Alpha 的 `<img>`/`<picture>`、高倍栅格化官方 `<svg>` 与状态截屏，全部冻结为普通 `ImageObject` / `VideoObject`。导出支持随 `export_video(cover_frame | cover_snapshot_id)` 附带独立封面 PNG：API 通过 `/preview-frames`（`picture_only=true`）按成片画幅与项目 `@theme` 渲染封面 PNG 并保存至 `Output.files.poster` 与 `Output.publishing.cover_image_url`，Renderer 在最终 MP4 混流后以 `-c:v:0 copy -c:a copy -disposition:v:1 attached_pic` 无损写入文件头封面轨（不重编码、不影响 `0:00` 正常开播）。


## 4. 预览

**网页像素读取**　Live 入口保持不透明来源和 `sandbox="allow-scripts"`。使用已获授权的包内图片与视频，先设置匿名跨域模式再赋予资源地址。图片解码后用独立画布试读，避免画到主画布后才发现无法取像素，致使作者程序走备用绘制。点击取样失败时不扩大权限。复验同时看实际网页截图、原尺寸画布和同一工程帧号的服务端结果。动作需覆盖起、中、止。

提案静帧沿用 `/preview-frames`（由 `render_style_frames(width, height, style?, subtitle_style?, frames=[1..6])` 在单次调用内并发执行），传 `picture_only=true`、第 0 帧和最长边 1920，跳过音频总线，并支持显式透传 `style`（`theme`/`canvas_bg`/`accent_color`）以正确渲染任意明暗与色相 `@theme` 风格帧；独立审片的疑点补帧同样传 `picture_only=true` 并附带每帧只读 `dom_telemetry`（小字/裁切/文字重叠/前景占比）。按拟用画幅在本地时刻零摆好姿态，影片预计时点另存。沿用程序审计和资源打包，解码校验 PNG 尺寸并拒绝空白或原字节复制。无须创建时间线、缓存一次完整预览或启动导出。普通预览与审片保持原有视听路径。

`POST /runtime-bundle` 接受含不可变版本身份的 `{spec, audio_buses?}`，成功返回 201，以及 `entry_url`、`manifest_url`、`composition_id`、`version_id`、`content_digest`、`runtime_digest`。相对 URL 以渲染服务为基址。Web 宿主以 HTTPS 和 `<iframe sandbox="allow-scripts">` 加载入口，等待 `rookie-runtime-v1` 的 `ready` 后发送带版本、摘要与请求 ID 的消息。包按清单提供资源，24 小时后失效。用 `ROOKIE_PREVIEW_PARENT_ORIGIN` 固定父页来源，用 `ROOKIE_PREVIEW_MEDIA_ORIGINS` 指定允许暂存的 HTTPS 媒体来源（逗号分隔）。本机 `pnpm dev` 优先采用进程或根目录 `.env` 中显式配置的来源列表，显式空值仍禁止远程来源。未设置时只取 `S3_PUBLIC_URL` 的源。工作台从清单的 `output.fps` 读取版本帧率，实际播放流畅度还取决于浏览器和设备。

Composer 和 MCP 的内联快速预览共用 `/preview`。时长不超过 4.05 秒的窗口按工程帧率取帧，长边最多 1280 像素。较长窗口长边最多 960 像素，工程帧率达到 24 fps 且至少有 12 帧时每两帧取一帧。工具回执区分工程帧率与 MP4 解码帧率。不能从快速预览反推工程或交付规格。

[独立审片](VIDEO_PROJECT.md#85-独立审片与复验)区分实际送达的抽帧、视频流和总线测量。视频必须同时有音轨且审片模型支持理解视频声音，才标可听。预览的计划取样时间不能用作模型在视频里实际看见的帧。词轴以固定对齐或源快照为据，按剪入范围和线性速度投影。纯文本转写没有词时点，替换音轨和非线性映射不沿用原词轴。

分镜默认静态。显式局部 Scrub 使用确切版本、digest 和目标窗口，经过同一媒体与动画求值边界。浏览器预览只产生该版本的预览观察；连续视听与正式交付各自取证。

## 5. 传输与缓存

- **上传与恢复**：源下载的响应头/空闲等待为 300 秒；上传的响应头、空闲等待与单次尝试上限均为 600 秒，每个文件最多尝试 4 次，共享 720 秒总预算（包含退避）。连接重置/断管/临时网络错误/超时及 HTTP 5xx/408/429 可重试；每次重建连接池，指数退避带抖动并遵守 `Retry-After`，等待超出剩余预算则结束。鉴权、证书及未知错误不盲重试；错误日志不含预签名 URL。API 请求默认上限 1800 秒，上传签名至少有效 3600 秒。生成、上传与恢复错误分别返回 `stage=render|upload|recovery`；上传失败提示已生成但未交付，缓存失效只要求重新渲染，不伪装成重传。
- **成片缓存**：`artifacts.ts` 按 Output 身份、规范化 spec 和渲染器缓存版本定位，完整生成后原子写 ready marker，保留 24 小时。v4 键区分四总线导出与旧版成片。切换前由原 Renderer 和原缓存卷排空已 prepare 的上传。上传结果未知时先按原上传身份核对对象并保留预占。变更 spec 或缓存版本需重新生成；签名改变不导致 miss。
- **代理**：`dev.sh` 按显式 `RENDER_PROXY` → 已导出 HTTP(S) 代理 → macOS 系统 HTTPS 代理 → 本地 6152 默认值选择；`RENDER_PROXY=off` 明确关闭。探测失败保留配置并提示，不自动回退直连；选择结果写 render 日志。

## 6. 渲染与交付约束

- 渲染器不访问产品数据库。媒体 staging 在取帧前准备，音频响度处理由 `apps/render/src/audio.ts` 承担。
- 成功提交需要适用的完整性 probe、`render_status=COMPLETED` 与实际 `files.video`；部分成功只统计可交付产物。
- 渲染主引擎已统一为确定性 HTML 运行时（无 Remotion 商业许可耦合），实时预览与离线 CDP 导出共享同一渲染管线。

## 7. 画面分片与整片音频

全部原生与代码动效作品统一走确定性 HTML 运行时。HTML 的编译器、受信程序、光学/合成代码、Chrome 与 FFmpeg 身份参与画面缓存。转场超出处实拍素材起止范围时，两态均自动 edge-clamp 首尾帧，确保单镜实拍也能零报错叠加居中转场。

Live iframe 完成首帧绘制且舞台存在可测量的宽高后才向宿主发送 `ready`。视口为零时，定位和框选请求返回带请求 ID 的错误；视口恢复后可继续握手和框选。

CDP 宿主使用 `ROOKIE_CHROME` 或平台探测，独占回环挂载白名单包。macOS 默认使用 ANGLE Metal，Linux 默认使用 SwiftShader。可用 `ROOKIE_ANGLE_BACKEND` 显式选择，后端进入渲染摘要。按幕内连续区间切分工作，全进程最多四个活动页。页内按作品绝对帧 await seek，将无损截图流式写入有背压的 H.264 编码管道。分片结束关闭页并按时序流复制拼接。60 秒验收用例通过正常的 `renderVideo` 入口计时，另以新浏览器复访乱序帧、独立解码源帧和逐包哈希检验流复制。

画面按 `scene_digest` 复用静音 MP4 分片。部署可用 `ROOKIE_RENDERER_DIGEST` 固定系统字体和图形环境的镜像身份。画笔接收作品绝对帧区间，转场相邻素材和相交的全局视觉层进入受影响幕的摘要。HTML 清单允许每幕声明包内 Canvas2D、WebGL 或 SVG 程序，宿主核验程序字节，并在既有 CSP 沙箱内等待 `seek(frame)` 完成绘制。程序字节与参数共同决定该幕缓存键。[HTML 运行时契约](HTML_RUNTIME_CONTRACT.md)

实拍 `source_time_curve` 将 clip 局部输出帧映射为绝对 90 kHz 源 tick。局部第 0 帧映射至源入点，最后一个关键点对应片段排他末端；关键点各自控制出段缓动，并允许源时间停驻。`evaluateSourceTicksAtFrame` 是供两态共用的 PTS 求值入口。离线声音沿曲线切分、按累计采样边界拼接，停驻段输出等长静音。CDP 导出按 FFprobe 的有理时间基与源帧展示区间定位，冻结段重复使用同一无损覆盖帧。

渲染请求可随 `spec` 传入 HTML 清单的 `audio_buses`，四条总线的有序效果链参与混音和成片缓存键。省略时使用四条空扩展链。标准 FFmpeg 与 ffprobe 分别接受 `ROOKIE_FFMPEG`、`ROOKIE_FFPROBE`。其次使用 `FFMPEG_PATH` 指定的目录或 FFmpeg 文件及同目录的 ffprobe，最后在 PATH 查找。缺少原生 AAC 编码器或必需滤镜会终止导出。时间线上的口播与 `dialogue` 归入 voice，`effect` 归入 sfx。voice 经 80 Hz 高通与压缩后触发 music 的动态分频侧链闪避（`350–3200 Hz` 人声主窗挖槽）；`music` / `ambience` 支持零首拍偏移无缝循环（完整保留 `[0..150ms]` 曲头，接缝采用 150ms 等功率 `qsin` 交叉淡化）、与 `audio.gain`/`audio.pan` 曲线解耦的独立对数淡入淡出（`afade qsin / iqsin`），以及采样级 `vacuum_windows`（`hard_stop_keep_tail` / `full_vacuum` / `lpf_dive`）在转折前 0ms 精确抽空并由 `measureFourBuses` 实测回报 `vacuum_windows_measured`、`abrupt_ending` 与 `loudness_arc_10`。sfx 按 `adelay=<samples>S:all=1` 落位，foley 独立汇流。Master 目标为 −16 LUFS，编码后在解码 AAC 上复核真峰值 ≤ −1.5 dBTP。静音或短于响度测量门限的瞬态保留电平，并接受相同的真峰值检查。

混音器按 `audio_digest` 原子发布 48 kHz 双声道、原生 AAC 256k 的 M4A，写入 ready 后可跨视觉版本复用。最终 MP4 使用 `-c:v copy -c:a copy -movflags +faststart`。独立 M4A 与最终 MP4 都以 48 kHz movie timescale 写入，并校验音轨 `time_base=1/48000`、`start_pts=0` 和 `duration_ts=round(duration_frames × 48000 × fps.den / fps.num)`。

部署机复验可运行 `pnpm --dir apps/render test`。环境变量 `ROOKIE_ACCEPTANCE_DIR` 可保留两次导出、采样 PNG、`measurements.json` 与 FFprobe 原始输出；`ROOKIE_TEST_FOOTAGE` 可指定本地实拍源，`ROOKIE_HOT_MAX_SECONDS=8` 将端到端热改时限作为断言。

本机锁定 Chrome / FFmpeg 的 15 幕验收中，1920×1080、30 fps、1,800 帧冷渲 56.220 秒，单幕 120 帧热改 4.597 秒。热改复用了其余 14 幕和整片 M4A。20 次乱序 seek 的 RGB MAE 均为零，单页顺播只创建一个 WebGL context，120 次实拍覆盖全部命中预期源帧。[本地复验步骤](TESTING.md)

## 8. 轨道模型

Composition 的 Track/Clip/Object、源窗、输出窗和锚点以 [VIDEO_PROJECT](VIDEO_PROJECT.md) 的编辑契约为准。字幕、旁白与其他媒体通过普通对象参与同一时间线和编译链。

## 9. 导出执行权与 Stop

每个 ExportJob 的 ID 同时保留给该次 Output，上传地址绑定所有者、项目、导出 ID 和上传身份。条件 PUT 防止覆盖；Worker 重新认领后先探测实际字节与对象元数据。已开始的上传在结果未知时保留预占与核对凭据，核对有界。

Stop 先于成功事务提交时，原 opening 停止，用户不获得该成片。待外部副作用核清后全额释放、扣费为零。只有能证明属于该次上传且无引用的对象才能清理。Output 先合法提交时，Stop 只影响后续操作。正式交付需审阅确切 Output，持久消息保存其引用。真实条件 PUT 和隔离库竞争测试见 [6D 证据](tasks/agent-editor-evidence/iteration-6/6d.md)。
