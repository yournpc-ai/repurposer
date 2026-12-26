# HTML 运行时薄契约 v1

离线画面宿主、Web 预览宿主和整片混音器消费同一份编译产物。编译输入取自不可变作品版本。协议字段与 TypeScript 类型以 [契约包](../packages/html-runtime-contract/src/index.ts) 为准，[两幕样例](../packages/html-runtime-contract/fixture/manifest.json) 给出完整清单。

## 1. 包入口、身份与加载策略

包根包含 `manifest.json` 和 `entry` 指向的 HTML。字体、图像、帧等可另存于包内相对路径（如 `assets/frame.png`）。`assets[]` 为入口和每个负载文件各登记一次相对路径及原始字节的小写 SHA-256。清单自身不参与递归哈希。宿主先校验清单、资产字节和版本身份，再执行编译器生成的脚本。作者文字与媒体元数据作为数据传入。

| 清单字段 | v1 约定 |
| --- | --- |
| `contract_version`、`mode` | 版本为 `1`。宿主选择 `export_offline` 或 `preview_live` 并施加对应 CSP。两种投放方式可共用相同入口字节。 |
| `provenance` | `composition_id`、`version_id`、上游作品的 `content_digest`、执行资源的 `runtime_digest`。每次挂载固定这一份身份。 |
| `output`、`duration_frames` | 画面宽高为像素，`timebase` 为 ticks/s，`fps` 为正整数分数 `{num,den}`，作品帧号从 0 开始。 |
| `scenes[]` | 按时间排列。唯一 `scene_id`、`[start_frame,end_frame)`、`scene_digest`、`heavy_3d`。窗口连续覆盖作品。 |
| `audio_buses` | 四个唯一总线及有序效果链，见 §5。 |

`buildRuntimeCsp(mode, allowedMediaOrigins?)` 生成入口响应头。无响应头的离线文档由宿主在第一个可执行或加载资源的元素前注入等价 CSP meta。导出宿主以专属回环端口提供已核验清单、入口与 `assets/` 文件。两态的 `font-src`、`img-src`、`media-src` 允许包内同源资源，`default-src`、`connect-src`、`frame-src`、`worker-src`、`object-src` 均为 'none'。离线脚本和样式内联，字体、实拍、源帧和音轨按相对路径加载。

预览通过 HTTPS 文档响应与 `<iframe sandbox="allow-scripts">` 挂载。额外的显式 HTTPS origin 仅加入 `img-src` 和 `media-src`（含非默认端口），保持 `connect-src 'none'`。媒体服务负责校验每个 URL 的签名、对象范围和过期时间。脚本限于已验证的内联代码与入口服务提供的受控包文件。

代码动效只有视觉轨道上的 `ProgramObject`（`kind: "program"`）。Chat 通过 `insert_program` 创建或原位修改片段，编辑事务把源码、图片引用和渲染服务审计返回的 SHA-256 固定在对象上。编译时重新审计源码，挂载时验证编译产物摘要。场景只划定时间和缓存边界。局部预览通过对象的 `scrub` 信息还原原片段时钟。自包含 ESM 产物以被动字节提供，入口 CSP meta 仅授权编译后内联脚本的精确哈希，同时受宿主响应头约束。

