# Production Debugging

> Status: 活跃操作手册（2026-11-30）

线上排障先做**只读取证**，再做状态变更。日志、容器状态、镜像元数据、数据库 `SELECT` 都属于取证；重启、重建、删数据、手工改库必须另有明确授权。

## 1. 分层定位

生产链路按四层看，不要只盯浏览器报错：

| 层 | 看什么 | 典型问题 |
|---|---|---|
| 浏览器 SSE | `turn.started` / `assistant.activity` / `decision.committed` / `assistant.row.append` / `turn.completed` / `turn.failed` | SSE 是否打开、终态是 `turn.completed`、`turn_stopped` 还是 `turn.failed` |
| API | `http_request` / `http_error` / `tool_loop_*` / `agent_call_*` / `llm_provider_ready` | 请求是否到达、工具 loop 是否结束、思考深度与模型参数是否正确 |
| Worker | `asset_processed` / `web_capture_*` / `export_job_*` / `media_job_*` | 素材处理、网页采集、`ExportJob` / `MediaJob` 认领与上传是否正常 |
| Render (+ `component-runner`) | `video-spec` render request / `GET /health` (`component_bake.enabled` & isolation mode) | Remotion 渲染或 TSX `visual_component` 隔离烘焙是否失败 |

浏览器里的 `stream.error message="stream closed"` 不能单独判故障：正常完成后连接关闭也可能出现它。先看最后的业务帧是 `turn.completed` 还是 `turn.failed`，再对服务端日志。

## 2. 时间线、ID 与本地 Trace

- 统一用 UTC 对齐浏览器记录和 Docker `--timestamps`。
- 先取 `project_id`、`conversation_id`、`turn_id`、`run_id` 或 `asset_id`，再按 ID 回查日志和数据库。
- 用户说“卡住了”时先看 `agent_call_started` 是否已有对应 `agent_call_completed`；`xhigh` 思考档位下的长 LLM 调用或正式导出不等于死锁。
- **生产环境保持 `LLM_TRACE_PATH` 为空**，避免磁盘持续增长；本地开发开启 `LLM_TRACE_PATH` 后，每轮取证位于同级 `turns/<conversation_id>/<turn_id>.jsonl` 与 `<turn_id>.summary.md`，清理请运行 `python3 scripts/clean_local_logs.py --yes`。

## 3. 常用只读命令

SSH 使用当前机器配置的线上别名；本地别名是 `volc-ide`。

```bash
ssh volc-ide "docker ps --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}'"
ssh volc-ide "docker inspect repurposer-api-1 --format 'created={{.Created}} id={{.Id}}'"
ssh volc-ide "docker logs --timestamps --since '1h' repurposer-api-1 2>&1 | grep '<project-id>'"
ssh volc-ide "docker logs --timestamps --since '1h' repurposer-worker-1 2>&1 | grep -Ei 'web_capture|export_job|media_job|failed|error|exception'"
```

API 请求日志会带 request/response body。复制给外部或贴进报告前，只保留时间、方法、路径、状态和必要 ID，避免泄露用户内容或凭据。

## 4. 容器环境与 TSX 组件隔离检查

容器内检查环境变量优先用 `docker inspect`，不要依赖 SSH 拼接出来的 shell 展开：

```bash
ssh volc-ide "docker inspect repurposer-worker-1 --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -E '^(CHROME_|MINIMAX_|RENDER_|COMPONENT_)'"
ssh volc-ide "docker exec repurposer-render-1 node -e 'fetch(\"http://127.0.0.1:3001/health\").then(r=>r.text()).then(console.log)'"
```

> **Linux TSX `visual_component` 隔离门控**：主 `docker-compose.yml` 已内置无网 `component-runner` Sidecar（`COMPONENT_ISOLATION_MODE=sidecar-no-net`），`apps/render` 启动时自动探测隔离后端（无需配置 `COMPONENT_BAKE_ENABLED`；仅在隔离不可用时 fail-closed 返回 `"disabled"`）。确认 `/health` 输出中 `component_bake.enabled` 为 `true` 且隔离模式为 `linux-sidecar-no-net`。

`docker exec` 里用非登录 shell，避免登录 shell 重置 `PATH` 造成“依赖不存在”的假证据：

```bash
ssh volc-ide "docker exec repurposer-worker-1 sh -c 'command -v chromium; python -c \"import playwright; print(playwright.__file__)\"'"
```

通过 SSH 传命令时，远端变量要写成 `\$VAR` 或放进单引号脚本；否则本地 shell 会先把 `${VAR}` 展开成空字符串。

## 5. 网页采集与 Agent Editor 常见日志签名

