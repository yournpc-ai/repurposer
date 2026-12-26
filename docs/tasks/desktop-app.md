# Open in Agent 与 Rookie Desktop——统一架构与迭代合同

> Status: ACTIVE（更新于 2026-12-26 · 已并入主仓 `main`，包含 **本机 CLI 统一接入 `PlanTurn` 共用前置层（Turn-Scoped MCP）**、**桌面端统一多语言（跟随 `repurposer-lang` 实时切换）**、**macOS 原生录屏（`⇧⌘6`）与本机资产库（`/assets?tab=local`）**、**本地渲染路由与硬件探测（`LocalRenderService`）**、**Creator Ops 创作者运营工作台**、**8 平台 Chrome 伴侣扩展 v0.2.2**、**Web/Desktop 统一 4-Tab 模型选择器**、**原生 macOS 单色 Retina 菜单栏模板图标**）· 所有 **Open in Agent**、**Rookie Desktop** 与 **创作者自媒体运营（`/ops`）** 迭代的唯一权威架构与施工合同。早期 Codex 隔离验证与五秒换镜基线归档于 [Rookie for Agents](rookie-for-agents.md)；全局排期归 [PROGRESS §0](../PROGRESS.md#0-当前里程碑与施工序列)。

---

## 0. 北极星、轨道边界与产品铁律

### 0.1 北极星：桌面端闭环运营 + 自带额度零积分剪片

本线的核心目标有两条并行主轴：
1. **社区增长闭环**：用 Rookie Desktop 稳定完成 **「后台巡检社区（YouTube / X / 全网）→ 自动建会话与右侧社区线索工作台 → 一键用 Rookie 开拍回应短片 / 主 Chrome 预填评论人工发送 → 记账复盘」**。
2. **自带额度全能力剪片**：支持用户自带 **API Key（方案 A）** 或 **本机 CLI 订阅（方案 B：agy / Claude Code）** 驱动 Rookie 完整的视频剪辑、网页采集、素材管理与预览能力（推理 0 积分，仅云端媒体生成与正式 MP4 导出按原规则计费）。

### 0.2 轨道边界与单助手减法原则

- **与成片主线解耦**：成片审美、导演提示词、渲染内核画质与原生 Chat 制片体验由成片主线独立演进。本线只管「桌面壳、本机模型/CLI 接入、Direct MCP 能力桥接、定时任务与浏览器协同、Web 外跳与插件分发」，**直接复用主线 `EDITOR_TOOLS` / 技能 / 渲染器，绝不另造第二套剪辑引擎**。
- **单助手原则**：一条片子内不拆多 Bot；桌面端只有「同步做片子」与「异步定时巡检」两种节奏，且定时任务每次运行直接沉淀为侧栏标准会话 + 右侧工作台 Tab，与正常聊天完全同构。
- **Monorepo 与职责边界**：
  - 同仓包含 `apps/desktop`（Electron + TypeScript，**零运行时 npm 依赖**）与 `apps/browser-extension`（Chrome MV3 伴侣扩展，**零构建步骤**），已在主仓 `main` 直接维护并与本地 `:3000`/`:8000`/`:3001` 服务协同开发。
  - Desktop 以远程外壳加载 `apps/web`，不维护第二套前端；`apps/web` **零 Electron 运行时硬耦合**（纯 Web 环境下 `window.rookieDesktop === undefined`，定时任务、桌面顶栏、本地模型页签、本机录屏标签全部自动隐藏）。

---

## 1. 社区定时巡检与宣发闭环（已落码）

```mermaid
flowchart LR
    A["定时任务 / 手动运行<br/>YouTube · X · 全网"] --> B["3 档浏览器协同抓 live 动态<br/>Chrome 扩展 / YouTube 公开直连 / 内置隔离窗口"]
    B --> C["统一执行引擎<br/>Rookie 云端 / BYOK / 本机 CLI"]
    C --> D["自动建 Rookie Project<br/>+ 侧栏 local:* 会话 + Markdown 简报"]
    C --> E["桌面端 SQLite 台账<br/>leads（按日/按 runId）"]
    D --> F["右侧工作台「社区线索」Tab<br/>CommunityLeadsPane"]
    E --> F
    F --> G["一键「填入输入框开拍」<br/>同会话直接用 Rookie 拍回应短片"]
    F --> H["一键「浏览器打开并预填评论」<br/>主 Chrome 预填草稿 · 人工点击发送"]
```

### 1.1 桌面端自有台账（本地 SQLite `desktop.db`）

- **存储**：Electron 内置 Node 的 `node:sqlite`（WAL + `busy_timeout`），路径 `~/Library/Application Support/Rookie/desktop.db`（`0600`），完全独立于外部插件，主进程是唯一写入者。
- **核心表结构**（见 [store.ts](../../apps/desktop/src/main/ledger/store.ts)）：
  - `automations`：`id`, `name`, `kind`（`leads` | `general`）, `platform`（`youtube` | `x` | `web`）, `search_query`, `provider_id`, `prompt`, `model`（`null` 表示跟随首页 Composer 默认模型）, `timeout_sec`, `enabled`, `cron_expr`, `timezone`, `catch_up_on_wake`, `next_run_at`。
  - `automation_runs`：`id`, `task_id`, `trigger`（`manual` | `cron` | `wake_catchup`）, `status`, `provider_id`, `started_at`, `finished_at`, `output_text`, `error`, `usage_json`, `lead_count`, `project_id`, `session_id`。
  - `leads`：`product_name`, `platform`, `post_url`, `website_url`, `published_at`, `comment_count`, `visual_angle`, `comment_draft`, `composer_prompt`, `video_created`, `commented`, `skipped`, `actual_comment`, `comment_url`, `project_id`, `run_id`, `notes`，唯一键 `(day, post_url)`。
  - `local_sessions` & `local_turns`：持久化本机 CLI 做片会话与定时任务生成的侧栏会话（`local:*`）。
- **内置模板**（[templates.ts](../../apps/desktop/src/main/tasks/templates.ts)）：`builtin-youtube-scout`（YouTube 热门视频巡检）、`builtin-x-scout`（X 社区动态巡检）、`builtin-daily-leads`（每日全网推广线索）；可编辑不可删除。
- **调度与唤醒**（[scheduler.ts](../../apps/desktop/src/main/tasks/scheduler.ts)）：本地 Cron 调度器 + macOS `powerMonitor`（`resume` / `unlock-screen`）唤醒补跑（跨触发点**至多补跑 1 次**，绝不刷屏）；前端采用人类可读频率选择器（每天 / 工作日 / 每周 / 每隔几小时 / 仅手动），**绝不向用户暴露原始 Cron 字符串**。

### 1.2 自动会话化与右侧工作台交互

- 每次定时任务启动，[TaskService](../../apps/desktop/src/main/tasks/service.ts) 自动调用 `POST /api/v1/projects` 建项并创建侧栏 `local:*` 会话，实时推送 `TurnView` 进度帧；完成后：
  - 会话正文输出结构化 Markdown 简报；
  - Sidebar 后台完成会话自动亮起**蓝色未读圆点**（点击查看后消除）；
  - 系统原生通知点击直跳对应 `/projects/$projectId?c=$sessionId`；
  - 打开该会话时，右侧工作台自动打开 **「社区线索」Tab**（[CommunityLeadsPane.tsx](../../apps/web/src/components/workbench/CommunityLeadsPane.tsx)），支持一键预填评论（人工发送）、一键填入当前会话 Composer 开拍、标记已评论/跳过；若平台缺登录态则在会话与侧栏优雅提示引导，绝不强弹登录窗口打扰用户。

---

## 2. Direct MCP 能力总线（53 云端 + 7 桌面原生 = 60 零积分工具）

### 2.1 架构：薄桥接单一事实源（已落码）

不再手工维护一份容易漂移的第二套工具定义。后端通过薄桥接层动态把现役零积分 `EDITOR_TOOLS` 与确定性 Studio/素材能力透出至 `/api/v1/mcp`（Streamable HTTP JSON-RPC 2.0），遵循同一底线：**严禁在直连 MCP 工具内部调用 Rookie 云端 LLM 或静默扣费**。

| 分层模块 | 工具数量 | 代表工具（全量零积分） | 源码座位 |
|---|---:|---|---|
| **时间线与版本核心** | 5 | `rookie_read_timeline`、`rookie_read_media`、`rookie_editor_schema`、`rookie_write_timeline`、`rookie_preview_timeline` | [timeline_mcp.py](../../apps/api/app/platform/timeline_mcp.py) |
| **Studio 信息、Skill 与免费素材库** | 7 | `rookie_project_info`、`rookie_list_skills`、`rookie_read_skill`、`rookie_search_music`、`rookie_search_stickers`、`rookie_search_stock_media`、`rookie_list_outputs` | [studio_mcp.py](../../apps/api/app/platform/studio_mcp.py) |
| **薄桥接剪辑与采集工具** | 36 | 动态映射 31 个零积分 `EDITOR_TOOLS`（`rookie_set_sequence`、`rookie_insert_program`、`rookie_insert_visual`、`rookie_set_subtitles`、`rookie_insert_audio`、`rookie_insert_burst_montage`、`rookie_insert_adjustment`、`rookie_set_camera`/`mask`/`visual_fx`/`clip_speed`/`color_grade`/`post_process`/`transition`/`layer_order`、`rookie_animate_object`、`rookie_edit_audio_clip`、`rookie_update_visual`、`rookie_move_clip`/`trim_clip`/`split_clip`/`remove_clip`、`rookie_inspect_timeline`/`clip`/`source_frames`、`rookie_extract_frame`、`rookie_track_motion`、`rookie_search_3d_models`、`rookie_arrange_music`、`rookie_configure_timeline`、`rookie_preview`）+ 5 个确定性扩展（`rookie_capture_web`、`rookie_search_sfx_library`、`rookie_search_voices`、`rookie_probe_reference_video`、`rookie_quote_export`） | [editor_mcp_bridge.py](../../apps/api/app/platform/editor_mcp_bridge.py) |
| **录屏快捷换源** | 3 | `rookie_inspect_recordings`、`rookie_replace_recording`、`rookie_preview_recording` | [direct_mcp.py](../../apps/api/app/platform/direct_mcp.py) |
| **签名上传与登记** | 2 | `rookie_create_media_upload`、`rookie_register_media` | [draft_images.py](../../apps/api/app/platform/draft_images.py) |
| **桌面端本地原生扩展（仅 Desktop MCP 代理合并）** | 7 | `desktop_list_authorized_folders`、`desktop_scan_folder`、`desktop_probe_local_media`（`ffprobe`）、`desktop_extract_local_frames`（`ffmpeg`）、`desktop_upload_local_file`（直传云端 TOS 并登记）、`desktop_list_leads`、`desktop_notify` | [desktopTools.ts](../../apps/desktop/src/main/sessions/desktopTools.ts)、[localMcpBridge.ts](../../apps/desktop/src/main/sessions/localMcpBridge.ts) |

- **明确排除的高风险/付费异步或重复工具**（`EXCLUDED_EDITOR_TOOLS`）：`export_video`、`generate_image`、`generate_video`、`generate_voice`、`design_voice`、`extract_subject`、`generate_music`、`insert_sfx`、`instantiate_template`、`search_stickers`（其中 `search_stickers` 已由 `studio_mcp` 暴露为 `rookie_search_stickers`；其余外部 Agent 永不静默扣费，导出通过 `rookie_quote_export` 返回精确报价与 `studio_url`，由用户在 Studio 确认）。
- **尚待按需补齐的 MCP 项（M5/M6）**：
  - 模板只读/实例化（`rookie_list_templates`、`rookie_instantiate_template`）；
  - 确定性风格帧预览与端侧抠像（`rookie_render_style_frames`、`rookie_extract_subject`、`rookie_insert_sfx`）；
  - 付费动作带确认锚点的交接工具（`rookie_request_export` / `rookie_request_voice` / `rookie_request_media`）。
- **公开 Skill 同步**：[render_public_skill_markdown](../../apps/api/app/platform/api_keys.py#L300)（`/api/v1/agent/skill.md`）已同步声明完整的 53 工具分层地图与零积分铁律。

---

## 3. Web `Open in Agent` 修复与插件分发（M5 待开工 · 已拍板聚焦 4 目标）

改造 [OpenInAgentMenu.tsx](../../apps/web/src/components/settings/OpenInAgentMenu.tsx) 与 [agentHandoff.ts](../../apps/web/src/lib/agentHandoff.ts)（等主仓成片主线与音频并发施工稳定后启动）：
1. **聚焦 4 个核心宿主（用户已明确放弃 Cursor 与 DSH）**：**WorkBuddy、ChatGPT、Claude、Gemini**。本地 MCP 宿主默认签发工程级直连 Key；网页版 ChatGPT / Claude / Gemini 在 OAuth 远程 MCP 就绪前绝不输出 `codex mcp add` / `$ROOKIE_API_KEY` 命令行黑话。
2. **Deeplink 剪贴板兜底**：点击外跳协议时同步复制提示词并弹出 Toast。
3. **缩短建 Key 路径**：项目页菜单提供「为当前项目生成直连 Key（0 积分）」。
4. **标准插件包**：提供与 `/api/v1/agent/skill.md` 同源的标准插件配置与安装说明（无硬编码密钥）。

---

## 3.5 Creator Ops 创作者运营工作台与 8 平台 L1 预填分发（已落码 · 实机跑通 6+ 平台）

在保留独立 `/automations`（定时任务调度器）的前提下，新增桌面端专属 `/ops`（**创作者运营中心**），覆盖全球 + 国内 **8 大视频平台**（海外：YouTube、X、TikTok、Instagram；国内：小红书、抖音、B站、微信视频号）。

### 3.5.1 本地存储与领域服务（共享 `desktop.db`）
- **5 张新表**（[apps/desktop/src/main/ops/store.ts](../../apps/desktop/src/main/ops/store.ts)）：
  - `creator_profiles`（创作者档案，内置不可删预设 `preset-rookie-growth`）
  - `watchlist_accounts`（7 个可巡检平台的对标账号池；微信视频号显式标记 `supportsScout = false`）
  - `viral_items`（高增速爆款池，含流速评分、`ViralHookBreakdown` 三段拆解与一键开拍 `composerPrompt`）
  - `publications`（多平台分发台账，含本地 MP4/封面路径、AI 标识、状态机 `draft | prefilled | awaiting_user | published | failed`，**绝不自动标记 `published`**）
  - `metric_snapshots`（24h / 72h / 7d / 手动复盘快照，自动汇总每周复盘摘要）
- **核心服务与 IPC**（[platforms.ts](../../apps/desktop/src/main/ops/platforms.ts)、[service.ts](../../apps/desktop/src/main/ops/service.ts)、[ipcAdapter.ts](../../apps/desktop/src/main/ops/ipcAdapter.ts)）：
  - 暴露预加载命名空间 `window.rookieDesktop.ops`（21 个 IPC 通道，镜像于 [apps/web/src/lib/opsTypes.ts](../../apps/web/src/lib/opsTypes.ts)）。
  - **一次性安全本地媒体分发**（[extensionBridge.ts](../../apps/desktop/src/main/browser/extensionBridge.ts)）：`GET http://127.0.0.1:47318/media/<one-time-token>` 严格校验 `X-Rookie-Extension: 1` 与 `chrome-extension://` Origin，用后即焚；扩展通过 `DataTransfer` 跨进程安全注入各平台 `<input type="file">`。
  - **快速健康检查**：`GET /ping` 毫秒级响应（彻底消除弹窗连接状态等 20s 长轮询假离线）。

### 3.5.2 Chrome 伴侣扩展 v0.2.2（纯原生 MV3 模块化 8 驱动）
- 目录：[apps/browser-extension/](../../apps/browser-extension/)（零构建步骤，8 个独立驱动 `drivers/{youtube,x,tiktok,instagram,xiaohongshu,douyin,bilibili,channels}.js` + `drivers/index.js` + affectUI 风格 `popup.html`/`popup.js`）。
- **核心能力（L1 人工确认铁律：永不点击发布/发送/发表按钮）**：
  - 实时检测 8 平台登录态（Cookie 永不离开 Chrome，仅报布尔位）；
  - **本地视频 + 原生文案预填**：
    - **X**：桌面端直接生成原生 `https://x.com/intent/post?text=...` + `[role="dialog"]` 选区兜底 + 自动挂载本地 MP4（已实机验证 47s 视频 + 文案一次到位）；
    - **YouTube Studio**：穿透 Shadow DOM 收集 `#textbox[contenteditable="true"]` 精准写入标题 + 说明（覆写裸文件名）+ 自动上传 MP4（已实机验证）；
    - **TikTok / B站**：自动上传 MP4 + 标题/文案预填（已实机验证）；
    - **小红书**：兼容新版标题与 TipTap/ProseMirror 正文编辑器（`ClipboardEvent("paste")` 优先）+ 180s `MutationObserver` 防覆盖延时补填；
    - **微信视频号**：穿透 `<wujie-app>` Shadow DOM + 同源 `iframe`，使用 `el.ownerDocument` / `defaultView` 跨 frame 注入文件与短标题/视频描述 + 微信扫码检测；
    - **抖音**：穿透 Shadow DOM / 同源 `iframe`，区分主站与 `creator.douyin.com` 独立登录/扫码态，非破坏性识别「未发布视频草稿」提示并回传非敏感诊断日志；
  - **只读创作者后台数据同步**：支持同源只读读取作品数据并自动导入未匹配作品。

### 3.5.3 扁平去卡片化三栏 Studio UI 规范（`/ops` 与 `/automations` 统一标准）
- **统一单白底画布 + 1px 细线右面板**（[StudioSidePanelContext.tsx](../../apps/web/src/components/StudioSidePanelContext.tsx)、[_app.tsx](../../apps/web/src/routes/_app.tsx)）：
  - 与「资产库」对齐为同一块完整圆角白底主画布（不留割裂灰缝；侧栏已与 `main` 对齐移除 `/presets` 预设库）；中栏与右栏以 **1px 竖向细线（`border-l border-border`）** 隔开，左右顶栏严格齐平在 **48px（`h-12`）**，右上角配备 `PanelRight` 折叠/展开按钮，支持左边缘拖拽调宽与宽度持久化。
- **彻底去卡片化（`agent-guardrails` + `agent-skills` 视觉语言）**：
  - 全站 `/ops` 与 `/automations` **零 `<Card>` 框套框、零原生 `<button>/<input>/<select>/<textarea>`**（全部 affectUI Clean 组件 + Hugeicons）；
  - 纯靠**字重对比 + 留白 spacing + 顶部 6px 分段状态条 + 56px 扁平网格行 + 22×22 微阴影图标贴片 + 内缩 1px 细线（悬停/选中隐去并浮起 3% 浅灰底）**表达层级；
  - **拒绝 3 秒消失的敷衍 Toast**：预填遇到未登录 / 扫码 / 验证码 / 仅传了视频文案未命中时，在右栏顶部持久展示琥珀/红色「需要你介入」阻塞块 + 3 步执行轨迹 +「我已处理，立即重试」「复制完整文案」「标记已发布」动作；
  - **4 个运营任务域**（[_app.ops.tsx](../../apps/web/src/routes/_app.ops.tsx)）：① **分发看板**（[PublishHubSection.tsx](../../apps/web/src/components/ops/PublishHubSection.tsx)，看板 3 泳道 + 列表视图 + 右栏精修/介入/新建包）、② **爆款与线索**（[CommunityLeadsSection.tsx](../../apps/web/src/components/ops/CommunityLeadsSection.tsx) + [ViralRadarSection.tsx](../../apps/web/src/components/ops/ViralRadarSection.tsx)）、③ **数据复盘**（[AnalyticsLoopSection.tsx](../../apps/web/src/components/ops/AnalyticsLoopSection.tsx)，`StatCard` + `TrendChart` + `CompactBreakdown`）、④ **品牌规范**（[CreatorProfileSection.tsx](../../apps/web/src/components/ops/CreatorProfileSection.tsx)，`agent-guardrails` 规则开关含「人工发布硬锁」+ 实时文案护栏试测器）。
  - **同步升级的独立定时任务页**（[_app.automations.tsx](../../apps/web/src/routes/_app.automations.tsx)）：取消弹窗编辑，改为右栏实时配置 + 失败完整报错直显与一键重试。

### 3.6 统一 4-Tab 模型选择器与 `b.ai` / MiniMax 双轨目录（已落码 · Web & Desktop 一套代码）
- **Web 与 Desktop 100% 同源**：彻底统一至 [ComposerModelPicker.tsx](../../apps/web/src/components/composer/ComposerModelPicker.tsx) + [model-picker-clean.tsx](../../apps/web/src/components/ui/model-picker-clean.tsx)（旧 `DesktopModelPicker` 不再作为独立选择器，仅复用其 `QuotaDonutRing`/`QuotaWindowRow`）。
  - 顶层 4-Tab 滑块（`对话 | 视频 | 图片 | 音频`）+ 双向 Scroll-Spy + 底部滚动积分/说明栏（`↑↓ ↵`）；
  - **触发按钮**：直接展示当前图标 + 模型名 + 浅灰思考深度（如 `✦ Gemini Neon 深度 ⌄`）；彻底移除裸露 `<ReasoningEffortPill>` 回退态，加载中仅渲染同高骨架占位且 [composerModels.ts](../../apps/web/src/lib/composerModels.ts) 支持失败后 1.5s 静默重试；
  - **桌面端排序与表格解耦**（`isDesktop` 门控）：**本机订阅**（带剩余额度圆环）以 `aboveTable: true` 置于最上方且完全脱离速度/质量/成本表格；`模型 | 速度 质量 成本` 表头置于其下并吸顶（`position: sticky; top: 0`），向下滚动到云端/视频/图片/音频时自动贴顶；
  - **Hover 浮卡**：移除主面板底部常驻思考控件，收拢进侧边 Hover 浮卡（160ms 宽限防抖、自动左右翻边）；卡片内保留单开关 `增强思考`（关即极速并自动收起分段条，开则直接展示无重复的 `均衡 / 深度 / 极深 / 极限` 分段条），视觉对齐 affectUI Clean 几何规范；
  - **品牌图标单一事实源**（[ModelBrandIcons.tsx](../../apps/web/src/components/composer/ModelBrandIcons.tsx)）：Rookie 内置引擎（`minimal-underscore-v3` 音乐、`faster-whisper` 字幕识别）直接引用 `<LogoMark />`（换 Logo 自动联动）；Seedance 视频模型使用 ByteDance 蓝青四柱 `SeedanceBrandMark`；OpenAI/Claude/Gemini/MiniMax/DeepSeek 全彩标覆盖。
- **`b.ai` / MiniMax 双轨目录（严格按 `BAI_API_KEY` 门控）**（[config.py](../../apps/api/app/config.py)、[bai.py](../../apps/api/app/providers/bai.py)、[media_registry.py](../../apps/api/app/providers/media_registry.py)）：
  - **配置了 `BAI_API_KEY`**：
    - 对话：`MiniMax-M4`、`DeepSeek-Flash`、`gpt-6.3-astra`、`gpt-6.2-astra`、`gpt-6.2-sol`、`claude-opus-5.5`、`claude-sonnet-5.5`（不加载 `b.ai` DeepSeek）；
    - 视频（3 档）：`seedance-2.6`（旗舰最好）、`seedance-2.0`（性价比默认）、`seedance-2.0-mini`（最经济）；
    - 图像（2 款）：`minimax-h3-image`（默认）、`gpt-image-2`；
    - 音频：`minimal-underscore-v3`（Rookie 内置）、`speech-2.8-turbo`（默认）/`speech-2.8-hd`、`faster-whisper-base`（Rookie 内置字幕识别）。
  - **未配置 `BAI_API_KEY`（线上无该 env 时）**：自动干净回落为纯 MiniMax（`MiniMax-M4`、`DeepSeek-Flash`、`MiniMax-H3`、`image-01`、`speech-2.8-turbo`/`hd`）+ Rookie 内置引擎，绝不暴露或路由至 `b.ai`。

---

## 4. Rookie Desktop 总体架构（现役实现）

```mermaid
flowchart TD
    subgraph Chrome["用户主 Chrome（可选 · 推荐）"]
        EXT["apps/browser-extension (MV3 零构建)<br/>后台非激活页巡检 · 一键预填回复 · Cookie 不离浏览器"]
    end

    subgraph Desktop["apps/desktop (Electron Main + Preload · 零运行时依赖)"]
        W["Window & Tray<br/>macOS hiddenInset · 原生单色 Retina Template 菜单栏 · 跟随页面语言(i18n) · 唤醒监听 · 原生通知"]
        P["Preload Bridge (sandbox)<br/>白名单 Origin · window.rookieDesktop (12 命名空间)"]
        REC["ScreenRecorder + LocalRecordingsLibrary<br/>macOS ⇧⌘6 独立分区透明框选 · 原生 screencapture + ffmpeg · 本机 127.0.0.1 Range 播放入库 /assets"]
        R["LocalModelRelay (方案 A + B 统一反向隧道)<br/>WS /desktop/llm-relay · Keychain 加密 BYOK · 派发 cli_turn_start"]
        CLI["RelayCliExecutor (方案 B · 交互制片)<br/>每会话 1 条持久 agy --acp / ClaudeSessionRunner (KV Cache 复用)<br/>Single-Owner 权限仲裁 (含 rookie_<hex> 去重名)"]
        SESS["LocalSessionService (定时巡检本地会话)<br/>供 TaskService 承载侧栏 local:* 巡检简报"]
        MCP["LocalMcpBridge (127.0.0.1 临时口)<br/>动态切 turn-scoped /desktop/cli-mcp/{token} + 7 desktop_* 工具<br/>预览图落盘 · Studio 热刷"]
        TASK["TaskService + AutomationScheduler<br/>Cron · 唤醒补跑(最多1次) · AbortSignal 立即停止"]
        BR["CommunityBrowserService + ExtensionBridgeServer<br/>127.0.0.1:47318 多 Profile 隔离长轮询 RPC + 一次性媒体分发<br/>3 档协同：Chrome 扩展 v0.2.2 / YouTube 公开直连 / 内置隔离窗"]
        DB[("Local SQLite desktop.db (0600 · 10 表)<br/>automations · runs · leads · local_sessions/turns · 5 张 Ops 表")]
    end

    subgraph Cloud["现有云端服务（Web & Desktop 100% 共用前置层）"]
        WEB["apps/web (TanStack Start SSR · 零 Electron 耦合)"]
        API["apps/api<br/>唯一 /chat (PlanTurn) · desktop_cli_loop · /desktop/llm-relay<br/>/desktop/cli-mcp/{token} · /automations/run · /mcp · /auth/oauth"]
        REN["apps/render (HTML+CDP 渲染引擎)"]
    end

    EXT <-->|"HTTP Long-Poll RPC + GET /media/<token>"| BR
    W --> WEB
    WEB <--> P
    P <--> R
    P <--> SESS
    P <--> TASK
    P <--> BR
    P <--> REC
    R <--> CLI
    CLI <--> MCP
    SESS <--> MCP
    TASK --> BR
    TASK --> DB
    SESS --> DB
    R <-->|"WS 反向通道 (Key/订阅均不出本机)"| API
    MCP -->|"Turn-Scoped MCP (直连活体 PlanTurn.execute)"| API
    TASK -->|"云端/BYOK 走 /automations/run；CLI 走本机"| API
    API --> REN
```

### 4.1 Electron 原生外壳、安全红线与 OAuth 鉴权

- **窗口、导航与菜单栏图标**：
  - macOS `titleBarStyle: "hiddenInset"` + `DesktopTopBar`（红绿灯留空、侧栏开关、前进/后退、`⌘K` 全局命令搜索、右侧工作台页签条透传、窗口几何持久化）；UA 携带 `RookieDesktop/<version>` 让 `apps/web` SSR 首屏即渲染桌面壳，零闪烁。
  - **原生 macOS 菜单栏模板图标**：从 [LogoMark.tsx](../../apps/web/src/components/LogoMark.tsx) 的 `LOGO_GLYPH_PATH` 抽出纯折带 `R` 剪影（[trayTemplate.svg](../../apps/desktop/src/main/assets/trayTemplate.svg)），生成无振铃 `18×18`（`@1x`）与 `36×36`（`@2x` Retina）纯黑 Alpha 模板图，[index.ts](../../apps/desktop/src/main/index.ts#L468-L471) 在 macOS 直接加载 `trayTemplate.png`（不经 `.resize()` 保留 `@2x` 清晰度）并调用 `icon.setTemplateImage(true)`，自动随浅/深色菜单栏反色；Windows/Linux 保留彩色 `tray.png`。
  - **本地渲染探测与路径解析**（[localRender.ts](../../apps/desktop/src/main/render/localRender.ts)）：`resolveDefaultWorkspaceRoot()` 自上而下探测仓根，确保源码态（`src/main/render/`）与打包态（`dist/main.cjs`）均可稳定定位 `scratch/ffmpeg-static/ffmpeg` 与 `apps/render/src/server.ts`。
  - **桌面端统一多语言（`zh` / `en`）**：[i18n.ts](../../apps/desktop/src/main/i18n.ts) 统一管理顶部菜单栏 Tray、macOS 应用菜单（[menu.ts](../../apps/desktop/src/main/menu.ts)）、录屏浮层与系统通知文案；启动时从 `repurposer-lang` cookie 读取并持久化 `locale.json`，Web 内切换语言时经 `app.setLocale` 实时推送主进程并原地重建 Tray 与应用菜单。
  - **macOS 原生录屏与本机资产库**（[recorder/service.ts](../../apps/desktop/src/main/recorder/service.ts)、[recorder/localLibrary.ts](../../apps/desktop/src/main/recorder/localLibrary.ts)）：
    - 通过 Tray 或全局快捷键 `⇧⌘6` 唤起独立隔离分区 `rookie-recorder-overlay` 的透明虚线框选浮层（独立预加载脚本 [recorderOverlay.ts](../../apps/desktop/src/preload/recorderOverlay.ts)，绝不暴露 `window.rookieDesktop`），调用系统原生权限申请（仅保留 macOS 原生「录屏与系统录音」/麦克风弹窗，严禁绕过 TCC），由 `/usr/sbin/screencapture` 捕获并经本机 `ffmpeg` 快速封装落盘至 `~/Movies/Rookie Recordings`（同时自动加入授权目录）。
    - `LocalRecordingsLibrary` 启动仅监听 `127.0.0.1` 随机端口 + 启动期 256-bit 随机令牌的本地媒体服务（支持 HTTP `206 Partial Content` 拖拽播放、白名单 Origin CORS 与 `.thumbs/` 封面提取）；录屏结束后静默入库，用户可在 `/assets` 的 **「本机 / Local」** 标签（及「全部 / All」顶部）直接预览播放、访达定位、删除或一键带入首页新对话，不强制上传云端。
- **安全红线**：`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、`webSecurity: true`；所有 IPC 校验顶层受信 Origin；Live 预览 iframe、离线页与第三方页面拿不到 `window.rookieDesktop`；外部链接交系统浏览器（仅 `persist:rookie-community` 隔离登录窗豁免，允许 HTTPS 登录跳转并剥离 Electron UA 标识）。
- **桌面 OAuth 登录**（[desktopAuth.ts](../../apps/desktop/src/main/auth/desktopAuth.ts)）：系统浏览器完成 Google/GitHub OAuth（RFC 8252 + PKCE S256），经 `rookie://auth/callback` 回跳主进程换取会话并推送给渲染进程；同时在登录/登出时经 `models.syncAuth(token)` 同步 Bearer token 至主进程内存（供 `LocalModelRelay`、`ProjectMcpKeyStore`、`TaskService` 使用）。

### 4.2 方案 A：本机 BYOK 多厂商中继（已落码）

- **后端原生多厂商 Provider**（[apps/api/app/providers/llm/](../../apps/api/app/providers/llm/)）：原生实现 `anthropic.py`、`openai.py`、`gemini.py` 与 `openai_chat.py`（MiniMax / DeepSeek），与云端 ToolLoop 完整兼容（多模态图片/工具调用全放开，不截断、不向 SSE/前端暴露思考流）。
- **桌面端白名单中继**（[models/store.ts](../../apps/desktop/src/main/models/store.ts)、[models/relay.ts](../../apps/desktop/src/main/models/relay.ts)）：API Key 经 macOS Keychain（`safeStorage`）加密存本地，服务器永不触碰明文 Key；桌面端经 `/api/v1/desktop/llm-relay` WebSocket 接收无 Key 请求，仅向官方白名单主机转发并流式回传；本机推理记入 `conversation_usage` 但 **0 积分**；断线不降级扣服务器额度。

### 4.3 方案 B：本机 CLI 订阅统一接入 `PlanTurn` 共用前置层（已落码 · 实机跑通制片方案链路）

- **唯一共用聊天前置层（零分叉铁律）**：
  - [ThreadScreen.tsx](../../apps/web/src/components/chat/ThreadScreen.tsx) 已彻底移除独立的 `sendLocalCliTurn` 分叉，云端、BYOK（`local:*`）与本机 CLI（`cli:*`）三档模型 **100% 同走 `POST /api/v1/chat` → `PlanTurn`**，完全复用规范导演提示词 `video_editor.j2`、`assemble_video_round`、`PlanTurn.execute()`、`turn_projection`、`WorkFold`、`StyleFrames` 5 帧 CoverFlow 与 `ask_user` 卡片。
  - **后端 Turn-Scoped MCP 闭环**（[desktop_cli_loop.py](../../apps/api/app/chat/desktop_cli_loop.py)、[desktop_relay.py](../../apps/api/app/platform/desktop_relay.py)、[plan_turn.py](../../apps/api/app/chat/plan_turn.py)）：
    - `PlanTurn` 识别 `cli:(agy|claude-code):<model>` 后，经既有 `/api/v1/desktop/llm-relay` WS 派发 `cli_turn_start` 并注册单轮临时路由 `POST /api/v1/desktop/cli-mcp/{turn_token}`，把当前 `assembly.tools` 超集（内联展开 `#/$defs/...` 避免 CLI 丢失嵌套 `ask_user.items[].options[]`）直接桥接到活体 `PlanTurn.execute()`；
    - 跨 HTTP MCP 回调完整透传轮次级 `ContextVar`（`turn_trace`、会话计量账本、用户所选媒体模型、思考深度），精准记账 `input/output/cachedTokens`（`cost_usd=0.0`）并产出完整 `turn_trace`；
    - 同步对齐 `main @ 658b6c4c` 的 step-gated 中间说明、共享 `PlanTurn._ask_user` 空选项硬拦截、`on_tool_stream` 实时状态、以及独立 worker 保护（[editor_media.py](../../apps/api/app/chat/editor_media.py) & [editor_recovery.py](../../apps/api/app/chat/editor_recovery.py) 确认无活跃 WS 隧道时绝不抢占或误杀桌面端 `cli:*`/`local:*` 轮次）。
  - **桌面端持久会话执行器**（[relayCliExecutor.ts](../../apps/desktop/src/main/sessions/relayCliExecutor.ts)、[acpClient.ts](../../apps/desktop/src/main/sessions/acpClient.ts)、[claudeRunner.ts](../../apps/desktop/src/main/sessions/claudeRunner.ts)、[localMcpBridge.ts](../../apps/desktop/src/main/sessions/localMcpBridge.ts)）：
    - 每个 Rookie `conversationId` 绑定 1 条持久 `agy --acp` 或 `ClaudeSessionRunner` 会话（跨轮复用 KV Cache，支持多模态图片直传、断线首轮自动重连一次与完整 token/cache 上报）；
    - `LocalMcpBridge` 支持每轮动态切换上游路由（`setSessionUpstream`），同时合并 7 个 `desktop_*` 本机工具、预览图落盘 `0700` 会话目录、捕获 `version_ref` 触发右侧 Studio 热刷；
    - **Single-Owner 权限仲裁器**（[capabilities.ts](../../apps/desktop/src/main/sessions/capabilities.ts)）：放行 `agy` 多会话自动去重命名的 `rookie_<hex>` MCP 服务器及 schema/brain 路径，强制 Rookie 专属工具走 Rookie MCP，同时允许宿主原生搜索/生图等互补能力。
  - **共享前后端体验打磨（Web & Desktop 同享）**：
    - **Live Proposal 流式提案**（[plan_turn.py](../../apps/api/app/chat/plan_turn.py)、[style_frames.py](../../apps/api/app/chat/style_frames.py)、[turn_projection.py](../../apps/api/app/chat/turn_projection.py)、[AssistantText.tsx](../../apps/web/src/components/chat/rows/AssistantText.tsx)）：`submit_proposal` 完成即持久化 `opening.intent["live_proposal"]`，平滑流式文本原子跳过连续 `#workbench:frame/...` 片段，彻底消除 5 帧 CoverFlow 在正文中间凭空插队跳变；
    - **分镜表不自动弹出**：[DirectorScriptCard.tsx](../../apps/web/src/components/chat/video/DirectorScriptCard.tsx) 仅静默向 `WorkbenchContext` 注册文档，由用户主动点击行内链接或右侧 Studio 面板再打开；
    - **纯净 Thinking 状态与重试边界计时**：[turn_projection.py](../../apps/api/app/chat/turn_projection.py) 在 `thinking` 间隙保留新鲜 `update_focus`、并在跨越 `resume_after_seq` 重试边界时封口旧 `action_run` 防止脏时间戳拉长计时；[WorkFold.tsx](../../apps/web/src/components/chat/WorkFold.tsx) 与 [thinking-state-clean.tsx](../../apps/web/src/components/ui/thinking-state-clean.tsx) 保持折叠条克制纯粹。
  - **独立定时任务会话**：[sessions/service.ts](../../apps/desktop/src/main/sessions/service.ts) 与 `local_sessions`/`local_turns` 专职承载后台巡检自动化（`TaskService`）生成的侧栏 `local:*` 简报会话，不再承担交互式剪片分叉。

### 4.4 IPC 契约（现役源码真相）

完整契约见 [apps/desktop/src/shared/protocol.ts](../../apps/desktop/src/shared/protocol.ts)（Web 端类型镜像于 [apps/web/src/lib/desktop.ts](../../apps/web/src/lib/desktop.ts) 与 [apps/web/src/lib/opsTypes.ts](../../apps/web/src/lib/opsTypes.ts)），包含 **12 个**只读冻结命名空间：

- `env`：`isDesktop`, `appVersion`, `platform`
- `app`：`setLocale`（同步 Web 当前 `zh`/`en` 语言并刷新原生菜单/Tray）、`onAction`（菜单与通知动作：`new-project` / `open-automations` / `open-ops` / `open-assets-local` / `open-settings` / `open-search` / `toggle-sidebar` / `go-back` / `go-forward` / `{ type: "open-conversation", projectId, sessionId }`）
- `auth`：`startBrowserLogin`, `onSession`, `onError`
- `agents`：`listProviders`, `listSessions`, `getSessionTurns`, `startTurn`, `cancelTurn`, `deleteSession`, `onEvent`
- `models`：`listProviders`, `saveProvider`, `testProvider`, `listCliProviders`, `saveCliProvider`, `testCliProvider`, `launchCliLogin`, `listEnabled`, `relayStatus`, `syncAuth`, `onChanged`
- `automations`：`list`, `upsert`, `remove`, `runNow`, `cancelRun`, `listRuns`, `syncDefaultModel`, `onRunEvent`
- `leads`：`list`, `listByRun`, `update`, `summary`
- `files`：`listAuthorizedFolders`, `pickAuthorizedFolder`, `removeAuthorizedFolder`
- `browser`：`getStatus`, `openLogin`, `logout`, `openReply`, `installExtension`, `onChanged`
- `ops`：创作者运营 21 个通道（`getOverview`、`listProfiles`/`upsertProfile`/`setDefaultProfile`/`removeProfile`、`listWatchlist`/`upsertWatchlist`/`removeWatchlist`/`scanWatchlistAccount`、`listViralItems`/`updateViralItemStatus`、`generatePlatformCopies`/`listPublications`/`createPublishBatch`/`updatePublication`/`removePublication`/`launchPublishPrefill`/`pickMediaFile`、`listMetricSnapshots`/`recordMetricSnapshot`/`syncCreatorMetrics`）
- `render`：本地渲染路由（`getCapabilities`, `getStatus`, `ensureLocal`, `stopLocal`）
- `recorder`：原生录屏与本机资产库（`getState`, `openOverlay`, `stop`, `cancel`, `openFolder`, `revealLast`, `listRecordings`, `deleteRecording`, `revealRecording`, `onChanged`）

---

## 5. 3 档浏览器协同与人工确认红线（已落码）

### 5.1 绝对红线
- **绝不做无人值守社媒写操作**：无论是 Chrome 扩展还是内置浏览器，**永不点击发送/发布/点赞/关注**；仅做只读巡检和打开原帖预填评论草稿，最后一步永远由用户本人点击发送。
- **Cookie 永不离开 Chrome**：扩展只向 `127.0.0.1:47318` 上报 `yt=0|1` / `x=0|1` 布尔状态与 DOM 抽取的帖子元数据，严禁导出或传输原始 Cookie。

### 5.2 三档协同策略（[communityBrowser.ts](../../apps/desktop/src/main/browser/communityBrowser.ts)）

| 档位 | 触发条件 | 巡检方式 | 回复交接方式 |
|---|---|---|---|
| **Tier 1（主推）** | 已加载 [apps/browser-extension](../../apps/browser-extension)（MV3）并连上 `127.0.0.1:47318` | 在主 Chrome 后台开非激活标签页（`active: false`）静默抓取，直接复用主 Chrome 登录态与代理；支持多 Chrome Profile 并发连接（按 `cid` / `remotePort` 隔离，无 204 互踢闪烁），自动路由到已登录目标平台的 Profile | 在主 Chrome 激活打开原帖、滚动到评论区并预填草稿（同步复制剪贴板） |
| **Tier 2（零扩展兜底）** | 未安装扩展 | YouTube 走快速公开 HTML（`ytInitialData`）直连抓取（<1s，免登录，响应 `AbortSignal` 立即停止）；X 提示连接扩展或内置登录 | 复制草稿到剪贴板并用系统默认浏览器打开原帖 |
| **Tier 3（可选独立小号）** | 用户主动点击「内置窗口登录」 | Electron `persist:rookie-community` 隐藏无声窗口抓取（响应 `AbortSignal` 立即销毁） | 在内置独立窗口打开原帖并预填草稿 |

- **安装体验**：定时任务页与右侧边栏均采用**内联折叠展开 3 步指引**（[ExtensionInstallDisclosure.tsx](../../apps/web/src/components/automations/ExtensionInstallDisclosure.tsx)）+ 访达高亮选中 `browser-extension` 文件夹直接拖入 Chrome；未来上架 Chrome Web Store 后配置 `ROOKIE_CHROME_EXTENSION_STORE_URL` 环境变量即可无缝切换为商店一键直跳。
- **本人账号发布（M2 剩余项）**：官方 API（TikTok / Instagram / YouTube Data API）优先 + 无接口平台上传页交接，留待权限就绪后按 [DISTRIBUTION.md](../DISTRIBUTION.md) 接入。

---

## 6. 里程碑全景与当前施工状态（2026-12-26）

| 里程碑 | 范围 | 当前状态 | 已验证证据 | 尚未完成的实机/后续项 |
|---|---|---|---|---|
| **M1 · 原生桌面壳与 CLI 底座** | Electron 原生壳（`hiddenInset`、顶栏、`⌘K`、原生 macOS 单色 Retina 模板菜单栏图标、OAuth PKCE、Onboarding）、登录 Shell PATH 解析、SQLite 台账、一键开拍 | **已并入 `main` 并实机跑通壳体** | Desktop 104/104 单测、Web 核心与 Studio 契约单测全绿、API OAuth 16 单测；`smoke` / `smoke:auth` 与 macOS 菜单栏模板图标实机通过 | 连接生产域名验证真实 Google/GitHub OAuth 回跳、Live 预览 iframe 桥隔离与框选回归 |
| **M2 · 定时任务、Cron 与 3 档浏览器协同** | `/automations` 工作台、统一 3 额度任务引擎、本地 Cron + macOS 休眠唤醒补跑（最多 1 次）、自动建侧栏会话 + 右侧「社区线索」Tab + 未读蓝点、Chrome MV3 伴侣扩展 + 3 档协同 | **核心已并入 `main`，Chrome 扩展已实机连上 YouTube** | `scheduler.test.ts`、`service.test.ts`、`extensionBridge.test.ts`（含多 Profile 隔离防闪烁）、`communityBrowser.test.ts` 全通过 | ① 实机走完 X / YouTube 完整巡检 → 侧栏会话 → 右侧线索预填评论 → 填入 Composer 开拍出片闭环；② 本人账号发布交接（§5.2）；③ Chrome 扩展打包上架 Web Store（可选） |
| **M2.5 · Creator Ops 创作者运营中心、扩展 v0.2.2 与统一模型选择器** | `/ops` 与 `/automations` 扁平去卡片化三栏工作台、5 张 Ops SQLite 表、8 平台 MV3 伴侣扩展、统一 Web/Desktop 4-Tab 模型选择器（本机订阅置顶脱离速度表 + 触发器深度 + Hover 思考控制 + Rookie `<LogoMark>` / Seedance 图标 + `b.ai`/MiniMax 双轨目录） | **已并入 `main`，6+ 平台实机跑通** | Desktop 104/104 单测、API `test_bai_provider_and_billing` 21/21、Web `ComposerModelPicker` / `composerModels` / `ops-ui` / `parity` / `monochrome-studio` 全绿、扩展 11 个 JS `node --check` 全绿 | 刷新扩展至 `0.2.2` 复验抖音上传诊断；验证 `minimax-h3-image` / `seedance-2.6/2.0/2.0-mini` 实机出图出视频 |
| **M3 · 方案 A：本机 API Key 多厂商中继** | Keychain 加密存 Key、白名单转发器、`/api/v1/desktop/llm-relay` WS 反向通道、原生 Anthropic/OpenAI/Gemini/MiniMax/DeepSeek Provider、0 积分计量、独立 worker 护栏 | **已并入 `main`** | `test_desktop_relay.py`、`test_llm_providers_multi.py`、Desktop `store.test.ts` 全通过；`video_reviewer` 已切动态路由（优先跟随主模型，不支持看片自动隔离回落 MiniMax） | ① 修复 `preview.py` 纯文本模型审片回退；② 实机跑通 1 条 BYOK 成片回合 |
| **M4 · 方案 B：本机 CLI 订阅统一接入 `PlanTurn` 持久做片** | `POST /api/v1/chat` 统一前置层 + `desktop_cli_loop.py` Turn-Scoped MCP、`RelayCliExecutor` 持久 `agy --acp`/`ClaudeSessionRunner`（KV Cache 复用）、`#/$defs` 内联与 `ask_user` 校验、`rookie_<hex>` 权限仲裁、Live Proposal 流式提案 + CoverFlow 无跳变 + 取消分镜表自动弹出、完整 `turn_trace`/0 积分计量/ContextVar 透传/独立 worker 保护 | **已并入 `main` 并完成真实口播/科普 1080p@60fps 全链路导片验收** | API Desktop/CLI/LiveProposal/StepGated 单测、Desktop **104/104** 单测、Web `DirectorScriptCard`/`WorkFold`/`WorkbenchPane` 等单测全绿 | 持续回归 Studio 手改与多轮续改三向接力 |
| **M4.5 · 桌面端统一多语言、macOS 原生录屏与本机资产库 + 本地渲染探测** | `i18n.ts`（Tray/应用菜单/录屏浮层/通知实时跟随 `repurposer-lang`）、macOS `⇧⌘6` 透明框选录屏（`rookie-recorder-overlay` 隔离浮层、仅原生系统权限流、`screencapture` + 本机 `ffmpeg`）、`LocalRecordingsLibrary`（`127.0.0.1` 令牌 `206 Range` 播放与封面提取）直入 `/assets?tab=local` 与一键带入新对话、`LocalRenderService` 打包态根路径修复 | **已落码并启动运行** | Desktop `helpers.test.ts`、`localLibrary.test.ts`、`localRender.test.ts`（全套 **104/104**）+ Web `_app.assets.test.tsx` 等全绿 | 真机完成一次完整框选录屏 → `/assets?tab=local` 播放 → 一键带入对话闭环回归；后续清理 `apps/desktop` 历史遗留 24 条 `tsc` 债 |
| **M5 · 剩余 Direct MCP + Web Open in Agent + 插件包** | 补齐模板/风格帧/抠像 MCP 工具、`OpenInAgentMenu.tsx` 聚焦 4 宿主（WorkBuddy / ChatGPT / Claude / Gemini）与 deeplink 兜底、标准插件公开包 | **待开工** | 53+7 零积分工具已就位且 `/api/v1/agent/skill.md` 已同步 | 补齐模板/风格帧/抠像 MCP 工具、改造 Web `OpenInAgentMenu`、产出标准插件清单 |
| **M6 · 付费交接、打包分发与跨平台** | `rookie_request_export` 确认锚点交接、Codex CLI 接入、macOS `.dmg` 签名公证 + 自动更新、Windows 适配、Phase 2 本地渲染评估 | **待开工** | `rookie_quote_export` 报价工具已就位 | 签名公证流水线、Windows 壳适配与正式发布演练 |

---

## 7. 明确不做与已否决撤回项（严禁回潮）

- **已明确否决并彻底移除（切勿重新引入）**：
  - ❌ **为本机 CLI 另造第二套聊天前置层或独立导演提示词**——云端、BYOK 与本机 CLI 100% 共享 `POST /api/v1/chat` + `PlanTurn` + `video_editor.j2`，本机 CLI 只通过 Turn-Scoped MCP 回连活体 `PlanTurn.execute()`；
  - ❌ **实时轮次自动弹出右侧分镜表（`director_script`）**——仅静默注册文档，用户主动点击对话链接或右侧 Studio 面板才打开；
  - ❌ **macOS 菜单栏使用带黑底方块的 App Icon**——必须使用纯单色透明底 `@1x`/`@2x` `Template` 图标并设 `setTemplateImage(true)`；
  - ❌ **Gmail OAuth / Resend 邮件 / 日报系统（`daily_report`）/ 本地 Git 提交日报 / Webhook 投递**（偏离视频产品核心，用户已明确叫停撤回）；
  - ❌ **UI 中展示原始 Cron 字符串**（如 `0 9 * * *`）——一律用人类可读频率描述；
  - ❌ **SSE 或前端 UI 展示模型思考流（reasoning/thinking）**——架构红线，只传 tool 调用与正文回复；
  - ❌ **为扩展安装新开多余的 `127.0.0.1` 引导网页标签页**——统一使用桌面端卡片内联展开组件；
  - ❌ **模型选择器降级回退成裸露的独立 `深度 ⌄`（`ReasoningEffortPill`）形态**——加载态只显示安静骨架，绝不闪变；
  - ❌ **侧栏 `/presets`（预设库）入口与 `b.ai` DeepSeek 默认项**——均已对齐产品决策移除。
- **长期不可逾越红线**：
  - 不触碰成片主线导演提示词、渲染画质与主观审美；
  - 不做无人值守社媒自动发帖/评论/点赞，不绕过验证码，不托管多账号，不把 Chrome 原始 Cookie 传出浏览器；
  - 直连 MCP 永不静默调用 Rookie 云端 LLM 或扣费；
  - 本机对话、定时任务与线索台账留在 `desktop.db`，不回灌 `apps/api` 数据库。

### 待拍板项
1. **方案 A 模态不足兜底**：本机 BYOK 模型不支持视频审片等模态时，是明确提示改走服务器模型计费还是跳过该步骤（M3 实机验收前确认）。

---

## 8. 本地开发启动方式

直接从主仓 `/Users/sylas/repurposer` 启动（默认对接本地 Web `:3000`、API `:8000`、Render `:3001`）：

1. **构建并启动 Rookie Desktop**：`cd apps/desktop && npm run dev`（或分开执行 `npm run build && npm run start`）；如需指向其他本地端口或域名，可通过环境变量 `ROOKIE_DESKTOP_URL` / `ROOKIE_DESKTOP_API_URL` 覆盖。
2. **运行 Desktop 单测**：`cd apps/desktop && npm test`（现役 104 项）。
3. **Chrome 伴侣扩展**：在 Chrome `chrome://extensions` 开启开发者模式，把 `apps/browser-extension` 拖入页面（代码改动后点击扩展卡片 **↻ 刷新** 即可生效）。