创作模块统一挂载于单一全能 HTML `<div>` 舞台（彻底退役 `program_kind` 四分与 `ShapeObject`），导出 `render(ctx)`（编译器同时兼容未写 `export` 的顶层非生成器 `function render(ctx)` 自动补导出，不改变原始源码 SHA-256）。`ctx` 同时提供片段局部时钟（`localTime`、`localDuration`、`localFrame`、`localDurationFrames`、`localProgress`）与全局绝对时钟（`frame`、`durationFrames`、`progress`），以及 `fps`、`width`、`height`、`theme`、`safeArea`、`audio`、`measureText`、`spring(delaySec?, opts?)`、`mixColor(from, to, p)`、`keyframes(times, values, opts?)`、`assets`/`assetMeta`、`videos`、`vars`（只读 `ProgramObject.template_vars`，支持同一母版按需注入多语言/文案参数）、`libs`（`motion`、`rough`、全量 `d3`、`THREE`、`RoomEnvironment`）、`getThreeRenderer(canvasOrOpts?, opts?)`（零参持久化缓存 `<canvas>` + `preserveDrawingBuffer: true` + `ACESFilmicToneMapping` + `PCFSoftShadowMap` + `onDispose`）、`createStudioEnv(renderer)`（一键 `RoomEnvironment` IBL 影棚环境光）、`el`/`root`（DOM 根元素）与 `ctx2d`（Canvas2D 上下文）。编译器经 browser-safe AST 分析器（`heavy3d.ts`）自动识别 Three.js / WebGL 使用并标记 `heavy_3d`，无需人工声明类别。舞台支持离线编译的 Tailwind CSS v4 工具类（无 `class=`/`className=` 时快速跳过扫描）与项目 `@theme` token、`d3` 比例尺与曲线路径计算、直接 `return "<svg>..."` 挂载与 CSS `@keyframes` 跟随 `localFrame` 确定性推进；编辑态审计在常驻热 Chromium 池中跑 `0 / mid / end` 3 帧冒烟并附带 32×18 `<canvas>` 非全黑/非纯白像素探针。随机笔触（如 `roughjs`）在 60fps 下必须传固定整数 `seed` 防闪烁，绘制图片前需等待解码。工具可绑定最多 24 个项目图片快照（`asset_ids`）与最多 6 个帧同步视频槽位（`video_slots` / `<div data-video-slot>`）。一等 `ProgramObject` 支持与视频/图片相同的 `blur_px`、`transform.z`、`mask`（含跨层 AE Track Matte）、`color_grade`、`blend_mode`、`layout` 局部盒、`parent_clip_id`、转场与关键帧动画；`inspect_clip` 可读取已有源码。

**专业合成、真 3D 时间线舞台与通用后处理光学原语**。所有视觉轨道图层收敛为 4 个正交对象（`video`/`image`/`program`/`adjustment`；`TextObject` 已彻底退役，全片结构化字幕由顶层唯一 `SubtitleTrack` 承载，大标题与动态排版统一由 `ProgramObject` 渲染），统一支持亚像素 `translate3d`、通用 `blur_px`（`0..60`，支持 `filter.blur` 动画）与 `transform.z`（`-10000..10000`，支持 `transform.z` 动画）；当任意视觉层或摄像机携带非零 `z`（`camera.z`）时自动激活真 3D 舞台模式（`has3DStage` + `preserve-3d`，画布背景与全局调色滤镜安全移出 `worldContent` 防止 CSS `filter` 压扁 3D 空间，且解锁自由 3D 穿镜平移）；`whip_pan`/`whip_pan_up` 转场使用定向 SVG `feGaussianBlur` 动态模糊；舞台拆分为未缩放 `world-stage`（承载统一后处理管线）与 `hud-stage`（默认当 `caption_scope="exempt_captions"` 时自动承接顶层字幕层及显式声明 `post_process_bypass: true` 的对象）；`spec.color_grade` 与 `spec.post_process` 按各自 `intensity` 正交求值；`AdjustmentObject` 以 `backdrop-filter` 作用其下全部视觉层（叠加 `mask` 即为 Power Window）；`mask.shape === "matte"` 通过 SVG `<mask><foreignObject>` 驱动跨层 Alpha/Luma/反向轨道遮罩，并自动隐藏作为遮罩源的底层直接绘制。

**统一实拍声画交错（J/L-Cut）**。未静音的 `VideoObject` 声明 `audio_lead_seconds`（J-Cut，音频提前入画）或 `audio_trail_seconds`（L-Cut，音频延后出画）时，`browser-audio.ts` 与 `audio-plan.ts` 共享同一展开窗口并施加 30ms 防爆音微淡入淡出，保持预览与离线导出一致。

**锁定 Chrome 的行为**。在实际 iframe 文档响应上设置 CSP 时，内联脚本以及 `script-src 'self'` 下的相对路径 classic script 均能执行，子页 `self.origin` 与宿主收到的 `event.origin` 均为 `"null"`。独立 HTTPS 媒体源收到匿名 CORS 请求的 `Origin: null`，返回 `Access-Control-Allow-Origin: *` 后，带有效签名的 WAV 解码得到 0.100 秒。错误签名收到 403。未列入白名单的源触发 `media-src` 违规，服务器收到 0 个请求。沙箱内相对路径的包字体同样以 `Origin: null` 发起匿名 CORS 请求，静态挂载返回 `Access-Control-Allow-Origin: *`。

## 2. 统一时钟与运行时

