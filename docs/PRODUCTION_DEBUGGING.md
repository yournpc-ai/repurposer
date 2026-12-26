# Production Debugging & Deployment

> Status: 活跃操作手册（2026-12-21）

线上排障先做**只读取证**，再做状态变更。日志、容器状态、镜像元数据、数据库 `SELECT` 都属于取证；重启、重建、删数据、手工改库必须另有明确授权。

---

## 1. 生产环境拓扑与连接方式

### 1.1 现役环境概览

| 项目 | 当前值 |
|---|---|
| 公网域名 | `https://rookie.neuronworks.co.uk` |
| 公网入口 | Cloudflare Tunnel（Public Hostname `rookie.neuronworks.co.uk` → `http://localhost:80`） |
| 宿主机 | `sabma`（Windows 11 + Docker Desktop，Tailscale IP `100.67.114.30` / `sabma.tail342383.ts.net`） |
| SSH 别名 / 账号 | `ssh sabma`（登录用户 `xym`，非管理员，在 `docker-users` 组） |
| 远端项目目录 | `C:\Users\xym\repurposer`（分支 `main`，需保持 `git config core.autocrlf false`） |
| 数据库名 | `rookie`（Postgres 18，容器 `repurposer-db-1`） |
| 容器栈（7 + 2 GPU） | `db`、`api`、`worker`、`render`、`web`（主 `docker-compose.yml`）+ `gateway`、`cloudflared`（远端 `docker-compose.override.yml` 与 `deploy/`）+ 可选 GPU Sidecar `music-gen`（内网 `http://music-gen:8001`，挂 `rookie_music_models`）与 `voice-gen`（内网 `http://voice-gen:8002`，挂 `rookie_tts_models`），均零宿主机端口暴露 |

> **旧环境已退役**：原 `volc-ide`（`45.78.199.72` / `repurposer.yournpc.ai` / 库名 `repurposer`）已下线，文档中所有命令均以 `sabma` 为准。

### 1.2 连接前置条件（本机 macOS）

1. **开启 Tailscale**：`sabma` 位于内网 NAT 后，必须先打开本机 Tailscale 并确保与 `sabma` 连通：
   ```bash
   tailscale status
   tailscale ping -c 2 100.67.114.30
   ```
   若本机开启了 Surge 等代理的 TUN 模式，需将 `100.64.0.0/10` 与 `*.ts.net` 加入 `skip-proxy` / `tun-excluded-routes`，避免劫持 Tailscale 流量。
2. **SSH 免密配置（`~/.ssh/config`）**：
   ```sshconfig
   Host sabma
       HostName 100.67.114.30
       User xym
       IdentityFile ~/.ssh/sabma_ed25519
       IdentitiesOnly yes
   ```
   > 凭据、SSH 密码、API Key 与 Cloudflare Tunnel Token 严禁写入仓库文档或脚本。

### 1.3 Windows OpenSSH 与 Docker Desktop 特殊注意点

- **远端默认 Shell 是 `cmd.exe`（不是 bash）**：
  - 优先把 `grep` / `awk` / `jq` 管道放在**本地 macOS 侧**执行（`ssh sabma "docker logs ..." | grep ...`），避免 Windows 引号转义和缺少 GNU 工具的问题。
  - 若必须在远端执行 PowerShell，必须加 `-NonInteractive -NoProfile` 并重定向 `< NUL`（`powershell -NonInteractive -NoProfile -Command "..." < NUL`），否则 OpenSSH 下会因等待 stdin 卡死。
- **`gateway` 与 `cloudflared` 网络结构**：
  - `gateway` 通过 `deploy/Dockerfile.gateway` 将 `deploy/gateway.conf` 打包进镜像（不使用宿主机 bind-mount，规避 Windows 非管理员 ACL 拒绝访问）；`/api/` 关闭缓冲并设 3600s 超时供 SSE 使用，`/` 转发至 `web:3000` 并透传 `Host: rookie.neuronworks.co.uk`。
  - `cloudflared` 使用 `network_mode: "service:gateway"`，与 `gateway` 共享 loopback，因此 Cloudflare 后台配置的 `http://localhost:80` 可直达 `gateway:80` 且不暴露宿主机端口。
