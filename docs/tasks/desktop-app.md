# Open in Agent 与 Rookie Desktop——统一架构与迭代合同

> Status: ACTIVE（更新于 2026-12-22 · 分支 `feat/desktop-shell`，已合入 `main @ 49fb2905`，最新包含 **Creator Ops 创作者运营工作台**、**8 平台 Chrome 伴侣扩展 v0.2.2**、**扁平去卡片化三栏 Studio 布局**、**Web/Desktop 统一 4-Tab 模型选择器与 `b.ai`/MiniMax 双轨目录**）· 所有 **Open in Agent**、**Rookie Desktop** 与 **创作者自媒体运营（`/ops`）** 迭代的唯一权威架构与施工合同。早期 Codex 隔离验证与五秒换镜基线归档于 [Rookie for Agents](rookie-for-agents.md)；全局排期归 [PROGRESS §0](../PROGRESS.md#0-当前里程碑与施工序列)。

---

## 0. 北极星、轨道边界与产品铁律

### 0.1 北极星：桌面端闭环运营 + 自带额度零积分剪片

本线的核心目标有两条并行主轴：
1. **社区增长闭环**：用 Rookie Desktop 稳定完成 **「后台巡检社区（YouTube / X / 全网）→ 自动建会话与右侧社区线索工作台 → 一键用 Rookie 开拍回应短片 / 主 Chrome 预填评论人工发送 → 记账复盘」**。
2. **自带额度全能力剪片**：支持用户自带 **API Key（方案 A）** 或 **本机 CLI 订阅（方案 B：agy / Claude Code）** 驱动 Rookie 完整的视频剪辑、网页采集、素材管理与预览能力（推理 0 积分，仅云端媒体生成与正式 MP4 导出按原规则计费）。

### 0.2 轨道边界与单助手减法原则

- **与成片主线解耦**：成片审美、导演提示词、渲染内核画质与原生 Chat 制片体验由成片主线独立演进。本线只管「桌面壳、本机模型/CLI 接入、Direct MCP 能力桥接、定时任务与浏览器协同、Web 外跳与插件分发」，**直接复用主线 `EDITOR_TOOLS` / 技能 / 渲染器，绝不另造第二套剪辑引擎**。
- **单助手原则**：一条片子内不拆多 Bot；桌面端只有「同步做片子」与「异步定时巡检」两种节奏，且定时任务每次运行直接沉淀为侧栏标准会话 + 右侧工作台 Tab，与正常聊天完全同构。
- **Monorepo 与隔离纪律**：
  - 同仓新增 `apps/desktop`（Electron + TypeScript，**零运行时 npm 依赖**）与 `apps/browser-extension`（Chrome MV3 伴侣扩展，**零构建步骤**）。
  - 本线在独立 `git worktree`（`/Users/sylas/repurposer/.worktrees/desktop`，分支 `feat/desktop-shell`）开发；**严禁触碰主仓 `/Users/sylas/repurposer` 及 `:3000`/`:8000` 服务**。
  - Desktop 以远程外壳加载 `apps/web`，不维护第二套前端；`apps/web` **零 Electron 运行时硬耦合**（纯 Web 环境下 `window.rookieDesktop === undefined`，定时任务、桌面顶栏、本地模型页签全部自动隐藏）。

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
| **薄桥接剪辑与采集工具** | 36 | 动态映射零积分 `EDITOR_TOOLS`（`rookie_insert_program`、`rookie_insert_visual`、`rookie_insert_text`、`rookie_insert_audio`、`rookie_insert_shape`、`rookie_insert_burst_montage`、`rookie_insert_adjustment`、`rookie_set_camera`/`mask`/`visual_fx`/`clip_speed`/`color_grade`/`post_process`/`transition`/`layer_order`、`rookie_animate_object`、`rookie_edit_text`/`shape`/`audio_clip`、`rookie_update_visual`、`rookie_move`/`trim`/`split`/`remove_clip`、`rookie_inspect_timeline`/`clip`/`source_frames`、`rookie_extract_frame`、`rookie_track_motion`、`rookie_configure_timeline`、`rookie_preview`）+ 5 个确定性扩展（`rookie_capture_web`、`rookie_search_sfx_library`、`rookie_search_voices`、`rookie_probe_reference_video`、`rookie_quote_export`） | [editor_mcp_bridge.py](../../apps/api/app/platform/editor_mcp_bridge.py) |
| **录屏快捷换源** | 3 | `rookie_inspect_recordings`、`rookie_replace_recording`、`rookie_preview_recording` | [direct_mcp.py](../../apps/api/app/platform/direct_mcp.py) |
| **签名上传与登记** | 2 | `rookie_create_media_upload`、`rookie_register_media` | [draft_images.py](../../apps/api/app/platform/draft_images.py) |
| **桌面端本地原生扩展（仅 Desktop MCP 代理合并）** | 7 | `desktop_list_authorized_folders`、`desktop_scan_folder`、`desktop_probe_local_media`（`ffprobe`）、`desktop_extract_local_frames`（`ffmpeg`）、`desktop_upload_local_file`（直传云端 TOS 并登记）、`desktop_list_leads`、`desktop_notify` | [desktopTools.ts](../../apps/desktop/src/main/sessions/desktopTools.ts)、[localMcpBridge.ts](../../apps/desktop/src/main/sessions/localMcpBridge.ts) |

- **明确排除的高风险/付费异步工具**（`EXCLUDED_EDITOR_TOOLS`）：`export_video`、`generate_image`、`generate_video`、`generate_voice`、`design_voice`、`extract_subject`、`insert_sfx`、`instantiate_template`（外部 Agent 永不静默扣费；导出通过 `rookie_quote_export` 返回精确报价与 `studio_url`，由用户在 Studio 确认）。
- **尚待按需补齐的 MCP 项（M5/M6）**：
  - 模板只读/实例化（`rookie_list_templates`、`rookie_instantiate_template`）；
  - 确定性风格帧预览与端侧抠像（`rookie_render_style_frame`、`rookie_extract_subject`、`rookie_insert_sfx`）；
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
  - 暴露第 10 个预加载命名空间 `window.rookieDesktop.ops`（21 个 IPC 通道，镜像于 [apps/web/src/lib/opsTypes.ts](../../apps/web/src/lib/opsTypes.ts)）。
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
        W["Window & Tray<br/>macOS hiddenInset · 托盘常驻 · 唤醒监听 · 原生通知"]
        P["Preload Bridge (sandbox)<br/>白名单 Origin · window.rookieDesktop"]
        R["LocalModelRelay (方案 A)<br/>WebSocket 反向中继 · Keychain 加密 Key · 白名单直连"]
        SESS["LocalSessionService (方案 B)<br/>AgyAcpClient (持久 ACP) · ClaudeSessionRunner<br/>CliCapabilityRegistry · Single-Owner 权限仲裁"]
        MCP["LocalMcpBridge (127.0.0.1 临时口)<br/>上游 53 云端工具 + 7 desktop_* 工具<br/>预览图落盘 · Studio 热刷"]
        TASK["TaskService + AutomationScheduler<br/>Cron · 唤醒补跑(最多1次) · AbortSignal 立即停止"]
        BR["CommunityBrowserService + ExtensionBridgeServer<br/>127.0.0.1:47318 多 Profile 隔离长轮询 RPC<br/>3 档协同：Chrome 扩展 / YouTube 公开直连 / 内置隔离窗"]
        DB[("Local SQLite desktop.db (0600)<br/>automations · runs · leads · local_sessions · local_turns")]
    end

    subgraph Cloud["现有云端服务"]
        WEB["apps/web (TanStack Start SSR · 零 Electron 耦合)"]
        API["apps/api<br/>/chat · /desktop/llm-relay · /automations/run · /mcp · /auth/oauth"]
        REN["apps/render (HTML+CDP 渲染引擎)"]
    end

    EXT <-->|"HTTP Long-Poll RPC (cid/remotePort 隔离)"| BR
    W --> WEB
    WEB <--> P
    P <--> R
    P <--> SESS
    P <--> TASK
    P <--> BR
    SESS <--> MCP
    TASK --> BR
    TASK --> DB
    SESS --> DB
    R <-->|"WS 反向通道 (Key 不出本机)"| API
    MCP -->|"工程级 MCP Key (safeStorage)"| API
    TASK -->|"云端/BYOK 走 /automations/run；CLI 走本机"| API
    API --> REN
```

### 4.1 Electron 原生外壳、安全红线与 OAuth 鉴权

- **窗口与导航**：macOS `titleBarStyle: "hiddenInset"` + `DesktopTopBar`（红绿灯留空、侧栏开关、前进/后退、`⌘K` 全局命令搜索、右侧工作台页签条透传、窗口几何持久化）；UA 携带 `RookieDesktop/<version>` 让 `apps/web` SSR 首屏即渲染桌面壳，零闪烁。
- **安全红线**：`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、`webSecurity: true`；所有 IPC 校验顶层受信 Origin；Live 预览 iframe、离线页与第三方页面拿不到 `window.rookieDesktop`；外部链接交系统浏览器（仅 `persist:rookie-community` 隔离登录窗豁免，允许 HTTPS 登录跳转并剥离 Electron UA 标识）。
- **桌面 OAuth 登录**（[desktopAuth.ts](../../apps/desktop/src/main/auth/desktopAuth.ts)）：系统浏览器完成 Google/GitHub OAuth（RFC 8252 + PKCE S256），经 `rookie://auth/callback` 回跳主进程换取会话并推送给渲染进程；同时在登录/登出时经 `models.syncAuth(token)` 同步 Bearer token 至主进程内存（供 `LocalModelRelay`、`ProjectMcpKeyStore`、`TaskService` 使用）。

### 4.2 方案 A：本机 BYOK 多厂商中继（已落码）

- **后端原生多厂商 Provider**（[apps/api/app/providers/llm/](../../apps/api/app/providers/llm/)）：原生实现 `anthropic.py`、`openai.py`、`gemini.py` 与 `openai_chat.py`（MiniMax / DeepSeek），与云端 ToolLoop 完整兼容（多模态图片/工具调用全放开，不截断、不向 SSE/前端暴露思考流）。
- **桌面端白名单中继**（[models/store.ts](../../apps/desktop/src/main/models/store.ts)、[models/relay.ts](../../apps/desktop/src/main/models/relay.ts)）：API Key 经 macOS Keychain（`safeStorage`）加密存本地，服务器永不触碰明文 Key；桌面端经 `/api/v1/desktop/llm-relay` WebSocket 接收无 Key 请求，仅向官方白名单主机转发并流式回传；本机推理记入 `conversation_usage` 但 **0 积分**；断线不降级扣服务器额度。

### 4.3 方案 B：本机 CLI 订阅持久会话（已落码）

- **持久会话引擎**（[sessions/service.ts](../../apps/desktop/src/main/sessions/service.ts)、[acpClient.ts](../../apps/desktop/src/main/sessions/acpClient.ts)、[claudeRunner.ts](../../apps/desktop/src/main/sessions/claudeRunner.ts)）：
  - **agy（Antigravity CLI）**：使用持久 `agy --acp` 协议（多轮上下文完整保活、支持多模态图片附件直传、精确 `--effort` 思考档位与真实配额读取）；**彻底弃用早期无状态 `-p` 单轮拼接黑客方案**。
  - **Claude Code**：支持多轮会话持久化与模型档位选择。
  - **零配置工程级 MCP Key**（[projectKeys.ts](../../apps/desktop/src/main/sessions/projectKeys.ts)）：首次为项目启动本机 CLI 自动签发 `mcp_project_id` 受限 Key 存 Keychain，`401` 自动清缓存重签，登出自动吊销。
  - **Single-Owner 权限仲裁器 & 能力探测**（[capabilities.ts](../../apps/desktop/src/main/sessions/capabilities.ts)）：启动后异步探测 CLI 原生工具清单；在 ACP 权限回调中，对 Rooke 专属能力（如 `rookie_capture_web`）强制路由到 Rookie MCP，同时放行宿主原生搜索/生图等互补能力。
  - **本地 MCP 代理与 Studio 热刷**（[localMcpBridge.ts](../../apps/desktop/src/main/sessions/localMcpBridge.ts)）：聚合 53 云端工具 + 7 个 `desktop_*` 本机工具；把 MCP 返回的预览帧图片落盘到 `0700` 会话目录防止 CLI 吞图；捕获任何带 `version_ref` 的写入回执即推送 `workbench_version_updated` 触发右侧 Studio 实时热刷。

### 4.4 IPC 契约（现役源码真相）

完整契约见 [apps/desktop/src/shared/protocol.ts](../../apps/desktop/src/shared/protocol.ts)（Web 端类型镜像于 [apps/web/src/lib/desktop.ts](../../apps/web/src/lib/desktop.ts) 与 [apps/web/src/lib/opsTypes.ts](../../apps/web/src/lib/opsTypes.ts)），包含 **10 个**只读冻结命名空间：

- `env`：`isDesktop`, `appVersion`, `platform`
- `app`：`onAction`（菜单与通知动作：`new-project` / `open-automations` / `open-ops` / `open-settings` / `open-search` / `toggle-sidebar` / `go-back` / `go-forward` / `{ type: "open-conversation", projectId, sessionId }`）
- `auth`：`startBrowserLogin`, `onSession`, `onError`
- `agents`：`listProviders`, `listSessions`, `getSessionTurns`, `startTurn`, `cancelTurn`, `deleteSession`, `onEvent`
- `models`：`listProviders`, `saveProvider`, `testProvider`, `listCliProviders`, `saveCliProvider`, `testCliProvider`, `launchCliLogin`, `listEnabled`, `relayStatus`, `syncAuth`, `onChanged`
- `automations`：`list`, `upsert`, `remove`, `runNow`, `cancelRun`, `listRuns`, `syncDefaultModel`, `onRunEvent`
- `leads`：`list`, `listByRun`, `update`, `summary`
- `files`：`listAuthorizedFolders`, `pickAuthorizedFolder`, `removeAuthorizedFolder`
- `browser`：`getStatus`, `openLogin`, `logout`, `openReply`, `installExtension`, `onChanged`
- `ops`：创作者运营 21 个通道（`getOverview`、`listProfiles`/`upsertProfile`/`setDefaultProfile`/`removeProfile`、`listWatchlist`/`upsertWatchlist`/`removeWatchlist`/`scanWatchlistAccount`、`listViralItems`/`updateViralItemStatus`、`generatePlatformCopies`/`listPublications`/`createPublishBatch`/`updatePublication`/`removePublication`/`launchPublishPrefill`/`pickMediaFile`、`listMetricSnapshots`/`recordMetricSnapshot`/`syncCreatorMetrics`）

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

## 6. 里程碑全景与当前施工状态（2026-12-22）

| 里程碑 | 范围 | 当前状态 | 已验证证据 | 尚未完成的实机/后续项 |
|---|---|---|---|---|
| **M1 · 原生桌面壳与 CLI 底座** | Electron 原生壳（`hiddenInset`、顶栏、`⌘K`、托盘、OAuth PKCE、Onboarding）、登录 Shell PATH 解析、SQLite 台账、一键开拍 | **已落码并实机跑通壳体** | Desktop 67/67 单测、Web 74/74 文件（384/384 用例）全绿、API OAuth 16 单测；`smoke` / `smoke:auth` 实机通过 | 连接生产域名验证真实 Google/GitHub OAuth 回跳、Live 预览 iframe 桥隔离与框选回归 |
| **M2 · 定时任务、Cron 与 3 档浏览器协同** | `/automations` 工作台、统一 3 额度任务引擎、本地 Cron + macOS 休眠唤醒补跑（最多 1 次）、自动建侧栏会话 + 右侧「社区线索」Tab + 未读蓝点、Chrome MV3 伴侣扩展 + 3 档协同 | **核心已落码，Chrome 扩展已实机连上 YouTube** | `scheduler.test.ts`、`service.test.ts`、`extensionBridge.test.ts`（含多 Profile 隔离防闪烁）、`communityBrowser.test.ts` 全通过 | ① 实机点一次 X / YouTube 完整巡检 → 侧栏会话 → 右侧线索预填评论 → 填入 Composer 开拍出片闭环；② 本人账号发布交接（§5.3）；③ Chrome 扩展打包上架 Web Store（可选） |
| **M2.5 · Creator Ops 创作者运营中心、扩展 v0.2.2 与统一模型选择器** | `/ops` 与 `/automations` 扁平去卡片化三栏工作台、5 张 Ops SQLite 表、8 平台 MV3 伴侣扩展、合入 `main @ 49fb2905` 并统一 Web/Desktop 4-Tab 模型选择器（本机订阅置顶脱离速度表 + 触发器深度 + Hover 思考控制 + Rookie `<LogoMark>` / Seedance 图标 + `b.ai`/MiniMax 双轨目录） | **已落码，6+ 平台实机跑通，合流全绿** | Desktop 88/88 单测、API `test_bai_provider_and_billing` 21/21、Web `ComposerModelPicker` 7/7 + `composerModels` 4/4 + `ops-ui` 9/9 + `parity` 4/4 + `monochrome-studio` 10/10、扩展 11 个 JS `node --check` 全绿 | 刷新扩展至 `0.2.2` 复验小红书/视频号标题正文与抖音上传诊断；进入真实制片验证阶段（含 `minimax-h3-image` / `seedance-2.6/2.0/2.0-mini` 与本机 CLI 制片走查） |
| **M3 · 方案 A：本机 API Key 多厂商中继** | Keychain 加密存 Key、白名单转发器、`/api/v1/desktop/llm-relay` WS 反向通道、原生 Anthropic/OpenAI/Gemini/MiniMax/DeepSeek Provider、0 积分计量、彩色品牌图标模型选择器 | **已落码（已定位审片回退待修点）** | `test_desktop_relay.py`、`test_llm_providers_multi.py`、Desktop `store.test.ts` 全通过 | ① 等主仓音频/主流程并行 Agent 收尾后，修复 `apps/api/app/tools/video/agents.py:51`（`video_reviewer` import 期硬绑定绕过 `current_local_llm()`）与 `preview.py:875` 纯文本模型审片回退；② 实机跑通 1 条 BYOK 成片回合 |
| **M4 · 方案 B：本机 CLI 订阅持久做片** | `agy --acp` 持久会话、`ClaudeSessionRunner`、工程级 MCP Key 自动签发、53 云端 + 7 `desktop_*` MCP 代理、预览图落盘、Studio 热刷、Single-Owner 权限仲裁、能力探测 | **已落码** | `localMcpBridge.test.ts`、`projectKeys.test.ts`、`acpClient` 权限仲裁单测全通过 | 用真实 agy / Claude Code 订阅在桌面端完成 1 条 0 积分多轨成片 + Studio 手改后三向接力实机验收 |
| **M5 · 剩余 Direct MCP + Web Open in Agent + 插件包** | 补齐模板/风格帧/抠像 MCP 工具、`OpenInAgentMenu.tsx` 聚焦 4 宿主（WorkBuddy / ChatGPT / Claude / Gemini）与 deeplink 兜底、标准插件公开包 | **待主仓主线稳定后开工** | 53 工具已就位且 `skill.md` 已更新 | 补齐剩余零积分工具（先对齐主线最新 `EDITOR_TOOLS` / 音频引擎）、改造 Web `OpenInAgentMenu`、产出标准插件清单 |
| **M6 · 付费交接、打包分发与跨平台** | `rookie_request_export` 确认锚点交接、Codex CLI 接入、macOS `.dmg` 签名公证 + 自动更新、Windows 适配、Phase 2 本地渲染评估 | **待开工** | `rookie_quote_export` 报价工具已就位 | 签名公证流水线、Windows 壳适配与正式发布演练 |

---

## 7. 明确不做与已否决撤回项（严禁回潮）

- **已明确否决并彻底移除（切勿重新引入）**：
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
2. **合并到 `main` 时机**：当前 `feat/desktop-shell` 已合入 `main`（无冲突，全量单测全绿），待用户完成 M2/M3/M4 实机走查后即可合回 `main`。

---

## 8. 本地隔离预览启动方式

> 严禁改动主仓 `/Users/sylas/repurposer` 及其 `:3000`/`:8000` 服务。全部命令在 `/Users/sylas/repurposer/.worktrees/desktop` 执行。

1. **隔离 API（`:8018`）**：加载主仓 `.env` 并覆盖 `CORS_ORIGINS` / `API_PUBLIC_URL=http://localhost:8018` / `WEB_PUBLIC_URL=http://localhost:3018` 启动 `uvicorn app.main:app --host 127.0.0.1 --port 8018`。
2. **隔离 Web（`:3018`）**：`cd apps/web && VITE_API_URL=http://localhost:8018 pnpm exec vite dev --host 127.0.0.1 --port 3018 --strictPort`。
3. **Rookie Desktop**：`ROOKIE_DESKTOP_URL="http://127.0.0.1:3018/home" ROOKIE_DESKTOP_API_URL="http://127.0.0.1:8018" pnpm --dir apps/desktop dev`。
4. **Chrome 伴侣扩展**：在 Chrome `chrome://extensions` 开启开发者模式，把 `apps/browser-extension` 拖入页面（代码改动后点击扩展卡片 **↻ 刷新** 即可生效）。
