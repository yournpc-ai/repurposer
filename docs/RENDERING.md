# Rendering — video-spec 与交付链

正式成片上传至当前公开 TOS 桶的 exports/ 路径。交付消息绑定已审阅的 Output 和不可变版本。

> 作品与预览见 [VIDEO_PROJECT](VIDEO_PROJECT.md)，现行施工与视听验收见 [I8](tasks/i8.md) 和 [进度 §0](PROGRESS.md)。

## 1. 一条链

`CompositionVersion → preview_range → export_video → ExportJob → Renderer → Output → review_video → deliver_video`

export_video 在事务内固定版本、digest、授权上限与原生回执。Worker 按 token 和租约执行，编译后的 video-spec 只引用已固定的来源。上传后验证真实字节与流信息，成功时同事务提交成片与账本。

导出续行的审片输入包含固定版本及其直接父版的实际时长，逐个与解码文件核对。预览窗口和正式导出共用 compile_video_spec。作品关键帧使用片段局部 tick，Renderer 在局部帧上读取量化后的值。OxValue 第二镜头共 270 帧。v15 基线与 v14 已交付镜头对应；修复后的 v17 局部预览与同版正式 MP4 的第 105–374 帧分别解码对齐。按 384×216 RGB 比较，修复版平均绝对像素误差为 0.165/255。[双版本比对与画面](tasks/agent-editor-evidence/iteration-7/README.md)

## 2. 代码地图

| 座位 | 职责 |
|---|---|
| `apps/api/app/tools/video/export.py` | 固定版本的规格与报价 |
| `apps/api/app/editing/video_spec.py` / `packages/video-spec` | Python 编译与共享 TS schema、定时/动画契约 |
| `apps/render/src/html-runtime/` | 原生 HTML 编译、浏览器运行时、实拍 PTS 索引及 Node/CDP 帧核 |
| `packages/video-remotion` | 历史版本回放画笔 |
| `apps/render/src/server.ts` / `video/` | `/render`、`/preview`、`/component-validate` 与 `/upload`、单树渲染、上传与缓存 |
| `apps/render/src/component-runtime/` | 受控 TSX 组件校验与单棵 React 树隔离渲染 |
| `apps/api/app/pipeline/rendering.py` / `render_probe.py` / `export_jobs.py` | 编排、探测、围栏、缓存重传与结果落库 |

### 受控动态图形（零预烘焙 · 单棵 React 树隔离渲染）

普通 Chat 可用 `create_video.shots[].visual_component` 创作首幕，或用 `insert_visual_component`（支持 `replace_clip_id` 原地替换并保留相邻转场、自动帧对齐、`items` 批量写入及 `background: "transparent"` 透明叠加）在视觉轨创作 0.5–15 秒的独立镜头；`update_visual_component` 支持 `props_patch` 参数化微调或替换源码。

- **编辑态零预烘焙**：写入版本前只调用 `POST /component-validate` 做 Zod 契约、TypeScript AST 安全审计与语法/导入校验（不启动 Chromium、不生成中间 MP4/PNG），校验通过即保存不可变版本；错误以 `source_repairable=true` 秒级返回模型修复。
- **预览/导出态单棵 React 树一次渲染**：`remotion-project` 在 `video-spec` 中编译为声明式 `kind: "custom_component"`（只含 `program_digest`、`props`、`resources` 与 `background`，不含原始 TSX 源码）。含任意 `custom_component` 时，API 随请求附带按 `program_digest` 校验一致的 `component_sources`（导出链路从 `ExportJob.composition_version_id` 读取不可变版本源码，0 新 SQL 列）。宿主 `render` 先经 `stageVideoSpecSources` 下载全部远程字体/音视频/图片/组件资源，再仅将该次任务的已 staging 文件只读暴露给断网隔离渲染器，与原生 Block、字幕、转场在同一棵 React 树中按绝对帧绘制静音画面，透明前景在该次绘制中完成合成。整片音轨独立混音，最终流复制封装。每个自定义组件在沙箱内获得按 Clip 作用域隔离的 `useVideoConfig()`（返回该 Clip 精确画幅与帧数）与 `staticFile()` 白名单。
- **隔离配置（自动探测、fail-closed）**：无需额外开关，`apps/render` 自动探测已验证的隔离后端（仅显式设 `COMPONENT_BAKE_ENABLED=false` 时强制关闭）。macOS 自动使用 Seatbelt；Linux 由主 `docker-compose.yml` 内置无网、只读、非 root 的 `component-runner` Sidecar（共享 Unix socket + 只读 per-job staged 卷，更新依赖锁时旋转 `COMPONENT_DEPS_REVISION`）；裸机可选 `COMPONENT_ISOLATION_MODE=bwrap`；`COMPONENT_BROWSER_EXECUTABLE` 指定浏览器路径。`/health.component_bake` 报告实际隔离后端、并发和排队上限（`COMPONENT_MAX_ACTIVE_BAKES` 默认 2，上限 4，FIFO 排队 8 项）。