- **Windows 无头会话 `credsStore` 规避**：
  - `C:\Users\xym\.docker\config.json` 保持 `{"credsStore":"","auths":{}}`；每次 `docker compose up -d` 务必附带 **`--pull never`**，避免无交互桌面登录会话时拉取基础镜像触发 credential helper 报错。

---

## 2. 分层定位

生产链路按五层看，不要只盯浏览器报错：

| 层 | 看什么 | 典型问题 |
|---|---|---|
| Edge（Cloudflare Tunnel + `gateway`） | 公网状态码、`cloudflared` 连接日志、`gateway` access/error 日志 | `530 / 1033`（Docker Desktop 停服或 Tunnel 断开）、`502`（`api`/`web` 重建后 `gateway` 未 `nginx -s reload`） |
| 浏览器 SSE | `turn.started`、`work.item.update`、`reply.delta`、`delivery.set`、`turn.settled` | 按 `turn_id` 和 `seq` 对照历史 TurnView |
| API | `http_request` / `http_error` / `tool_loop_*` / `agent_call_*` / `llm_provider_ready` | 请求是否到达、工具 loop 是否结束、思考深度与模型参数是否正确 |
| Worker | `asset_processed` / `web_capture_*` / `export_job_*` / `media_job_*` | 素材处理、网页采集、`ExportJob` / `MediaJob` 认领与上传是否正常 |
| Render | `video-spec` HTML/Tailwind/Canvas/Motion 渲染请求、启动 `chrome_pool_ready` 常驻池状态、`/audit-program` 与 `GET /health`（返回 `{"status":"ok"}`） | Chromium 常驻池异常、ffmpeg 渲染/封面混流崩溃、字体或素材拉取失败 |

连接关闭前检查最后一帧的 `turn.status`，再按同一个 `turn_id` 对照服务端日志。

---

## 3. 时间线、ID 与诊断报告

- 统一用 UTC 对齐浏览器记录和 Docker `--timestamps`。
- 先取 `project_id`、`conversation_id`、`turn_id`、`run_id` 或 `asset_id`，再按 ID 回查日志和数据库。
- **一键只读诊断报告**（汇总对话、Turn、隐藏 `activity_forensics`、版本历史、`ExportJob`/`MediaJob`、`Asset` 错误、用量与账单）：
  ```bash
  ssh sabma "cd C:\Users\xym\repurposer && docker compose exec -T api python scripts/diagnose_project.py --project-id <project-id>"
  ssh sabma "cd C:\Users\xym\repurposer && docker compose exec -T api python scripts/diagnose_project.py --turn-id <turn-id>"
  ```
- 用户说“卡住了”时先看 `agent_call_started` 是否已有对应 `agent_call_completed`；高思考档位下的长 LLM 调用或正式导出不等于死锁。
- **生产环境保持 `LLM_TRACE_PATH` 为空**，避免磁盘持续增长；本地开发开启 `LLM_TRACE_PATH` 后，每轮取证位于同级 `turns/<conversation_id>/<turn_id>.jsonl` 与 `<turn_id>.summary.md`，清理请运行 `python3 scripts/clean_local_logs.py --yes`。

---

## 4. 常用只读命令

所有管道过滤优先在本地执行，减少 Windows `cmd.exe` 引号转义踩坑：

```bash
# 1. 公网快速探活
curl -sS -o /dev/null -w "/ -> %{http_code}\n" --max-time 10 https://rookie.neuronworks.co.uk/
curl -sS --max-time 10 https://rookie.neuronworks.co.uk/health
curl -sS --max-time 10 https://rookie.neuronworks.co.uk/api/v1/auth/providers

# 2. 容器状态与当前线上 commit
ssh sabma "cd C:\Users\xym\repurposer && git log --oneline -1 && docker compose ps --format \"table {{.Names}}\t{{.Image}}\t{{.Status}}\""

# 3. 镜像创建时间与容器元数据
ssh sabma "docker inspect repurposer-api-1 --format \"created={{.Created}} id={{.Id}}\""

# 4. 按项目或关键事件筛选日志（本地 grep）
ssh sabma "docker logs --timestamps --since 1h repurposer-api-1 2>&1" | grep "<project-id>"
ssh sabma "docker logs --timestamps --since 1h repurposer-worker-1 2>&1" | grep -Ei "web_capture|export_job|media_job|failed|error|exception"
ssh sabma "docker logs --tail 30 repurposer-gateway-1 2>&1"
ssh sabma "docker logs --tail 30 repurposer-cloudflared-1 2>&1"
```