入口发布 `window.__ROOKIE_RUNTIME__`。宿主等待 `ready: Promise<void>` 后，可调用 `seek(frame, frameOverrides?): Promise<void>`、`play()`、`pause()`、`hitTest(point)` 和 `hitTestBox(box)`。帧号限定在 `[0,duration_frames)`，宿主按序提交 seek。预览宿主在播放态推进同一个帧时钟，暂停态保持最后提交的画面。

1. **绝对时间**。从作品帧直接求值，展示秒数为 `frame × fps.den / fps.num`。ticks 转帧遵循 video-spec 的有理数 round-half-up，两端点采用半开区间。随机访问、倒放和按幕并行都以同一作品原点计算。
2. **单一时钟**。挂起自走的 CSS/WAAPI、库 ticker、视频播放及物理模拟时钟。墙钟与上一帧累积量不得参与画面求值。随机量由稳定种子和绝对时间决定。
3. **显式提交**。代码动画优先从 `motion` 具名导入或用 `ctx.libs.motion`，按片段时钟采样并直接绘制。可用 API 见 [Motion 导出列表](../apps/render/src/html-runtime/programs/motion.ts)。Three.js 使用 `preserveDrawingBuffer: true` 并显式 render。渲染器的蒙版、排印、运动模糊和粒子仍使用 `@rookie/motion-math`。
4. **统一实拍 PTS**。两态的源 PTS 契约由 video-spec 的 `evaluateSourceTicksAtFrame(mapping, outFrame)` 定义。片段第 0 帧落在源入点；恒速按有理帧率换算，`source_time_curve` 按相邻控制点之间的 easing 插值。预览暂停原视频、定位并等待目标解码帧。导出按容器的有理 time base 和展示顺序选中覆盖目标 tick 的源帧，将无损 PNG 与索引登记在清单。宿主可传 `frameOverrides`，每个 `clip_id` 仅对应一个已验证的包内 `asset_path`，替换该次 seek 的画面。后一次 seek 从自身输入重新取值。
5. **完成屏障**。`ready` 等待初始依赖与首帧，`seek` 等待本次字体、媒体解码、布局与绘制提交；宿主在 promise 完成后抓帧或查询对象。固定毫秒等待与 `setTimeout` 均不能充当渲染完成信号。

## 3. 画布像素标注与对象身份

每幕根节点带 `data-scene-id`，每个视觉对象携带 `data-clip-id`、`data-object-id`、`data-object-kind`。前端工作台已将 Live iframe 预览与已导出 MP4 统一为同一套 Frame.io 式单手势像素坐标标注（点击 `<6px` 插点 / 拖拽 `>=6px` 框选，经 `mediaRegionSelection.ts` 归一化后回填 Composer 并附带当前时刻预览帧），不再从工作台 UI 调用 iframe `hitTest`/`hitTestBox`（底层的 `hitTest` 接口仍保留于运行时供契约测试使用）。

## 4. 宿主与 iframe 消息

每条消息包含 `channel: "rookie-runtime-v1"`、`version_id`、`content_digest` 与 `type`。除初始 `ready` 外，请求和对应响应均携带相同的 `request_id`。收发端依据方向使用 strict schema。宿主先检查 `event.source === iframe.contentWindow` 与沙箱来源，再检查消息形状和 `assertRuntimeMessageMatchesVersion(msg, expected)`；子页只接收预期父窗口和父源的消息。旧版本或旧内容摘要在处理与应答前静默丢弃。

| 宿主 → iframe | iframe → 宿主 |
| --- | --- |
| 挂载后等待 | `ready` |
| `seek {frame,frame_overrides?}` | 完成后 `seeked {frame}` |
| `play` / `pause` | `playing` / `paused` |
| `hit_test {point}` / `hit_test_box {box}` | `hit_result {hit}` / `box_result {hits}` |
| 已匹配版本的请求执行失败 | `error {code}`，取值 `invalid_frame`、`invalid_override` 或 `runtime_error` |

发给 opaque 子页必须使用保存的 `contentWindow.postMessage(message, "*")`。子页向确定的宿主 origin 回复。样例从浏览器提供的 `document.referrer` 取父源，挂载环境须传递至少 origin。宿主按本次挂载与待决请求关联响应。更换版本时复位窗口和请求状态。

## 5. 整片音频