## 3. video-spec 字段契约

字段与类型由 `packages/video-spec/src/schema.ts` 和 API 编译器定义。时间、画幅、动画、图像、自定义组件声明与音轨使用该合同；预览按确切版本切片。spec 只含最终合成需要的固定数据、声明式引用（`custom_component` 仅携带 `program_digest`/`props`/`resources`/`background`）与媒体引用，不含 React/Remotion 对象、原始 TSX 源码、业务数据库引用、生成请求或预签名上传控制字段。

**网页状态仍是 WebObject**：CapturePlan 的 populated/full/cutout/blank_plate/hero 制品冻结为同一 web SourceSnapshot 下的独立 `view_id`；普通网页层仍由 `WebObject + view_id` 引用。受控 Generator 的显式派生 image Snapshot 资源由上游准备层校验 owner、原 web/view 与精确 digest，不能直接将 web 清单当 image 使用。共享相机的 RGBA cutout 按配对目标盒无缩放补齐透明全画布，保存原裁切与配对 digest；renderer 只消费固定 Generator 视频与独立原生文字，不拼采集坐标。selected 特写使用冻结元素盒与既有相机数学，before/after 使用普通 centered crossfade，原生 plate/cutout 使用普通 opacity/transform 动画；video-spec 不新增网页状态或 renderer 字段。

Motion Block 的节拍按幕内秒数声明。居中转场扩展的入幕预卷参与镜头入场，旁白高光、卡片揭示、光标点击和多步框选以原切点为零。截图、光标和框选共用一个原尺寸比例平面，镜头对整个平面求值。Skill 蓝图保存镜头、舞台、转场和节拍时间，实例化时用新视图的元素重新解算坐标。每个蓝图最多 48 幕、96 条音效提示，短拍下限为 0.2 秒。`kinetic_beat` 和 `ui_montage` 在服务端与 Player 共用逐帧渲染器。Chat 的八种动效预览沿用 `video_preset_set`，2.8 秒内联规范固定示范字形和界面线框，并继承选中作品的风格。

## 4. 预览

`POST /runtime-bundle` 接受含不可变版本身份的 `{spec, audio_buses?}`，成功返回 201，以及 `entry_url`、`manifest_url`、`composition_id`、`version_id`、`content_digest`、`runtime_digest`。相对 URL 以渲染服务为基址。Web 宿主以 HTTPS 和 `<iframe sandbox="allow-scripts">` 加载入口，等待 `rookie-runtime-v1` 的 `ready` 后发送带版本、摘要与请求 ID 的消息。包按清单提供资源，24 小时后失效。用 `ROOKIE_PREVIEW_PARENT_ORIGIN` 固定父页来源，用 `ROOKIE_PREVIEW_MEDIA_ORIGINS` 指定允许暂存的 HTTPS 媒体来源（逗号分隔）。原 `/preview` 返回 MP4。