API 请求日志可能包含请求体或响应体。复制给外部或贴进报告前，只保留时间、方法、路径、状态和必要 ID，避免泄露用户内容或凭据。

---

## 5. 容器环境与运行时探针

容器内检查环境变量优先用 `docker inspect` 并在本地过滤（注意不要泄露 Key 原文）：

```bash
ssh sabma "docker inspect repurposer-api-1 --format \"{{range .Config.Env}}{{println .}}{{end}}\"" \
  | grep -E "^(MINIMAX_MODEL|MINIMAX_BASE_URL|MINIMAX_REASONING_EFFORT|WEB_PUBLIC_URL|CORS_ORIGINS|AUTH_|GOOGLE_LOGIN_ENABLED|RENDER_|CHROME_)"
```

检查 `render` 健康状态：

```bash
ssh sabma "docker exec repurposer-render-1 node -e \"fetch('http://127.0.0.1:3001/health').then(r=>r.text()).then(console.log)\""
```

检查 `music-gen`（`http://music-gen:8001`）与 `voice-gen`（`http://voice-gen:8002`）GPU Sidecar 及 RTX 4090 状态（注：`sabma` Docker Desktop WSL2 总内存约 15.54 GiB，两容器依赖按需加载 + 300s 空闲卸载 + 智能显存水位互逐，勿同时常驻 CPU 内存）：

```bash
ssh sabma "docker exec repurposer-api-1 python -c \"import urllib.request; [print(u, urllib.request.urlopen(u, timeout=5).read().decode()) for u in ('http://music-gen:8001/health', 'http://voice-gen:8002/health')]\""
ssh sabma "nvidia-smi --query-gpu=name,memory.used,memory.free,memory.total --format=csv,noheader"
```

检查 `worker` 内 Chromium 与 Playwright 运行态：

```bash
ssh sabma "docker exec repurposer-worker-1 sh -c \"command -v chromium; python -c 'import playwright; print(playwright.__file__)'\""
```

验证容器内 headless Chromium 启动（DBus 报错在容器里常见，`exit=0` 且有 DOM 输出即正常）：

```bash
ssh sabma "docker exec repurposer-worker-1 sh -c \"timeout 15s chromium --headless --no-sandbox --disable-gpu --dump-dom about:blank >/tmp/dom.out 2>/tmp/dom.err; echo exit=\$? bytes=\$(wc -c </tmp/dom.out)\""
```

只读调用真实采集函数（不写数据库、不写对象存储）：

```bash
ssh sabma "docker exec repurposer-worker-1 python -c \"import asyncio; from app.tools.research.capture import capture_page; o=asyncio.run(capture_page('https://example.com')); print('shots=%d screenshot=%s warnings=%s' % (len(o.shots), bool(o.screenshot), o.warnings))\""
```

---

## 6. 常见故障与日志签名

