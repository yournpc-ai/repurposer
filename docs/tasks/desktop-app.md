# Open in Agent 与 Rookie Desktop——统一架构与迭代合同

> Status: PROPOSED（2026-12-19）· 所有 **Open in Agent** 相关迭代（Rookie Desktop 自用宣发闭环、本机 CLI 订阅直驱、本地定时任务、辅助评论与发布交接、Direct MCP 能力透出、Web 外跳与插件分发）的唯一架构与施工指导合同，尚未开工写码。早期隔离验证与五秒换镜基线保留于 [Rookie for Agents](rookie-for-agents.md)；全局排期归 [PROGRESS §0](../PROGRESS.md#0-当前里程碑与施工序列)。

## 0. 北极星、轨道边界与减法原则

### 0.1 北极星：先让团队自己用 Rookie 稳定运营账号

本线的第一个用户是我们自己。**用 Rookie Desktop 每天稳定完成「找线索与选题 → 用 Rookie 做片 → 辅助互动 → 发布 → 记账复盘」**，用持续产出的真实作品和账号增长证明 Rookie 的视频引擎，这比任何演示都有说服力。

因此里程碑按「自用宣发闭环优先」排序：先交付 **Electron 外壳 + 本机 CLI 运行器（用自有 Agent 额度）+ 定时任务 + 接入现有运营台账 + 一键开拍**，再做辅助评论与发布交接，最后再扩充对外的 Direct MCP 与插件分发。

### 0.2 轨道边界（只管接入与桌面端，不管成片主线）

- **与成片主线解耦**：成片审美、导演方法论、渲染画质、音效/CV 底层能力与原生 Chat 制片体验由成片主线独立迭代。本线只负责「桌面端集成、本机 CLI 接入、定时任务与宣发闭环、Direct MCP 能力透出、外部 Agent 分发」，直接复用主线已有能力，**不另造剪辑/导演引擎，不承担成片主观审美验收**。
- **同一条能力总线，服务两种入口**：Web `Open in Agent`（外跳本机 Codex / Claude Code / Cursor / DSH）与 Rookie Desktop（内嵌本机 CLI）共用同一套 Direct MCP + 公开 Skill。

### 0.3 减法原则

沿用 [LANDING §2](../LANDING.md#长期品牌人格) 的单助手原则：**一条片子内绝不拆导演/剪辑/调色/声音/审片多 Bot**。桌面端只有两种节奏：

- **做片子（同步）**：单一 Rookie 项目工作台，可选云端 Rookie 或本机 CLI。
- **定时任务（异步）**：跨项目的循环工作（线索、选题、竞品、互动草稿）。本质是本地闹钟：到点拉起本机 CLI 跑指令/Skill → 产出清单 → 人工挑选后开拍或互动。

### 0.4 Monorepo 纪律

- 同仓新增 `apps/desktop`（Electron + TypeScript），短分支开发、按里程碑尽早合回 `main`；严禁长期分叉。
- Desktop 以远程外壳加载 `apps/web`，不维护第二套 UI。
- 本机对话、定时任务与运营草稿留在桌面端本地；绝不向 `apps/api` 回灌外部对话表、社媒爬虫或选题中台。

---

## 1. 自用宣发闭环（Phase 1 主路径）

```mermaid
flowchart LR
    A["定时任务<br/>本机 CLI 找线索/选题"] --> B["运营台账<br/>rookie-ops leads"]
    B --> C["一键开拍<br/>预填 composerPrompt 进 Rookie"]
    C --> D["Rookie 做片<br/>云端 Rookie 或本机 CLI + MCP"]
    B --> E["辅助评论<br/>逐条打开原帖 + 草稿，人工发送"]
    D --> F["发布交接<br/>官方接口优先，人工确认"]
    E --> G["记账<br/>log_ops_entry"]
    F --> G
    G --> H["每日复盘<br/>get_daily_ops_summary"]
```

### 1.1 与现有运营台账对齐（不另建数据模型）

团队已在使用 `rookie-ops` 运营台账（`save_daily_leads` / `open_ops_tracker` / `log_ops_entry` / `get_daily_ops_summary`）。桌面端直接对齐其字段，不另造一套线索结构：

| 台账 lead 字段 | 桌面端用途 |
|---|---|
| `productName`、`platform`、`postUrl`、`websiteUrl`、`publishedAt`、`commentCount` | 线索卡片与原帖打开 |
| `commentDraft` | 辅助评论草稿（§5.2） |
| `visualAngle`、`composerPrompt` | 一键开拍预填 Rookie Composer |

- 定时任务可在配置中挂载 `rookie-ops` MCP，由本机 CLI 在运行结束时直接调用 `save_daily_leads` 写台账（保留同日已勾选状态）。
- 桌面端 Automations 页面以台账 lead 为单位展示「开拍」「辅助评论」「标记完成」三个动作；动作完成后调用 `log_ops_entry` 记账（`videoCreated` / `commented` / `actualComment` / `commentUrl`），保证每日复盘数据完整。

### 1.2 一键开拍与做片

- 点击「用 Rookie 开拍」：桌面端以登录态调用 `POST /api/v1/projects` 建项，打开 `/projects/$id` 并把 `composerPrompt`（附 `websiteUrl`）预填进 Composer。
- Phase 1 做片可直接使用**现役云端 Rookie**（内部自用）或现役 Direct MCP 由本机 Codex 直连；本机 CLI 内嵌到同一 `TurnView`（§4.4）在 M3 完成。

---

## 2. Direct MCP 能力透出合同（对外扩展，后置）

现役直连仅暴露 10 个底层工具（时间线读写/Schema/预览、媒体读/传/登记、录屏换源）。音效合成、曲库、免费图库/贴纸、端侧抠像与跟踪、风格帧、模板与 12 个工艺 Skill、网页实录、正式导出交接均未透出（详见 [editor.py](../../apps/api/app/chat/editor.py)、[direct_mcp.py](../../apps/api/app/platform/direct_mcp.py)）。

所有新增直连工具遵守同一底线：**严禁在直连工具内部调用 Rookie 云端 LLM 或静默扣费**。分为「零积分确定性工具」与「付费动作交接工具（仅生成报价与 Studio 确认链接）」。

### 2.1 Batch A（零积分高杠杆）

| 工具组 | 新增 MCP 工具 | 复用座位 |
|---|---|---|
| 工艺 Skill 只读 | `rookie_list_skills`、`rookie_read_skill` | `app/skills/resolution.py`（仅审核通过的创作/工艺 Skill） |
| 模板 | `rookie_list_templates`、`rookie_instantiate_template` | `app/templates/service.py` + 现役 `instantiate_template` |
| 声音与音效 | `rookie_insert_sfx`、`rookie_search_music`、`rookie_search_sfx_library` | `@rookie/sound-engine` v3 + `app/catalog/search.py` |
| 免费图库与贴纸 | `rookie_search_stock_media`、`rookie_import_stock_media`、`rookie_search_stickers` | 现役免 Key 图库与贴纸检索 |
| 端侧 CV 与风格帧 | `rookie_extract_subject`、`rookie_track_motion`、`rookie_extract_frame`、`rookie_render_style_frame` | 现役抠像、跟踪、定格、`/preview-frames` |

### 2.2 Batch B（采集、高频写口与付费交接）

- `rookie_capture_web`、`rookie_probe_reference_video`、`rookie_align_recording`：仅确定性采集/探针/对齐，禁止触发云端 LLM 分析。
- `rookie_insert_text`、`rookie_insert_burst_montage`：只按实测高失败率补封装，不照搬全部 Chat 工具。
- `rookie_quote_export`、`rookie_request_export`（后续 `rookie_request_voice` / `rookie_request_media`）：外部 Agent 只生成报价与带确认锚点的 `studio_url`，用户在 Studio 确认后入队；**外部 Agent 永不直接预占或扣费**。

### 2.3 公共 Skill

升级 [render_public_skill_markdown](../../apps/api/app/platform/api_keys.py#L300) 为「精简接入 + 直连工具分层地图 + 按题材 `rookie_read_skill` + 零积分铁律」，正文保持精炼。

---

## 3. Web `Open in Agent` 修复与插件分发（后置）

改造 [OpenInAgentMenu.tsx](../../apps/web/src/components/settings/OpenInAgentMenu.tsx) 与 [agentHandoff.ts](../../apps/web/src/lib/agentHandoff.ts)：

1. **按宿主能力诚实分组**：本地 MCP 宿主（Codex、Claude Code、DSH、WorkBuddy、Cursor）保留唤起/复制并默认工程级直连 Key；网页版 ChatGPT / Claude 在 OAuth 远程 MCP 就绪前不再发送 `codex mcp add` / `$ROOKIE_API_KEY` 命令行提示。
2. **Deeplink 剪贴板兜底**：点击 `codex://` / `claude://` 时同步复制提示词并弹出 Toast，避免未装客户端时静默失灵。
3. **缩短建 Key 路径**：项目页菜单提供「为当前项目生成直连 Key（0 积分）」。
4. **标准插件包**：提供与 `/api/v1/agent/skill.md` 同源的 `.claude-plugin/plugin.json`、`.cursor-plugin/plugin.json` 与 Codex Skill 安装说明，不含硬编码密钥。

---

## 4. Rookie Desktop 架构

### 4.1 阶段切分

| 能力域 | Phase 1（本合同） | Phase 2（预留） |
|---|---|---|
| 壳与平台 | Electron 远程外壳，**macOS 先行**（团队自用 + 种子用户），预留 Windows 适配层 | Windows 打包、签名/公证与自动更新 |
| 本机 CLI | **P0 Claude Code + Codex**（定时任务与做片共用一个运行器），P1 Gemini CLI + DSH（ACP） | Ollama / BYOK |
| 宣发闭环 | 定时任务 + 运营台账对齐 + 一键开拍 + 辅助评论 + 发布交接 | 按真实痛点补去重记忆、夜间自动出草稿、外部推送 |
| 对话与工作台 | 本地 SQLite + 同构 `TurnView` + 右侧 Studio 热刷 | — |
| 素材与渲染 | 工程、预览与正式导出在云端；预览抽帧本地落盘 | `apps/render` 下沉本地渲染 |

### 4.2 总体架构

```mermaid
flowchart TD
    subgraph Desktop["apps/desktop (Electron Main + Preload)"]
        W["Window & Tray<br/>远程加载 apps/web · 托盘常驻 · 唤醒监听"]
        P["Preload Bridge (sandbox)<br/>白名单 Origin · window.rookieDesktop"]
        A["Local CLI Runner<br/>Claude Code · Codex（定时任务与做片共用）"]
        T["TurnProjector<br/>CLI 流 → 同构 TurnView 事件"]
        K["Keychain (safeStorage)<br/>工程级受限 MCP Key"]
        S["Automations Scheduler<br/>Cron · 唤醒补跑 · 超时清理"]
        B["Assist Browser<br/>独立登录态窗口 · 草稿辅助"]
        DB[("Local SQLite<br/>sessions · automations · runs")]
    end

    subgraph Cloud["现有云端服务"]
        WEB["apps/web"]
        API["apps/api · /api/v1/mcp"]
        REN["apps/render"]
    end

    OPS[("rookie-ops 运营台账")]

    W --> WEB
    WEB <--> P
    P <--> A
    P <--> S
    P <--> K
    P <--> B
    A --> T --> P
    S --> A
    A --> DB
    S --> DB
    A -->|save_daily_leads| OPS
    P -->|log_ops_entry| OPS
    K -->|登录态签发 mcp_project_id Key| API
    A -->|ROOKIE_API_KEY + skill.md| API
    API --> REN
```

### 4.3 Electron 远程外壳与安全红线

选型理由：复用 `apps/web` 的 TanStack Start SSR（[vite.config.ts](../../apps/web/vite.config.ts)）、登录 Cookie 与 Live 预览 `ROOKIE_PREVIEW_PARENT_ORIGIN` 校验（[RENDERING.md §4](../RENDERING.md#4-预览)）；跨平台统一 Chromium，与 CDP 导出一致并为 Phase 2 内嵌 Node 渲染器留路。Rust 仅用于独立二进制或 napi-rs 原生模块（首个候选为本机 MCP 代理，见 §4.5），不作为主壳。

- `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、`webSecurity: true`。
- 所有 IPC 处理器校验 `event.senderFrame.url` 属于受信 Origin；Live 预览 iframe 与第三方页面不得访问 `window.rookieDesktop`。
- 只暴露窄语义 IPC，严禁 `exec`、`spawn` 或任意路径读写。
- 非白名单链接交系统浏览器（辅助评论窗口除外，见 §5.2）；断网展示本地重试页；平台差异收敛到 `apps/desktop/main/platform/`。

### 4.4 本机对话归属与工作台联动

- 本地会话存入 `~/Library/Application Support/Rookie/desktop.db`（`0600`），`local_sessions`、`local_turns`、`local_work_items` 按 `project_id` 关联云端项目；不回写云端 `conversations` / `messages`，不触碰计费与 `ToolLoop`。
- `TurnProjector` 将 CLI 流翻译为 [CHAT_ARCHITECTURE §2](../CHAT_ARCHITECTURE.md#2-turnview-协议) 同构事件，渲染进现役 `TurnView` / `AssistantText`。
- 捕获 `rookie_write_timeline` / `rookie_preview_timeline` 新 `version_ref` 即推送 `workbench.versionUpdated`；本机 CLI、云端 Chat、Studio 手改共用同一 `CompositionVersion`（CAS 保护）。
- `apps/web` 仅在 `window.rookieDesktop` 存在时激活：Composer「本机 Agent（免积分）」分组、侧栏并列本机会话与 **Automations** 入口（中英 `i18n`）、登出钩子。

### 4.5 本机 CLI 适配与零配置鉴权

- **BYOS 合规**：只以子进程调用官方 CLI，不读取或托管第三方 OAuth 凭据；启动前剥离无关 `*KEY*` / `*SECRET*` / `*TOKEN*` / `*PASSWORD*`；Stop 或退出回收整棵进程树。
- **统一接口 `LocalAgentAdapter`**：`detect()`、`runTurn(input, emit)`、`cancel(turnId)`、`dispose()`。定时任务与做片共用同一运行器，区别只在是否注入项目 MCP Key 与是否投影到 `TurnView`。
- **按任务挂载 MCP**：做片会话注入 Rookie 工程级 MCP；定时任务按配置挂载 `rookie-ops` 等运营 MCP，不默认携带任何 Rookie 工程密钥。
- **工程级 Key 自动签发**：建项走桌面端登录态；首次为某 `project_id` 启动 CLI 时查 Keychain，未命中由 Main 侧 `net.fetch` 复用 Cookie 调 `POST /api/v1/api-keys`（`mcp_project_id`）并加密存储；明文不经 Renderer、不进提示词或日志；`401` 清缓存重签，登出清空并吊销。
- **本机 MCP 代理 `rookie-local-mcp-proxy`**：透传云端 `/api/v1/mcp`，把预览/抽帧图片落盘到会话专属 `0700` 目录并附本地路径，避免部分 CLI 吞图。候选实现为独立 Rust 静态二进制，桌面端内置并可单独分发给 Web `Open in Agent` 用户。

### 4.6 定时任务（Automations）

本地两张 SQLite 表：

- `automations`：`id`, `name`, `enabled`, `cron_expr`, `timezone`, `catch_up_on_wake`, `provider_id`, `prompt`, `skill_path`, `mcp_servers_json`, `workspace_dir`, `timeout_sec`（默认 900）, `next_run_at`, `created_at`, `updated_at`。
- `automation_runs`：`id`, `task_id`, `trigger`（`cron` | `wake_catchup` | `manual`）, `status`（`queued` | `running` | `succeeded` | `failed` | `cancelled` | `skipped_overlap` | `timed_out`）, `window_key`, `started_at`, `finished_at`, `output_md`, `leads_json`, `error_message`。

`leads_json` 采用 §1.1 台账 lead 字段。运行纪律：

- 关窗驻留托盘；监听 `powerMonitor`（`resume` / `unlock-screen`）与冷启动，错过触发点合并补跑**至多 1 次**。Mac 合盖期间任务不运行，需要固定时刻产出时提示用户配合系统定时唤醒或调整到开机时段。
- 同任务互斥（`skipped_overlap`），全局并发默认 `2`，超时强杀进程树，崩溃重启把遗留 `running` 收敛为 `failed`。
- 首批内置两个任务模板：**每日推广线索**（对齐现有 `save_daily_leads`）与**选题/竞品动态**；均可编辑 `prompt`、`skill_path` 与 Cron。

### 4.7 IPC 契约（`window.rookieDesktop`）

```ts
export interface RookieDesktopBridge {
  readonly env: { isDesktop: true; appVersion: string; platform: "darwin" | "win32" | "linux" }
  auth: {
    onSessionReady(user: { userId: string }): Promise<void>
    onSignOut(): Promise<void>
  }
  agents: {
    listProviders(): Promise<ProviderStatus[]>
    recheckProviders(): Promise<ProviderStatus[]>
    listSessions(projectId: string): Promise<LocalSessionSummary[]>
    getSessionTurns(sessionId: string): Promise<LocalTurnView[]>
    startTurn(req: {
      projectId: string
      sessionId?: string
      providerId: LocalProviderId
      prompt: string
      localFiles?: string[]
      selectionContext?: Record<string, unknown>
    }): Promise<{ sessionId: string; turnId: string }>
    cancelTurn(sessionId: string, turnId: string): Promise<void>
    deleteSession(sessionId: string): Promise<void>
    onEvent(listener: (ev: DesktopAgentStreamEvent) => void): () => void
  }
  automations: {
    list(): Promise<AutomationTask[]>
    upsert(input: AutomationTaskInput): Promise<AutomationTask>
    remove(taskId: string): Promise<void>
    runNow(taskId: string): Promise<{ runId: string }>
    cancelRun(runId: string): Promise<void>
    listRuns(taskId?: string, limit?: number): Promise<AutomationRun[]>
    onRunEvent(listener: (ev: AutomationRunEvent) => void): () => void
  }
  assist: {
    openPostWithDraft(req: { postUrl: string; draft: string; leadKey: string }): Promise<void>
    markDone(req: { leadKey: string; actualComment?: string; commentUrl?: string }): Promise<void>
    openPublishTarget(req: { platform: string; videoUrl: string; caption: string }): Promise<void>
  }
  files: {
    pickMediaFiles(): Promise<string[]>
    pickDirectory(): Promise<string | null>
    openExternal(url: string): Promise<void>
    revealInFolder(path: string): Promise<void>
  }
}
```

---

## 5. 辅助评论与发布交接合同

### 5.1 总红线

- **禁止无人值守的社媒写操作**：不自动发送评论、私信、点赞、关注，不批量发帖，不绕过验证码或反爬。
- **最后一步永远由人完成**：评论的发送键、发布的确认键由用户本人点击。
- **只操作本人账号**：辅助窗口使用用户自己登录的独立浏览器配置，不托管多账号、不轮换身份。

### 5.2 辅助评论（推荐模式）

1. 定时任务产出线索与 `commentDraft`（针对原帖内容个性化，禁止模板化群发话术）。
2. 用户在 Automations 页面逐条点「去评论」：桌面端在**独立登录态辅助窗口**（独立 `partition`，与 Rookie 主窗口 Cookie 隔离，不注入 `window.rookieDesktop`）打开 `postUrl`，侧边显示草稿与「复制草稿」按钮。
3. 用户阅读原帖、按需改写、**自行粘贴并点击发送**。
4. 用户点「已评论」，可回填实际评论文本与评论链接，桌面端调用 `log_ops_entry` 记账。

辅助窗口不对第三方页面执行自动填写、自动点击或脚本注入；效率来自线索筛选、草稿生成和逐条串联，而不是代替人发送。

### 5.3 本人账号发布

- **官方接口优先**：TikTok 内容发布接口、Instagram Graph API（商业/创作者账号）、YouTube Data API 等。复用仓库现有分发代码（见 [DISTRIBUTION.md](../DISTRIBUTION.md)），开发者权限申请进度归 [PROGRESS §3](../PROGRESS.md#3-外部依赖与决策点)；发布前由用户在 Studio 确认成片、标题与平台。
- **无接口平台的兜底**：桌面端在辅助窗口打开平台上传页，并在侧边提供成片下载、标题与描述的一键复制；上传与发布由用户完成。后续若引入 computer use 自动填写上传表单，须单独评审平台条款，且最终发布仍由用户点击。
- 发布完成后同样调用 `log_ops_entry` 记账（`videoCreated` 与发布链接写入 `notes`）。

---

## 6. 里程碑与验收门禁（自用宣发优先）

| 里程碑 | 范围 | 必过验收条件（真实运行证据） |
|---|---|---|
| **M1 · 自用宣发最小闭环** | `apps/desktop` 接入 workspace；Electron 远程外壳与安全基线；托盘常驻；本机 CLI 运行器（Claude Code + Codex）；Automations 调度与页面；`rookie-ops` 台账对齐；一键开拍 | ① macOS 加载 Web 并登录，Live 预览与框选无回归，预览 iframe 与第三方页面拿不到 `window.rookieDesktop`；② 「每日推广线索」任务用本机 Claude Code 或 Codex 定时跑完并写入台账，全程 0 Rookie 模型调用；③ 合盖跨触发点后唤醒仅补跑 1 次，超时回收进程树；④ 从 lead 一键建项并预填 `composerPrompt`，团队用 Rookie 完成至少一条宣发成片 |
| **M2 · 辅助评论与发布交接** | §5.2 辅助窗口与草稿串联、`log_ops_entry` 记账；§5.3 官方接口发布接入（权限就绪的平台）与无接口平台兜底 | ① 连续 7 天用桌面端完成线索 → 辅助评论 → 记账，`get_daily_ops_summary` 数据完整；② 辅助窗口与主窗口 Cookie 隔离，未发生任何自动发送；③ 至少一个平台走通「Studio 确认 → 发布 → 记账」 |
| **M3 · 本机 CLI 做片进工作台** | 工程级 Key 自动签发入 Keychain、本机 MCP 代理、`TurnProjector`、工作台热刷、Composer 本机 Agent 分组 | ① 零手动配 Key，用本机 CLI 在 Rookie 工作台内完成新建/编辑作品；② 写入后右侧自动刷新；③ 云端 Chat / Studio 手改 / 本机 CLI 三向接力不丢修改、旧基线被拒；④ 0 Rookie 推理调用、0 积分、0 明文密钥泄露 |
| **M4 · Direct MCP Batch A + Web Open in Agent + 插件包** | §2.1、§2.3、§3 | ① 干净 Codex CLI 用工程级 Key 调通全部 Batch A 工具并完成多轨写入与预览，0 Rookie 模型调用、0 积分（只验确定性与回执）；② Web 外跳不再向网页版宿主发命令行提示，deeplink 带剪贴板兜底；③ 插件清单可被 Claude Code / Cursor / Codex 干净安装 |
| **M5 · Batch B 与扩展发布（按需）** | §2.2；Gemini CLI 与 DSH；macOS 签名/公证、Windows 打包 | ① 外部 Agent 发起导出报价 → Studio 确认 → `rookie_list_outputs` 读回 MP4，拒绝不扣费；② 四家 CLI 通过 M3 回归；③ 干净安装 `.dmg` 无 Gatekeeper 阻断；④ 评估 Phase 2 本地渲染 |

---

## 7. 明确不做与开放项

### 明确不做

- 不触碰成片主线的导演提示词、渲染画质与主观审美验收。
- 不拆制片多 Bot。
- 不抓取或托管第三方模型账号凭据。
- 直连 MCP 与工程密钥不隐性调用 Rookie 云端 LLM、不直接扣费。
- 不把本机对话写回云端 `conversations` / `messages`，不在 `apps/api` 新增社媒爬虫或选题中台表。
- 不做无人值守社媒写操作，不托管多账号，不绕过验证码。
- Phase 1 不打包 `apps/render`，不把 `apps/web` 改为离线静态包。

### 实施前待拍板

1. **`rookie-ops` 台账接入方式**：确认台账服务的部署位置与鉴权，桌面端是挂载其 MCP 由本机 CLI 写入，还是由桌面端直接调用其接口记账（推荐前者写线索、后者记动作）。
2. **工艺 Skill 对外白名单**：M4 前确认哪些内置 Skill 经 `rookie_read_skill` 对外开放。
3. **文档登记**：审定后登记 [docs/README.md](../README.md)，在 [PROGRESS.md](../PROGRESS.md) 标注 M1 启动时机，并在 [rookie-for-agents.md](rookie-for-agents.md) 顶部注明后续迭代归口本文。