分镜默认静态。显式局部 Scrub 使用确切版本、digest 和目标窗口，经过同一媒体与动画求值边界。浏览器预览只产生该版本的预览观察；连续视听与正式交付各自取证。

## 5. 传输与缓存

- **上传与恢复**：源下载的响应头/空闲等待为 300 秒；上传的响应头、空闲等待与单次尝试上限均为 600 秒，每个文件最多尝试 4 次，共享 720 秒总预算（包含退避）。连接重置/断管/临时网络错误/超时及 HTTP 5xx/408/429 可重试；每次重建连接池，指数退避带抖动并遵守 `Retry-After`，等待超出剩余预算则结束。鉴权、证书及未知错误不盲重试；错误日志不含预签名 URL。API 请求默认上限 1800 秒，上传签名至少有效 3600 秒。生成、上传与恢复错误分别返回 `stage=render|upload|recovery`；上传失败提示已生成但未交付，缓存失效只要求重新渲染，不伪装成重传。
- **成片缓存**：`artifacts.ts` 按 Output 身份、规范化 spec 和渲染器缓存版本定位，完整生成后原子写 ready marker，保留 24 小时。v4 键区分四总线导出与旧版成片。切换前由原 Renderer 和原缓存卷排空已 prepare 的上传。上传结果未知时先按原上传身份核对对象并保留预占。变更 spec 或缓存版本需重新生成；签名改变不导致 miss。
- **代理**：`dev.sh` 按显式 `RENDER_PROXY` → 已导出 HTTP(S) 代理 → macOS 系统 HTTPS 代理 → 本地 6152 默认值选择；`RENDER_PROXY=off` 明确关闭。探测失败保留配置并提示，不自动回退直连；选择结果写 render 日志。

## 6. 渲染与交付约束

- 渲染器不访问产品数据库。媒体 staging 在取帧前准备，音频响度处理由 `apps/render/src/audio.ts` 承担。
- 成功提交需要适用的完整性 probe、`render_status=COMPLETED` 与实际 `files.video`；部分成功只统计可交付产物。
- 商业发布前需核对实际运行方式下的 Remotion 许可，覆盖最终 Renderer 与上游 Generator runner，同时完成部署环境的隔离、能力、成本与动态视听验收。

## 7. 画面分片与整片音频

新原生作品默认走 HTML。渲染请求可带 `engine`（`auto`、`html` 或 `remotion`）。含旧 `motion_block`、`custom_component` 的版本沿用原 Remotion 回放及组件隔离，新原语或程序需要 HTML。不兼容的显式选择会报错。HTML 的编译器、受信程序、像素相关代码、Chrome 与 FFmpeg 身份参与画面缓存。

CDP 宿主使用 `ROOKIE_CHROME` 或平台探测，独占回环挂载白名单包。macOS 默认使用 ANGLE Metal，Linux 默认使用 SwiftShader。可用 `ROOKIE_ANGLE_BACKEND` 显式选择，后端进入渲染摘要。按幕内连续区间切分工作，全进程最多四个活动页。页内按作品绝对帧 await seek，将无损截图流式写入有背压的 H.264 编码管道。分片结束关闭页并按时序流复制拼接。60 秒验收用例通过正常的 `renderVideo` 入口计时，另以新浏览器复访乱序帧、独立解码源帧和逐包哈希检验流复制。

画面按 `scene_digest` 复用静音 MP4 分片。部署可用 `ROOKIE_RENDERER_DIGEST` 固定系统字体和图形环境的镜像身份。画笔接收作品绝对帧区间，转场相邻素材和相交的全局视觉层进入受影响幕的摘要。HTML 清单允许每幕声明包内 Canvas2D、WebGL 或 SVG 程序，宿主核验程序字节，并在既有 CSP 沙箱内等待 `seek(frame)` 完成绘制。程序字节与参数共同决定该幕缓存键。[HTML 运行时契约](HTML_RUNTIME_CONTRACT.md)