`voice`、`music`、`sfx`、`foley` 各有一个 `<rookie-audio-group id="…">`。成员用 `data-audio-group` 指向总线 ID，`data-fx-chain` 序列化同一份有序效果链。空链为 `{"version":1,"nodes":[]}`。清单、离线 DOM 和预览 DOM 的四条总线逐一对应。 离线混音器按顺序执行启用的 `highpass`、`lowpass`、`equalizer`、`acompressor` 和 `volume` 节点，校验每项命名数值参数；遇到未知节点或参数即报错。

`computeAudioDigest(input)` 对严格校验后的音频输入取规范 SHA-256。顶层含 `engine_version`、固定 `sample_rate: 48000`、`duration_samples`、四条唯一的 `audio_buses` 和有序 `events`。每个事件记录总线、源字节 SHA-256、输出起点和长度、源入出点、基础 dB 增益、采样级淡入淡出与音乐闪避开关。可选输入包括音调保持、线性倍率的增益/声像关键帧、采样级 `vacuum_windows`（`hard_stop_keep_tail` / `full_vacuum` / `lpf_dive`），以及恒速或映射到 48 kHz 采样坐标的变速曲线。总线按名称排序，效果节点、事件、真空窗及关键点保持原顺序。签名 URL、版本 UUID 和视觉参数位于音频投影之外。

整片混音保留跨幕人声、音乐闪避与效果尾音。标准 FFmpeg 按采样延迟事件，编码为原生 AAC 256k 的 48 kHz 双声道 M4A，并以 `audio_digest` 缓存。单幕视觉修改可单独更新 `scene_digest` 分片并复用已编码音轨。通过 `-c:v copy -c:a copy -movflags +faststart` 合成后，`verifyAudioWindow` 复查音轨的零起点与精确采样长度。

## 6. 幕级缓存键

编译器将**会改变该幕画面**的完整输入投影为下表七项，传给 `computeSceneDigest(input): Promise<string>`。资源标识使用不可变字节摘要。下面几项涉及的字体、着色器、LUT、噪声种子和相邻幕依赖须进入对应项。

| 输入 | 纳入摘要的内容 |
| --- | --- |
| `runtime` | 契约版本、编译器、执行程序及渲染环境摘要。像素相关的浏览器、字体环境、图形后端与选项由生产者折入环境摘要。 |
| `output` | 像素尺寸、时基、有理帧率。 |
| `scene` | 幕 ID、绝对起止帧、重度 3D 标记、稳定种子。 |
| `visuals` | 有序 clip / object、类型及完整视觉属性，含文字、层级、蒙版、关键帧、局部时钟与实拍源帧映射。 |
| `assets` | 本幕引用的包内视觉资源路径与字节 SHA-256，含依赖字体。 |
| `transitions` | 影响本幕的有序转场、窗口、两侧相关内容或其摘要及参数。 |
| `global_visual_windows` | 与本幕相交的全局字幕、叠加、调色、风格与音频驱动视觉等窗口及其值或摘要。 |

先 strict 校验，剔除可选 `scene.editorial_note`。资源集合按相对路径升序排列，其他数组保留语义顺序。对象键按 UTF-16 码元升序递归排列；字符串、布尔、空值及有限数按 ECMAScript JSON 编码。无空白 UTF-8 字节取 SHA-256，输出 64 位小写十六进制。版本 UUID、签名 URL、保存时间与纯混音参数留在该投影外；声音影响画面时把对应驱动数据纳入第七项。

## 复验

Node 22 下，从 worktree 根执行以下命令。浏览器测试通过原生 WebSocket/CDP 驱动锁定的 macOS arm64 `chrome-headless-shell` 149.0.7790.0，启动前核验可执行文件的 SHA-256。默认位置为 `scratch/html-contract-verification/chrome-headless-shell-mac-arm64/chrome-headless-shell`，也可用 `ROOKIE_CHROME` 指定同一二进制。HTTPS 回环测试使用本地 OpenSSL 签发临时证书，仅信任本次证书的公钥。[浏览器下载](https://storage.googleapis.com/chrome-for-testing-public/149.0.7790.0/mac-arm64/chrome-headless-shell-mac-arm64.zip) · [仓内二进制摘要](experiments/mg-render/boundary/evidence/manifest.json)

```sh
pnpm --dir packages/html-runtime-contract typecheck
pnpm --dir packages/html-runtime-contract test
make test-fast
```