| 日志签名 | 结论 | 下一步 |
|---|---|---|
| `web_capture_chrome_missing` | worker 找不到浏览器 | 查镜像是否有 Chromium、`CHROME_PATH`、`CHROME_NO_SANDBOX=true` |
| `web_capture_processed ... screenshot=False warnings=['chrome_missing']` | 文本采集成功、视觉采集缺失 | 修容器浏览器运行态，再重发链接触发重抓 |
| `component render ... disabled` | `component-runner` Sidecar 未就绪或宿主机缺少隔离环境 | 查 `docker compose ps component-runner` 与 `render` `/health` |
| `agent_call_started` 后暂无 `agent_call_completed` | 模型仍在推理或流式输出中 | 看耗时、思考深度档位与预算，不先判死锁 |
| `curated_music_missing_object` | TOS 桶缺少对应 `music/<uuid>.mp3` | 核对 S3 桶或运行 `apps/api/scripts/import_library_music.py` |

容器内验证 Chromium 启动：

```bash
ssh volc-ide "docker exec repurposer-worker-1 timeout 15s chromium --headless --no-sandbox --disable-gpu --dump-dom about:blank >/tmp/dom.out 2>/tmp/dom.err; code=\$?; printf 'exit=%s bytes=' \"\$code\"; wc -c </tmp/dom.out"
```

DBus 报错在容器里常见；`exit=0` 且有 DOM 输出即说明 headless 启动成功。

只读调用真实采集函数（不写数据库、不写对象存储）：

```bash
ssh volc-ide "docker exec repurposer-worker-1 python -c 'import asyncio; from app.tools.research.capture import capture_page; o=asyncio.run(capture_page(\"https://example.com\")); print(\"shots=%d screenshot=%s warnings=%s\" % (len(o.shots), bool(o.screenshot), o.warnings))'"
```

## 6. 数据库只读检查

数据库只跑 `SELECT`。`assets.meta` 与 `messages.intent` 为 JSON/JSONB 列，排查时注意类型与枚举大小写：

```sql
SELECT id, type, processing_status, processing_error, created_at, processed_at
FROM assets
WHERE project_id = '<project-id>'
ORDER BY created_at;

SELECT seq, role, intent->>'turn_id' AS turn_id, intent->>'run_id' AS run_id,
       intent->>'turn_state' AS turn_state, intent->>'type' AS msg_type
FROM messages
WHERE conversation_id = '<conversation-id>'
ORDER BY seq;
```

执行方式：

```bash
ssh volc-ide "docker exec repurposer-db-1 psql -U postgres -d repurposer -c '<sql>'"
```

## 7. 部署后验收顺序

1. `docker ps` 确认 `db` / `api` / `worker` / `render`（及 `component-runner`）/ `web` 都处于 healthy / Up。
2. `docker inspect` 核对镜像创建时间和容器启动时间。
3. 查关键环境变量（用 `docker inspect`，重点核对 `MINIMAX_MODEL`、`MINIMAX_BASE_URL`、`MINIMAX_REASONING_EFFORT`、`FREESOUND_API_KEY` 无前导空格、`STRIPE_WEBHOOK_SECRET` 为 `whsec_`）。
4. 查 `render` `/health` 确认 `component_bake` 与隔离模式符合预期。
5. 做一次最小运行时探针（Chromium `about:blank` 与只读 `capture_page`）。
6. 走一次真实产品链路；同时看 API 与 worker 日志确认 `turn.completed`、导出上传与 Output 入库。

## 8. 常用运维脚本（默认 dry-run，加 `--yes` 执行）

### 8.1 重置数据库与对象存储（`apps/api/scripts/reset_db.py`）

保留平台前缀 `demo/`、`music/`、`video-presets/`、`sfx/`，清库后自动调用 `sync_builtin_catalog`、`seed_default_music` 与 `reconcile_configs` 恢复内置目录、策展曲库和默认配置。**生产环境务必先跑预览确认目标库与桶名**：

```bash
# 线上 Docker
docker compose exec api python scripts/reset_db.py                   # 预览（只读）
docker compose exec api python scripts/reset_db.py --yes --db-only   # 只清数据库
docker compose exec api python scripts/reset_db.py --yes             # 清数据库 + 对象存储

# 本地开发（在 apps/api/ 目录）
uv run python scripts/reset_db.py --yes [--db-only|--storage-only]
```

### 8.2 清理本地 Trace 与开发日志（`scripts/clean_local_logs.py`）

原地截断 `/tmp/rep-*.log`（不中断正在运行的 `./scripts/dev.sh`），且不触碰 git 追踪文件：

```bash
python3 scripts/clean_local_logs.py                         # 预览可回收空间
python3 scripts/clean_local_logs.py --yes                   # 清理 trace + 截断开发日志（等同 make clean-logs）
python3 scripts/clean_local_logs.py --yes --traces-only     # 只删 LLM trace / turns/
python3 scripts/clean_local_logs.py --yes --logs-only       # 只截断 /tmp/rep-*.log
python3 scripts/clean_local_logs.py --yes --all-artifacts   # 连同 artifacts/ 下其它未追踪 .jsonl/.summary.md/.log 一并清理
```
