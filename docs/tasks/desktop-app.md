# Open in Agent 与 Rookie Desktop——统一架构与迭代合同

> Status: ACTIVE（2026-12-21）· 所有 **Open in Agent** 相关迭代（Rookie Desktop 自用宣发闭环、本机模型接入、本地任务、辅助评论与发布交接、Direct MCP 能力透出、Web 外跳与插件分发）的唯一架构与施工指导合同。M1 施工中：桌面壳已在 `feat/desktop-shell` 落码（见 §8）。早期隔离验证与五秒换镜基线保留于 [Rookie for Agents](rookie-for-agents.md)；全局排期归 [PROGRESS §0](../PROGRESS.md#0-当前里程碑与施工序列)。

## 0. 北极星、轨道边界与减法原则

### 0.1 北极星：先让团队自己用 Rookie 稳定运营账号

本线的第一个用户是我们自己。**用 Rookie Desktop 每天稳定完成「找线索与选题 → 用 Rookie 做片 → 辅助互动 → 发布 → 记账复盘」**，用持续产出的真实作品和账号增长证明 Rookie 的视频引擎，这比任何演示都有说服力。

因此里程碑按「自用宣发闭环优先」排序：先交付 **Electron 外壳 + 本机 CLI 运行器（用自有 Agent 额度）+ 手动运行的任务 + 桌面端自有台账 + 一键开拍**，再做辅助评论与发布交接，然后做本机模型接入 Rookie 做片（§4.8，先方案 A 后方案 B），最后扩充对外的 Direct MCP 与插件分发。定时调度（Cron）在手动运行跑顺后补上。

### 0.2 轨道边界（只管接入与桌面端，不管成片主线）

- **与成片主线解耦**：成片审美、导演方法论、渲染画质、音效/CV 底层能力与原生 Chat 制片体验由成片主线独立迭代。本线只负责「桌面端集成、本机 CLI 接入、定时任务与宣发闭环、Direct MCP 能力透出、外部 Agent 分发」，直接复用主线已有能力，**不另造剪辑/导演引擎，不承担成片主观审美验收**。
- **同一条能力总线，服务两种入口**：Web `Open in Agent`（外跳本机 Codex / Claude Code / Cursor / DSH）与 Rookie Desktop（内嵌本机 CLI）共用同一套 Direct MCP + 公开 Skill。

### 0.3 减法原则

沿用 [LANDING §2](../LANDING.md#长期品牌人格) 的单助手原则：**一条片子内绝不拆导演/剪辑/调色/声音/审片多 Bot**。桌面端只有两种节奏：

- **做片子（同步）**：单一 Rookie 项目工作台，可选云端 Rookie 或本机 CLI。
- **定时任务（异步）**：跨项目的循环工作（线索、选题、竞品、互动草稿）。本质是本地闹钟：到点拉起本机 CLI 跑指令/Skill → 产出清单 → 人工挑选后开拍或互动。

### 0.4 Monorepo 纪律

- 同仓新增 `apps/desktop`（Electron + TypeScript），短分支开发、按里程碑尽早合回 `main`；严禁长期分叉。
- 成片主线与本线并行施工。本线在独立 `git worktree`（`.worktrees/desktop`，分支 `feat/desktop-shell`，经 `.git/info/exclude` 忽略）中开发，不在主线工作树里切分支、安装依赖或改写 `pnpm-lock.yaml`。
- Desktop 以远程外壳加载 `apps/web`，不维护第二套 UI。
- 本机对话、定时任务与运营草稿留在桌面端本地；绝不向 `apps/api` 回灌外部对话表、社媒爬虫或选题中台。

---

## 1. 自用宣发闭环（Phase 1 主路径）

```mermaid
flowchart LR
    A["本地任务<br/>本机 CLI 找线索/选题"] --> B["桌面端台账<br/>leads"]
    B --> C["一键开拍<br/>预填 composerPrompt 进 Rookie"]
    C --> D["Rookie 做片<br/>云端 Rookie；后续可选本机模型"]
    B --> E["辅助评论<br/>逐条打开原帖 + 草稿，人工发送"]
    D --> F["发布交接<br/>官方接口优先，人工确认"]
    E --> G["记账<br/>桌面端台账"]
    F --> G
    G --> H["每日复盘<br/>按日汇总"]
```

### 1.1 桌面端自有台账（字段与 rookie-ops 对齐，数据不共用）

桌面端自己保存线索与动作记录，**不与 Antigravity 里的 `rookie-ops` 插件共用数据文件**。该插件以 `ops_log.json` 整体重写且无写锁，两个程序并发写入会丢记录。字段沿用其 lead 结构，便于日后导出或合并：

| lead 字段 | 桌面端用途 |
|---|---|
| `productName`、`platform`、`postUrl`、`websiteUrl`、`publishedAt`、`commentCount` | 线索卡片与原帖打开 |
| `commentDraft` | 辅助评论草稿（§5.2） |
| `visualAngle`、`composerPrompt` | 一键开拍预填 Rookie Composer |

- **存储**：本地 SQLite（Electron 内置 Node 的 `node:sqlite`，WAL + `busy_timeout`），文件位于应用数据目录（`~/Library/Application Support/Rookie/desktop.db`，`0600`）。
- **线索写入**：任务运行时附带 lead JSON Schema，本机 CLI 在非交互模式下按 `--json-schema` 校验最终答案（agy 与 Claude Code 均支持）。主进程对结果再做一次规范化（去重、只接受 http(s) 链接、限量）后写库。**主进程是台账唯一写入者**，无需台账 MCP。同日同一原帖重复写入时刷新草稿、保留已完成动作。
- **动作记账**：Automations 页面以 lead 为单位展示「开拍」「辅助评论」「标记完成」，完成后由主进程直接写台账（`videoCreated` / `commented` / `actualComment` / `commentUrl`），每日复盘按日期汇总。

### 1.2 一键开拍与做片

- 点击「用 Rookie 开拍」：桌面端以登录态调用 `POST /api/v1/projects` 建项，打开 `/projects/$id` 并把 `composerPrompt`（附 `websiteUrl`）预填进 Composer。
- M1 做片使用**现役云端 Rookie**。本机模型接入做片见 §4.8。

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
| 本机模型 | 任务运行器：**P0 agy（Antigravity CLI，团队主力）+ Claude Code**，Codex 安装后接入；做片：方案 A（API Key 转发）→ 方案 B（CLI 订阅），见 §4.8 | DSH、Ollama |
| 宣发闭环 | 手动运行任务 + 桌面端自有台账 + 一键开拍 + 辅助评论 + 发布交接；Cron 随后补上 | 按真实痛点补去重记忆、夜间自动出草稿、外部推送 |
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

选型理由：复用 `apps/web` 的 TanStack Start SSR（[vite.config.ts](../../apps/web/vite.config.ts)）、登录态与 Live 预览 `ROOKIE_PREVIEW_PARENT_ORIGIN` 校验（[RENDERING.md §4](../RENDERING.md#4-预览)）；跨平台统一 Chromium，与 CDP 导出一致并为 Phase 2 内嵌 Node 渲染器留路。Rust 仅用于独立二进制或 napi-rs 原生模块（首个候选为本机 MCP 代理，见 §4.5），不作为主壳。

- `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、`webSecurity: true`。
- 所有 IPC 处理器校验 `event.senderFrame.url` 属于受信 Origin 且为顶层框架；Live 预览 iframe、离线页与第三方页面不得访问 `window.rookieDesktop`。`ROOKIE_DESKTOP_URL` 可覆盖起始页，仅接受 HTTPS 或回环地址 HTTP。
- 只暴露窄语义 IPC，严禁 `exec`、`spawn` 或任意路径读写。
- 非白名单链接交系统浏览器（辅助评论窗口除外，见 §5.2）；断网展示本地重试页；平台差异收敛到 `apps/desktop/main/platform/`。
- 使用标准标题栏。`apps/web` 没有窗口拖动区，内嵌式标题栏会压住侧栏。

**登录态事实（依据 [auth.ts](../../apps/web/src/lib/auth.ts)）**：Rookie Web 用邮箱验证码与 Google One Tap 登录，会话是存在 `localStorage` 的 Bearer token，**没有登录 Cookie**。因此：

- 主进程需要代表用户调用 API 时，由 Web 在登录/登出时经受信 IPC `auth.setSession({ token, user })` / `auth.clearSession()` 交给主进程，主进程只保存在内存。
- Google One Tap 在 Electron 内可能被 Google 拒绝（嵌入式浏览器限制），邮箱验证码登录可用；M1 以邮箱登录验收。
- Stripe Checkout 在系统浏览器中完成，支付返回页也在系统浏览器打开；桌面端余额在窗口重新获得焦点或刷新后更新。

### 4.4 本机对话归属与工作台联动

- 本地会话存入 `~/Library/Application Support/Rookie/desktop.db`（`0600`），`local_sessions`、`local_turns`、`local_work_items` 按 `project_id` 关联云端项目；不回写云端 `conversations` / `messages`，不触碰计费与 `ToolLoop`。
- `TurnProjector` 将 CLI 流翻译为 [CHAT_ARCHITECTURE §2](../CHAT_ARCHITECTURE.md#2-turnview-协议) 同构事件，渲染进现役 `TurnView` / `AssistantText`。
- 捕获 `rookie_write_timeline` / `rookie_preview_timeline` 新 `version_ref` 即推送 `workbench.versionUpdated`；本机 CLI、云端 Chat、Studio 手改共用同一 `CompositionVersion`（CAS 保护）。
- `apps/web` 仅在 `window.rookieDesktop` 存在时激活：Composer「本机 Agent（免积分）」分组、侧栏并列本机会话与 **Automations** 入口（中英 `i18n`）、登出钩子。

### 4.5 本机 CLI 适配与零配置鉴权

- **BYOS 合规**：只以子进程调用官方 CLI，不读取或托管第三方 OAuth 凭据；启动前剥离无关 `*KEY*` / `*SECRET*` / `*TOKEN*` / `*PASSWORD*`；Stop 或退出回收整棵进程树。
- **PATH 解析**：从 Finder 启动的应用只有系统默认 PATH，用户的 CLI 常装在 `~/.bun/bin`、`/opt/homebrew/bin`、nvm 目录。运行器启动时用登录 shell（`$SHELL -ilc`）解析一次 PATH 并缓存。
- **最小权限（`research` 配置）**：任务只能联网搜索与读网页，在每次运行新建的空临时目录中执行，结束后删除。agy 经一次性 `--settings` 拒绝 `command(*)`、`write_file(*)`、`execute_url(*)`、`download_url(*)`，只放行 `read_url(*)`；Claude Code 使用 `--strict-mcp-config`，只放行 `WebSearch`/`WebFetch`，禁用 `Bash`/`Write`/`Edit`/`NotebookEdit`。子进程环境变量按白名单传递（会话基础变量、代理、`LC_*` 与该供应商自己的前缀），应用里无关的密钥不会传给 CLI。
- **统一接口 `LocalAgentAdapter`**：`detect()`、`runTurn(input, emit)`、`cancel(turnId)`、`dispose()`。任务与做片共用同一运行器，区别只在挂载哪些 MCP 与是否投影到 `TurnView`。
- **按任务挂载 MCP**：做片会话注入 Rookie 工程级 MCP；任务运行不挂载任何 MCP，也不携带 Rookie 密钥。
- **工程级 Key 自动签发**：建项走桌面端登录态；首次为某 `project_id` 启动 CLI 时查 Keychain，未命中由主进程以 `auth.setSession` 交来的 Bearer token 调 `POST /api/v1/api-keys`（`mcp_project_id`）并经 `safeStorage` 加密保存；明文不进提示词或日志；`401` 清缓存重签，登出清空并吊销。
- **本机 MCP 代理 `rookie-local-mcp-proxy`**：透传云端 `/api/v1/mcp`，把预览/抽帧图片落盘到会话专属 `0700` 目录并附本地路径，避免部分 CLI 吞图。候选实现为独立 Rust 静态二进制，桌面端内置并可单独分发给 Web `Open in Agent` 用户。

### 4.6 本地任务（Automations）

M1 只做**手动运行**与运行历史；Cron、唤醒补跑在手动运行跑顺后补上，表结构提前预留。本地三张 SQLite 表：

- `automations`：`id`, `name`, `kind`（M1 只有 `leads`）, `provider_id`, `prompt`, `model`, `timeout_sec`（默认 900），以及为 Cron 预留的 `enabled`, `cron_expr`, `timezone`, `catch_up_on_wake`, `next_run_at`。
- `automation_runs`：`id`, `task_id`, `trigger`（`manual` | `cron` | `wake_catchup`）, `status`（`running` | `succeeded` | `failed` | `cancelled` | `timed_out`）, `provider_id`, `started_at`, `finished_at`, `output_text`, `error`, `usage_json`, `conversation_id`。
- `leads`：§1.1 字段加动作字段（`video_created`, `commented`, `skipped`, `actual_comment`, `comment_url`, `project_id`, `notes`），唯一键 `(day, post_url)`。

运行纪律：

- 关窗驻留托盘。Cron 上线后监听 `powerMonitor`（`resume` / `unlock-screen`）与冷启动，错过触发点合并补跑**至多 1 次**；Mac 合盖期间任务不运行。
- 同任务互斥（已在运行时拒绝新运行），全局并发默认 `2`，超时与取消强杀整棵进程树，崩溃重启把遗留 `running` 收敛为 `failed`，退出应用前取消并等待所有运行入账。
- 内置任务模板：**每日推广线索**（默认 agy，产出 §1.1 lead）。可编辑不可删除。「选题/竞品动态」需要自己的输出结构，放在 M1 之后。

### 4.7 IPC 契约（`window.rookieDesktop`）

现役实现以 [protocol.ts](../../apps/desktop/src/shared/protocol.ts) 为准（M1 已有 `env`、`agents.listProviders`、`automations.*`、`leads.*`）。下列为目标形态，其余部分随里程碑补齐。

```ts
export interface RookieDesktopBridge {
  readonly env: { isDesktop: true; appVersion: string; platform: "darwin" | "win32" | "linux" }
  auth: {
    setSession(session: { token: string; user: { id: string; email: string } }): Promise<void>
    clearSession(): Promise<void>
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

### 4.8 本机模型接入 Rookie 做片：方案 A 与方案 B

目标是「同一套 Rookie 能力，只把推理换成用户自己的额度」。云端 Rookie 的工具循环、导演提示词、Skill、过稿、审片与 `TurnView` 都在服务器上；按用户额度的类型分两种接法。

| 额度类型 | 接法 | 效果 |
|---|---|---|
| API Key（MiniMax、DeepSeek、Gemini API、OpenAI API） | **A：Chat 接口增加「本机模型」选项，桌面端代为调用** | 与云端 Rookie 完全一致 |
| 订阅（Claude Code、Codex、Gemini CLI） | **B：官方 CLI 当大脑，Rookie 经 MCP 提供工具与 Skill** | 使用订阅的唯一合规方式；能力随工具透出补齐 |

订阅没有对外调用接口，绕过 CLI 直接调用订阅额度违反服务条款，因此订阅只能走 B。

**已拍板（2026-12-21）**

- 两种都做，先 A 后 B。
- API Key 只存本机 Keychain（`safeStorage`），由桌面端代为调用，**服务器永远拿不到 Key**。
- 本机模型只替换对话推理；配音、配乐、生成视频与正式导出仍按现行积分规则。

**方案 A 设计要点**

- **桌面端是持 Key 的转发器**：服务器照常由现役 Provider 适配层构造请求（思考参数、缓存、工具 Schema 等不变），把「不含 Key 的请求」交给桌面端；桌面端附加 Key、发往供应商、把流式响应原样回传。服务器侧的工具循环与提示词不改。
- **防止 Key 外泄**：桌面端只向白名单供应商主机转发（`api.minimax.io`、`api.deepseek.com`、`generativelanguage.googleapis.com`、`api.openai.com`），拒绝其他目标。
- **反向通道**：桌面端以用户 Bearer token 与 API 建立长连接（WebSocket），回合只路由到发起该回合的桌面端会话。现役 API 为单个 uvicorn 进程；多实例部署时用 Postgres `LISTEN/NOTIFY` 跨进程路由（现有栈无 Redis）。
- **断线与休眠**：桌面端断线或合盖时，等待中的调用按超时失败并以可重试错误结束本轮，不自动改用服务器 Key。
- **计量与计费**：本机 Key 的调用照常记入 `conversation_usage`，标记来源为本机且不扣积分。
- **路由范围**：本轮工具循环内的模型调用走本机；素材理解、启动预热、标题生成等后台调用留在服务器。本机模型不支持所需模态时（如视频审片）的处理见 §7 开放项。

**顺序说明**：团队自用时服务器 Key 本来就归我们管，可以在服务端切换供应商；方案 A 的价值主要在外部用户自带 Key。因此它排在自用宣发闭环（M1、M2）之后。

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
4. 用户点「已评论」，可回填实际评论文本与评论链接，桌面端写入自有台账。

辅助窗口不对第三方页面执行自动填写、自动点击或脚本注入；效率来自线索筛选、草稿生成和逐条串联，而不是代替人发送。

### 5.3 本人账号发布

- **官方接口优先**：TikTok 内容发布接口、Instagram Graph API（商业/创作者账号）、YouTube Data API 等。复用仓库现有分发代码（见 [DISTRIBUTION.md](../DISTRIBUTION.md)），开发者权限申请进度归 [PROGRESS §3](../PROGRESS.md#3-外部依赖与决策点)；发布前由用户在 Studio 确认成片、标题与平台。
- **无接口平台的兜底**：桌面端在辅助窗口打开平台上传页，并在侧边提供成片下载、标题与描述的一键复制；上传与发布由用户完成。后续若引入 computer use 自动填写上传表单，须单独评审平台条款，且最终发布仍由用户点击。
- 发布完成后同样写入自有台账（`videoCreated` 与发布链接写入 `notes`）。

---

## 6. 里程碑与验收门禁（自用宣发优先）

| 里程碑 | 范围 | 必过验收条件（真实运行证据） |
|---|---|---|
| **M1 · 自用宣发最小闭环** | `apps/desktop` 接入 workspace；Electron 远程外壳与安全基线；托盘常驻；本机 CLI 运行器（Claude Code + Codex）；手动运行任务与历史；桌面端自有台账；一键开拍 | ① macOS 加载 Web 并用邮箱登录，Live 预览与框选无回归，预览 iframe、离线页与第三方页面拿不到 `window.rookieDesktop`；② 「每日推广线索」任务用本机 agy 或 Claude Code 手动跑完并写入桌面端台账，全程 0 Rookie 模型调用；③ 取消与超时回收整棵进程树；④ 从 lead 一键建项并预填 `composerPrompt`，团队用 Rookie 完成至少一条宣发成片 |
| **M2 · 辅助评论、发布交接与 Cron** | §5.2 辅助窗口与草稿串联、台账记账；§5.3 官方接口发布（权限就绪的平台）与无接口平台兜底；§4.6 Cron 与唤醒补跑 | ① 连续 7 天用桌面端完成线索 → 辅助评论 → 记账，每日汇总完整；② 辅助窗口与主窗口会话隔离，未发生任何自动发送；③ 至少一个平台走通「Studio 确认 → 发布 → 记账」；④ 合盖跨触发点后唤醒仅补跑 1 次 |
| **M3 · 方案 A：本机 API Key 做片** | §4.8 方案 A：Keychain 存 Key、桌面端白名单转发器、API 反向通道、Chat 接口本机模型选项、本机来源计量 | ① 用本机 MiniMax 或 DeepSeek Key 在 Rookie Chat 内完成一条作品，过稿、工具、`TurnView` 与云端一致；② 服务器日志、数据库与 Trace 中无 Key；③ 对话推理 0 积分、媒体与导出按原规则计费；④ 合盖或断网时本轮按超时可重试地失败，不改用服务器 Key |
| **M4 · 方案 B：本机 CLI 订阅做片** | 工程级 Key 自动签发入 Keychain、本机 MCP 代理、`TurnProjector`、工作台热刷、Composer 本机 Agent 分组；把 Chat 工具注册表整体转接为 MCP 工具 | ① 零手动配 Key，用本机 CLI 在 Rookie 工作台内完成新建/编辑作品；② 写入后右侧自动刷新；③ 云端 Chat / Studio 手改 / 本机 CLI 三向接力不丢修改、旧基线被拒；④ 0 Rookie 推理调用、0 积分、0 明文密钥泄露 |
| **M5 · Direct MCP Batch A + Web Open in Agent + 插件包** | §2.1、§2.3、§3 | ① 干净 Codex CLI 用工程级 Key 调通全部 Batch A 工具并完成多轨写入与预览，0 Rookie 模型调用、0 积分（只验确定性与回执）；② Web 外跳不再向网页版宿主发命令行提示，deeplink 带剪贴板兜底；③ 插件清单可被 Claude Code / Cursor / Codex 干净安装 |
| **M6 · Batch B 与扩展发布（按需）** | §2.2；Gemini CLI 做片、DSH；macOS 签名/公证、Windows 打包 | ① 外部 Agent 发起导出报价 → Studio 确认 → `rookie_list_outputs` 读回 MP4，拒绝不扣费；② 各 CLI 通过 M4 回归；③ 干净安装 `.dmg` 无 Gatekeeper 阻断；④ 评估 Phase 2 本地渲染 |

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

### 待拍板

1. **方案 A 模态不足时怎么办**：本机模型不支持视频审片等模态时，是改用服务器模型并按积分计费（明确提示），还是跳过该步骤。M3 开工前确认。
2. **工艺 Skill 对外白名单**：M5 前确认哪些内置 Skill 经 `rookie_read_skill` 对外开放。
3. **文档登记**：合入 `main` 时登记 [docs/README.md](../README.md)，在 [PROGRESS.md](../PROGRESS.md) 标注 M1 状态，并在 [rookie-for-agents.md](rookie-for-agents.md) 顶部注明后续迭代归口本文。

---

## 8. M1 施工状态

| 步骤 | 内容 | 状态 |
|---|---|---|
| 1 | 桌面壳：`apps/desktop` 接入 workspace，远程加载 `apps/web`，托盘常驻，受信 Origin 与顶层框架校验，外链交系统浏览器，断网重试页，权限默认拒绝，单实例；桌面端系统浏览器 OAuth（RFC 8252 + PKCE S256 + `rookie://auth/callback` 回跳 + 登录等待态）；Antigravity 风格原生壳适配（macOS `hiddenInset` 标题栏与交通灯、UA SSR 首屏零闪烁、窗口几何持久化、原生菜单与快捷键、统一可拖拽顶栏、默认展开侧栏与本机 CLI 状态、独立全窗登录页、去 Web 营销装饰） | 已落码。桌面端类型检查与 44 项单测、API 16 项 OAuth 单测、Web 类型检查与单测通过；`pnpm --dir apps/desktop smoke:auth` 7/7 与 `smoke` 15/15 实机通过；实机连本地 `apps/web` 验证 SSR `data-desktop="true"` 首屏生效并截屏核对登录页与工作台壳。**未运行**：连接部署后的线上后端/前端走真实 Google 账号登录、登录后 Live 预览 iframe 与离线页的桥隔离、框选回归 |
| 2 | 本机 CLI 运行器：agy 与 Claude Code 适配、登录 shell 环境解析、环境变量白名单、进程树回收、超时与并发上限 | 已落码。**agy 实测通过**：`research` 权限下一次真实线索任务用时 146 秒、50,525 tokens，返回 2 条昨天的真实 Show HN 线索并通过校验。Claude Code 的解析与权限参数有单测，但**本机实测未通过**：本机 Claude Code 配置的模型 `k3.1-pro` 无法识别，需用户在 Claude Code 里改回可用模型。Codex 未安装，未接入 |
| 3 | 桌面端台账（SQLite）、任务服务、内置「每日推广线索」、IPC 与入参校验 | 已落码。单测 33 项通过；`pnpm --dir apps/desktop smoke` 在模拟 Finder 启动的最小 PATH 下实机 14 项通过（找到 agy 与 Claude Code、内置任务已写入、每日汇总可读、非法入参被拒、内置任务不可删）。**未运行**：在桌面端里经 IPC 触发一次真实任务并入账 |
| 4 | Automations 页面与一键开拍（由网页用自己的登录态建项并预填 Composer，M1 不把登录凭证交给主进程） | 未开始 |
| 5 | 方案 A（提前落码）：桌面端 Keychain（`safeStorage`）多 Provider API Key 管理与白名单连通测试、Settings「本机模型与 Agent」独立配置页、`ComposerModelPicker` 本机模型分组接入、WebSocket 反向转发通道（`/api/v1/desktop/llm-relay`）与本机推理 0 积分计量 | 已落码。桌面端 47 项单测、API 21 项单测（含 relay 脱敏流式转发、断线不降级、0 积分计量）、Web 类型检查与单测通过。**未运行**：在实机桌面端填入真实供应商 API Key 完整跑通一轮视频剪辑回合 |

本地开发：在 `.worktrees/desktop` 执行 `pnpm --dir apps/desktop dev`（默认加载 `http://localhost:3000/home`）；用 `ROOKIE_DESKTOP_URL=https://rookie.neuronworks.co.uk/home` 指向线上。网络经代理时，Electron 安装脚本的 `fetch` 不走系统代理，可按 `node_modules/electron/checksums.json` 校验后手动放置官方发布包。