| 现象 / 日志签名 | 结论 | 下一步 |
|---|---|---|
| 公网 `HTTP 530` / Cloudflare `error code: 1033`，且 `ssh sabma` 跑 `docker` 报 `open //./pipe/docker_engine: The system cannot find the file specified` | `sabma` 上的 Docker Desktop 未运行（常见于 Windows 重启后未登录桌面或被手动关闭） | 联系同事用管理员账号（`QianZ`）登录 Windows 桌面并打开 Docker Desktop；7 个容器均为 `restart: unless-stopped`，引擎起来后会自动恢复 |
| `ssh sabma` 超时（`Operation timed out`） | 本机 Tailscale 关闭、未完成中继建连，或 Surge TUN 拦截了 `100.64.0.0/10` | 检查 `tailscale status` 与 `tailscale ping 100.67.114.30` |
| 公网或 `gateway` 报 `502 Bad Gateway`（容器刚重建后） | `api` 或 `web` 重建后容器内网 IP 变更，Nginx 仍缓存旧 IP | 执行 `ssh sabma "cd C:\Users\xym\repurposer && docker compose exec -T gateway nginx -s reload"` |
| `MiniMax HTTP 402: insufficient balance (1008)` | 生产配置的 MiniMax 账号余额不足 | 核对 `MINIMAX_BASE_URL` 对应账号余额并充值，或更新 `.env` 后重建 `api`、`worker` |
| `web_capture_chrome_missing` | `worker` 找不到浏览器 | 查镜像是否有 Chromium、`CHROME_PATH`、`CHROME_NO_SANDBOX=true` |
| `web_capture_processed ... screenshot=False warnings=['chrome_missing']` | 文本采集成功、视觉采集缺失 | 修容器浏览器运行态，再重发链接触发重抓 |
| `agent_call_started` 后暂无 `agent_call_completed` | 模型仍在推理或流式输出中 | 看耗时、思考深度档位与预算，不先判死锁 |
| `curated_music_missing_object` | TOS 桶缺少对应 `music/<uuid>.mp3` | 核对 S3/TOS 桶或运行 `apps/api/scripts/import_library_music.py` |

---

## 7. 数据库只读检查

生产库名为 **`rookie`**（不是旧版的 `repurposer`）。排障只跑 `SELECT`，注意 `assets.meta` 与 `messages.intent` 为 JSONB 列：

```sql
-- 1. 查看项目素材处理状态
SELECT id, type, processing_status, processing_error, created_at, processed_at
FROM assets
WHERE project_id = '<project-id>'
ORDER BY created_at;

-- 2. 查看会话 Turn 与消息状态
SELECT seq, role, turn_state,
       intent->>'turn_id' AS turn_id,
       intent->>'type' AS msg_type,
       created_at
FROM messages
WHERE conversation_id = '<conversation-id>'
ORDER BY seq;

-- 3. 查看数据库迁移版本与线上配置项
SELECT version_num FROM alembic_version;
SELECT key, value FROM configs ORDER BY key;
```

执行方式（建议用 `-T` 禁用伪终端）：

```bash
ssh sabma "cd C:\Users\xym\repurposer && docker compose exec -T db psql -U postgres -d rookie -c \"SELECT key, value FROM configs ORDER BY key;\""
```

---

## 8. 生产部署与验收流程

### 8.1 拉取前先检查变更范围

```bash
ssh sabma "cd C:\Users\xym\repurposer && git status -s && git fetch origin main && git log --oneline HEAD..origin/main && git diff --stat HEAD..origin/main"
```

根据变更目录决定需要重建哪些服务，避免全量无谓重建：

| 变更路径 | 需执行动作 |
|---|---|
| `apps/api/migrations/versions/` | 重启 `api`/`worker` **前**先跑 `alembic upgrade head` |
| `apps/api/` | 重建并重启 `api`、`worker` |
| `apps/web/` | 重建并重启 `web` |
| `apps/render/` 或 `packages/` | 重建并重启 `render`（如影响前端也同时重建 `web`） |
| `services/music-gen/` 或 `services/voice-gen/` | 按 GPU Overlay 构建并拉起对应 GPU Sidecar（务必带 `docker-compose.override.yml` 与 `--pull never`：`docker compose -f docker-compose.yml -f docker-compose.override.yml -f services/music-gen/docker-compose.gpu.yml up -d --pull never --no-deps music-gen voice-gen`） |
| `deploy/gateway.conf` 或 `docker-compose.override.yml` | 重建 `gateway`，且**必须同时 `--force-recreate cloudflared`**（因其共享 `gateway` 网络命名空间） |

### 8.2 标准滚动更新命令

以最常见的 `apps/api/` + `apps/web/` 变更（无迁移）为例：

