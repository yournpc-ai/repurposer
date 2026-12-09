# 视频编辑与局部预览

Agent 组织原生文字、可调整的图层（含 `AdjustmentObject` 调整层与一等 `ProgramObject` 片段）、时间与几何原语。工程自带空时间线，首稿与局部修改均经统一编辑工具（支持扁平单条或 `items[1..64]` 批量原子写入）保存新版本。

> Status: Chat 修订现行，精确编辑验收开放。作品模型见 [VIDEO_PROJECT](VIDEO_PROJECT.md)，渲染见 [RENDERING](RENDERING.md)，当前引擎与创作主规划见 [下一代视频引擎与创作主规划](tasks/nextgen-video-engine-and-creation-plan.md)。

## 1. 编辑入口

在同一 Chat 指认作品、版本、目标对象或时间范围。用户有明确引用时服务端必须钉该目标；定位有实质歧义时先问。修订基于当前版本，检查 owner、来源权限、时间窗、对象与 base_ref，通过唯一内容写口保存新的不可变 CompositionVersion。旧消息与交付继续打开原来钉定的版本；过期编辑请求保留冲突语义。

原生文字、字幕、声音和视觉对象可以独立修改。播放源码必须可流式读取和寻址；字幕与口播选段依赖真实 ASR 词级时间。新版派生字幕（`aligned_caption_cues`）在生成源头统一走广电标点清洗（`format_caption_punctuation`：中文剥离 `。，、；：`、英文剥离句尾 `. , ; :`，保留语气与数字/域名/缩写）并重映射 `karaoke_focus` 词级偏移；用户手工独立修改的字幕在派生更新时保留。`extract_subject` 支持按源区间 `[start_seconds, end_seconds]` 本地零积分抠出透明前景（返回从 `0.0s` 起播的无声 WebM）；`preview()` 除常规碰撞外同步检出 9:16 平台安全区越界（`feed_safe_zone`）与全屏静态挖洞遮罩（`fullscreen_hole_mask`）。`inspect_timeline`（支持 `version_id` 查看任意历史版本）与 `inspect_clip`（含 `ProgramObject` 源码、全属性动画与音频 `audio_profile`）投影当前状态；`update_visual` 负责静态布局/变换（`x`/`y`/`scale`/`rotation`）与 J/L-Cut（`audio_lead_seconds`/`audio_trail_seconds`），`animate_object` 负责全属性关键帧与动效预设，`trim_clip` 支持单条或 `items[1..64]` 批量裁切及延长无动画静态图片/文字/图形/程序/调整层，`remove_clip` 仅从时间线移除片段并返回 `media_preserved: true`（底层项目素材与快照保持完整），`set_mask` 支持几何蒙版与跨层 AE Track Matte（`shape="matte"`），`insert_adjustment` 支持跨多镜头调整层与 Power Window 局部调色。增删或移动关键帧、更换缓动、蒙版与跟踪均需对应的帧级验收。

参考视频须先固定为项目 SourceSnapshot。探测结果提供采样画面、估算切点和可辨识的音轨结构，实拍或三维资产的可复刻程度由画面证据与用户提供的源素材决定。缺少视觉空镜时可检索并导入许可明确的图片或视频。导入保留来源、署名和内容摘要；候选本身不占时间线。

## 2. 分镜、Scrub 与 Inspector

成片详情按 Output 固定的渲染规格读取旁白词轨。词级时间以成片秒数表示，包含源片段裁切、播放速率和轨道入点；悬停或键盘聚焦时显示起止时间。点击词会定位播放头，点击浮层的「引用到对话」会把当前 Output、原词与毫秒级区间放入草稿。缺少实测词轴的片段只保留分镜定位。

分镜按需呈现。显式动态检查按确切版本、digest 与目标窗口读取局部 spec。最小 Inspector 使用明确的 Text Clip 和 TextObject 调整字号。拖动、试听和 seek 使用本地草稿，Apply 才提交带 base_ref 的直接 Op 批；相关修改一批原子落一个新版本。Output 的 region mention 提供帧时间、源像素和归一化选区，服务端据此投影当前候选目标；选区本身不证明内部对象可编辑。保留取消、失败回滚、键盘操作与刷新恢复。

编辑能力保持有界。用户通过 Chat 操作轨道与对象。自由时间线工作台与离线客户端渲染超出当前范围。高级合成与跟踪按实际工具和可验证的编辑粒度逐项验收。现行交付按视频卡的下载能力提供。

### 2.1 HTML 草稿点选与框选

Workbench 列出每个版本的 `content_digest` 与 `supports_html_runtime`。打开草稿时，向该项目和版本的 `runtime-bundle` 发布端点发起 POST，一次取得 API 入口、v1 清单与音频事件。API 校验所有者并从不可变版本编译，Render 校验包内字节并在统一确定性 HTML 运行时中执行。

浏览器凭限路径 HttpOnly Cookie 打开 API 代理入口。沙箱内的字体、媒体与宿主音频加载器凭短期票据读取包内资产。票据绑定登录会话和版本，最长有效 15 分钟，退出登录即失效。Render 通过 `ROOKIE_PREVIEW_MEDIA_ORIGINS` 配置远程素材的 HTTPS 源。代理透传入口的 CSP，沙箱 iframe 发出 `ready` 时即可在第 0 帧引用对象。[HTML 运行时契约](HTML_RUNTIME_CONTRACT.md#1-包入口身份与加载策略)

宿主播放音频，并按同一时钟逐帧 seek。点选或框选时暂停画面，命中框相对已提交帧的作品可视区。点击命中对象将其加入当前 Chat 草稿，删除 chip 即撤销引用。服务端依据所属项目及不可变版本核验摘要、帧、场景、clip 与对象，并检查选框的归一化边界。可信引用存入 opening 的 `intent`，仅在模型动态上下文中投影。气泡和刷新历史显示用户原文。切换版本清除待决请求、选区与播放状态。

预览按清单的四组 `audio_buses` 接线，与包内四个 `<rookie-audio-group>` 对应。宿主按采样事件的 `source_sha256` 读取包内资产，验摘要再解码。空事件保持静音。人声侧链闪避、保音高变速和时间曲线需要包提供已处理的预览音源。音轨无法按声明播放时，播放器提示音频错误，画面仍可定位和引用。

## 3. 验收

- 在真实上传视频中用 ASR 词轴定位，核对自然语言选段、原生字幕和字幕手改保护。对明确引用、歧义和模型与用户目标不一致的情况检查服务端钉版及零误写。
- 局部属性编辑应只改目标，覆盖预览、取消、Apply、409、键盘操作与刷新。比较同一版本的预览和成片实际帧及音频。
- 修订保存不触发制作或扣费。制作需要现有授权，交付读取该消息钉定的视频。精确编辑扩展和完整视听验收由当前视频合同跟踪。