实拍 `source_time_curve` 将 clip 局部输出帧映射为绝对 90 kHz 源 tick。局部第 0 帧映射至源入点，最后一个关键点对应片段排他末端；关键点各自控制出段缓动，并允许源时间停驻。`evaluateSourceTicksAtFrame` 是供两态共用的 PTS 求值入口。离线声音沿曲线切分、按累计采样边界拼接，停驻段输出等长静音。CDP 导出按 FFprobe 的有理时间基与源帧展示区间定位，冻结段重复使用同一无损覆盖帧。

渲染请求可随 `spec` 传入 HTML 清单的 `audio_buses`，四条总线的有序效果链参与混音和成片缓存键。省略时使用四条空扩展链。标准 FFmpeg 与 ffprobe 分别接受 `ROOKIE_FFMPEG`、`ROOKIE_FFPROBE`。其次使用 `FFMPEG_PATH` 指定的目录或 FFmpeg 文件及同目录的 ffprobe，最后在 PATH 查找。缺少原生 AAC 编码器或必需滤镜会终止导出。时间线上的口播与 `dialogue` 归入 voice，`effect` 归入 sfx。voice 经 80 Hz 高通与压缩后触发 music 的侧链闪避和人声频段避让。sfx 按 `adelay=<samples>S:all=1` 落位，foley 独立汇流。Master 目标为 −16 LUFS，编码后在解码 AAC 上复核真峰值 ≤ −1.5 dBTP。静音或短于响度测量门限的瞬态保留电平，并接受相同的真峰值检查。

混音器按 `audio_digest` 原子发布 48 kHz 双声道、原生 AAC 256k 的 M4A，写入 ready 后可跨视觉版本复用。最终 MP4 使用 `-c:v copy -c:a copy -movflags +faststart`。独立 M4A 与最终 MP4 都以 48 kHz movie timescale 写入，并校验音轨 `time_base=1/48000`、`start_pts=0` 和 `duration_ts=round(duration_frames × 48000 × fps.den / fps.num)`。

部署机复验可运行 `pnpm --dir apps/render test`。环境变量 `ROOKIE_ACCEPTANCE_DIR` 可保留两次导出、采样 PNG、`measurements.json` 与 FFprobe 原始输出；`ROOKIE_TEST_FOOTAGE` 可指定本地实拍源，`ROOKIE_HOT_MAX_SECONDS=8` 将端到端热改时限作为断言。

本机锁定 Chrome / FFmpeg 的 15 幕验收中，1920×1080、30 fps、1,800 帧冷渲 56.220 秒，单幕 120 帧热改 4.597 秒。热改复用了其余 14 幕和整片 M4A。20 次乱序 seek 的 RGB MAE 均为零，单页顺播只创建一个 WebGL context，120 次实拍覆盖全部命中预期源帧。[完整 Render 命令输出](../apps/render/evidence/lane-1b/03-render.txt) · [原始测量](../apps/render/evidence/lane-1b/measurements.json)

## 8. 轨道模型

Composition 的 Track/Clip/Object、源窗、输出窗和锚点以 [VIDEO_PROJECT](VIDEO_PROJECT.md) 的编辑契约为准。字幕、旁白与其他媒体通过普通对象参与同一时间线和编译链。

## 9. 导出执行权与 Stop

每个 ExportJob 的 ID 同时保留给该次 Output，上传地址绑定所有者、项目、导出 ID 和上传身份。条件 PUT 防止覆盖；Worker 重新认领后先探测实际字节与对象元数据。已开始的上传在结果未知时保留预占与核对凭据，核对有界。

Stop 先于成功事务提交时，原 opening 停止，用户不获得该成片。待外部副作用核清后全额释放、扣费为零。只有能证明属于该次上传且无引用的对象才能清理。Output 先合法提交时，Stop 只影响后续操作。正式交付需审阅确切 Output，持久消息保存其引用。真实条件 PUT 和隔离库竞争测试见 [6D 证据](tasks/agent-editor-evidence/iteration-6/6d.md)。