```bash
ssh sabma "cd C:\Users\xym\repurposer && git pull --ff-only origin main && docker compose build api worker web && docker compose up -d --pull never --no-deps api worker web && ping -n 10 127.0.0.1 >nul && docker compose exec -T gateway nginx -s reload && docker compose ps --format \"{{.Service}}: {{.Status}}\""
```

若包含数据库迁移或 `render` 变更，在 `docker compose up` 前插入迁移并将 `render` 加入构建与启动列表：

```bash
ssh sabma "cd C:\Users\xym\repurposer && docker compose run --rm --no-deps api alembic upgrade head"
```

若修改并重建了 `gateway`，务必同步重建 `cloudflared`：

```bash
ssh sabma "cd C:\Users\xym\repurposer && docker compose build gateway && docker compose up -d --pull never --no-deps gateway && docker compose up -d --pull never --no-deps --force-recreate cloudflared"
```

### 8.3 部署后验收顺序

1. `docker compose ps` 确认 7 个基础容器（`db` / `api` / `worker` / `render` / `web` / `gateway` / `cloudflared`）及 2 个 GPU Sidecar（`music-gen` / `voice-gen`）均为 Up / healthy。
2. 如有 `render` 更新，检查 `render` 启动日志出现 `chrome_pool_ready`、`GET /health` 返回 `{"status":"ok"}`，以及 `POST /audit-program` 真 Chrome 冒烟返回 `200`。
3. 检查 `api` 启动日志确认 `Application startup complete.` 且无异常报错（留意 `MINIMAX_MODEL` / `MINIMAX_BASE_URL` / `alembic` 版本）。
4. 本机公网实测：
   - `https://rookie.neuronworks.co.uk/` → `HTTP 200`
   - `https://rookie.neuronworks.co.uk/health` → `{"status":"ok"}`
   - `https://rookie.neuronworks.co.uk/api/v1/auth/providers` → `{"google":true,"github":false}`
5. 涉及关键链路改动时，在真实页面走一轮对话/预览/导出，并结合 `api` / `worker` 日志确认 `turn.settled` 与 Output 入库。

---

## 9. 常用运维脚本（默认 dry-run，加 `--yes` 执行）

### 9.1 重置数据库与对象存储（`apps/api/scripts/reset_db.py`）

保留平台前缀 `demo/`、`music/`、`video-presets/`、`sfx/`，清库后自动调用 `sync_builtin_catalog`、`seed_default_music` 与 `reconcile_configs` 恢复内置目录、策展曲库和默认配置。**生产环境务必先跑预览确认目标库与桶名**：

```bash
# 线上 Docker（在 sabma 的 C:\Users\xym\repurposer 目录）
docker compose exec -T api python scripts/reset_db.py                   # 预览（只读）
docker compose exec -T api python scripts/reset_db.py --yes --db-only   # 只清数据库
docker compose exec -T api python scripts/reset_db.py --yes             # 清数据库 + 对象存储

# 本地开发（在 apps/api/ 目录）
uv run python scripts/reset_db.py --yes [--db-only|--storage-only]
```

> 提示：生产当前注册赠送积分 `configs.wallet.signup_grant` 为 `1000`；若执行过 `reset_db.py`，记得核对 `configs` 表中的 `wallet.signup_grant` 并按需更新后重启 `api` / `worker`。

### 9.2 清理本地 Trace 与开发日志（`scripts/clean_local_logs.py`）

原地截断 `/tmp/rep-*.log`（不中断正在运行的 `./scripts/dev.sh`），且不触碰 git 追踪文件：

```bash
python3 scripts/clean_local_logs.py                         # 预览可回收空间
python3 scripts/clean_local_logs.py --yes                   # 清理 trace + 截断开发日志（等同 make clean-logs）
python3 scripts/clean_local_logs.py --yes --traces-only     # 只删 LLM trace / turns/
python3 scripts/clean_local_logs.py --yes --logs-only       # 只截断 /tmp/rep-*.log
python3 scripts/clean_local_logs.py --yes --all-artifacts   # 连同 artifacts/ 下其它未追踪 .jsonl/.summary.md/.log 一并清理
```
