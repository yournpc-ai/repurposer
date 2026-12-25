# Repurposer

Repurposer is a professional AI video editor operated through natural language. Its long-term ambition is to compete with ChatCut, OpenMotion and Agent Opus. You give the agent footage and a goal. It inspects the material and the saved composition, arranges clips on tracks, adjusts object properties and animation, plays the affected range, revises and delivers. A later request can refer to the same object or an earlier delivery.

Complex edits should grow from a few composable actions. Four capabilities serve this editing loop:

- **Native Tools** inspect sources, edit tracks, clips, objects and audio, preview a version, review it independently, and deliver a 1080p MP4 with a bespoke standalone cover PNG (`attached_pic`). Composition edits use `apply_composition_edits` to save an immutable `CompositionVersion`.
- **Motion and playback** compile `video-spec` into deterministic, frame-addressable HTML with offline Tailwind CSS v4 + `@theme` tokens and render through a persistent warm Chromium (CDP) pool. Motion Math drives typography, masks and transitions. [Rendering contract](docs/RENDERING.md)
- **AI-Native Music & Sound Engine v3** combines self-hosted studio music diffusion (`ACE-Step 1.5` + `0.35s` GPU `HDemucs` 4-stem separation via `services/music-gen` and `generate_music` / `arrange_music`), sample-exact `vacuum_windows` across four-bus v2 FFmpeg + WebAudio, and pure-TS deterministic SFX synthesis (`@rookie/sound-engine`, 85 recipes + 36 CC0 Foley samples). [Sound & DAW contract](docs/MUSIC_ARCHITECTURE.md)
- **Single-Source Skills & Story × Emotion Clock** auto-discover `apps/api/app/skills/*/SKILL.md` (`public` scene skills: `minimalist-product-ad`, `beat-vlog`, `reference-recreator`, plus 6 orthogonal `internal` craft packs loaded on demand via batch `load_skill`), anchored to either a narration-driven or beat-driven master clock.

Chat shows actual tool activity, live roadmap steps, director `ask_user` cards, previews and auto-delivered MP4 outputs, with a per-turn reasoning effort pill (`low`–`max`, default `xhigh`) in the composer. See the end-to-end Turn / Chat / Tool-Loop architecture and Mermaid flowcharts in [Chat Architecture](docs/CHAT_ARCHITECTURE.md) and [Agent Architecture](docs/AGENT_ARCHITECTURE.md).

The API and worker live in `apps/api`, Studio in `apps/web`, and the renderer in `apps/render`. The shared packages are:

| Directory | Responsibility |
| --- | --- |
| `packages/video-spec` | Compiled composition schema and frame timing |
| `packages/html-runtime-contract` | HTML bundle manifest, four audio buses and Live iframe messages |
| `packages/motion-math` | Deterministic motion, geometry and typography |
| `packages/sound-engine` | Audio synthesis shared by Studio and Render |

In a project Chat, attach a video and a photo and ask, “Show this photo from seconds 2 to 4 and play that part.” After watching, ask to move the same photo. When ready, request an export and review the quote in Chat. The earlier preview stays attached to its version. [Tested journey and limits](docs/tasks/agent-editor-evidence/iteration-8/final-acceptance/README.md)

## Quick Start

### 1. Install Dependencies

This project uses [`uv`](https://github.com/astral-sh/uv) for Python dependency management and [`pnpm`](https://pnpm.io/) for Node dependency management.

**Why these two:**

- **uv**: a Rust-based Python package manager, 10–100× faster than `pip`/`venv`; automatically manages virtual environments and Python versions; `uv sync` reproduces dependencies exactly from the lockfile.
- **pnpm**: hard-links a global cache, installs faster, uses less disk space, and provides stricter dependency isolation, avoiding npm's "phantom dependency" problem.

**If not yet installed:**

```bash
# Install uv (macOS / Linux)
curl -LsSf https://astral.sh/uv/install.sh | sh
# macOS via Homebrew: brew install uv
# Windows (PowerShell): powershell -c "irm https://astral.sh/uv/install.ps1 | iex"

# Install pnpm (the workspace uses Node.js 22)
npm install -g pnpm
# Or standalone install script: curl -fsSL https://get.pnpm.io/install.sh | sh -
# macOS via Homebrew: brew install pnpm
```

> After installation, restart your terminal (or `source` your shell config) so `uv` / `pnpm` are available in PATH. Verify with `uv --version` and `pnpm --version`.

**Install project dependencies:**

```bash
# Backend (from the repository root)
(cd apps/api && uv sync)

# Frontend + render service + shared components (pnpm workspace; run once from repo root)
pnpm install
```

> `pnpm install` run from the root installs the web and render apps and shared video packages in one go.
> Native rendering requires Chromium, FFmpeg and ffprobe. For a local installation, set `ROOKIE_CHROME`, `ROOKIE_FFMPEG` and `ROOKIE_FFPROBE` to their executable paths.

### 2. Configure Environment Variables

```bash
test -e .env || cp .env.example .env
```

Configure the following credentials in `.env`.

- `MINIMAX_API_KEY` authenticates Chat, visual analysis, and structured model calls.
- `MINIMAX_GENERATION_API_KEY` authenticates pay-as-you-go image, video, and speech generation.
- `MUSIC_GENERATION_PROVIDER=auto` (default) uses `MUSIC_GEN_LOCAL_URL` when a GPU sidecar (`services/music-gen`) is available, or falls back to production `ROOKIE_PROD_MUSIC_URL` + `ROOKIE_PROD_API_KEY` (9 credits/track via `POST /api/v1/music/render`) when developing locally without a GPU.
- `S3_*` — object-storage credentials (`S3_ENDPOINT_URL` / `S3_BUCKET_NAME` / `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` / `S3_PUBLIC_URL`). All user uploads and rendered outputs live here; there is no local-disk fallback.

### 3. Start the Database with Docker

The project uses PostgreSQL; running it via Docker is recommended to avoid local installation.

```bash
# Start only the database container (postgres:18-alpine, port 5432, database name rookie)
docker compose up -d db

# Common commands
docker compose ps          # Check status
docker compose logs -f db  # View logs
docker compose stop db     # Stop
```

- Default connection string (already in `.env.example`):
  `postgresql+asyncpg://postgres:postgres@localhost:5432/rookie`
- The historical `rookie-recorded` container on port `65522` is separate from the local development database on port `5432`.
- Data is persisted in the Docker volume `postgres_data`; `docker compose stop` does not delete data.
- Note: `./scripts/dev.sh` will automatically launch a `repurposer-db` container via Docker when port 5432 is free;
  if you already started it with `docker compose up -d db` above, the script will skip it automatically and not start a duplicate.

> If Docker is unavailable, the script will print a warning and skip; in that case, please ensure port 5432 has a connectable PostgreSQL instance.

### 4. Run Database Migrations

From `apps/api`, run `uv run alembic current` and `uv run alembic heads`. Select the intended database before running `uv run alembic upgrade head`. Review intervening migrations and back up a populated database first. The launcher, API and worker check the installed revision. See the [migration guide](docs/DATABASE_MIGRATIONS.md).

### 5. One-Command Startup, then visit :3000

```bash
./scripts/dev.sh
```

The script will simultaneously start the **backend (:8000)**, **queue worker**, **render service (:3001)**, and **frontend (:3000)**, and automatically start the database when needed.
Once started, open **http://localhost:3000** in your browser.

| Service | URL |
|---------|-----|
| Frontend (Web App) | http://localhost:3000 |
| Backend (API) | http://localhost:8000 |
| API Docs (Swagger) | http://localhost:8000/docs |
| Render Service (HTML + CDP) | http://localhost:3001 |

> The render service (`apps/render`) is a black box called by the API worker (video-spec → media); formal export uses the saved version and its fixed sources.

### 6. (Optional) Full-Stack Docker One-Command Run

No need to install Node / Python locally; run the full stack **db + api + worker + render + web** directly with Docker:

```bash
# Start db, api, worker, render, and web with the credentials in .env
docker compose up -d --build
# Then visit http://localhost:3000
```

Service orchestration details:

| Service | Image / Build | Description |
|---------|---------------|-------------|
| `db` | postgres:18-alpine | Database; data persisted in volume `postgres_data` |
| `api` | `apps/api/Dockerfile` (uv) | FastAPI, :8000 |
| `worker` | Same api image, `command: python -m app.worker` | Queue consumer; calls render service |
| `render` | `apps/render/Dockerfile` (build context = repo root) | HTML + CDP renderer, :3001, with system Chromium and FFmpeg for four-bus audio |
| `web` | `apps/web/Dockerfile` (build context = repo root) | TanStack Start SSR, :3000 |
| `music-gen` (opt-in GPU overlay) | `services/music-gen/docker-compose.gpu.yml` | Internal-only RTX 4090 ACE-Step 1.5 + HDemucs 4-stem sidecar (`http://music-gen:8001`, zero host ports) |

Notes:

- Build both `render` and `web` from the **repo root** so pnpm can resolve the workspace packages.
- Inter-container hostnames: `API_PUBLIC_URL=http://api:8000`, `RENDER_URL=http://render:3001/render`. All media flows through object storage: render pulls source video over HTTP and uploads MP4/SRT results via presigned PUT URLs. The offline component runner reads staged files from a shared volume.
- The `render` image ships `/usr/bin/chromium`, `ffmpeg` and `ffprobe`. Compose gives Chromium 1 GiB of shared memory.
- `web` currently uses `vite preview` for SSR, suitable for MVP / staging; for high-traffic deployments, switch to a lightweight Node adapter around the exported fetch handler (see ADR-018).

### 7. Production Reverse Proxy (nginx)

In production the web container and api container sit behind nginx. **The `/api` prefix is owned by FastAPI alone** — nginx must forward transparently, and the web bundle must not add its own `/api`:

```nginx
# Correct: no trailing slash on proxy_pass — /api/v1/... is forwarded as-is
location /api/ {
    proxy_pass http://127.0.0.1:8000;
}
```

- Web build arg: `VITE_API_URL=https://<your-domain>` (**no trailing `/api`**; the value is inlined into the JS bundle at build time, so changing it requires `--build web`, not a restart).
- Pitfall: `proxy_pass http://127.0.0.1:8000/;` (with trailing slash) strips the `/api/` prefix. Pairing that with a bundle base that ends in `/api` produces the double-`/api/api/v1/...` URL shape — it only works while both misconfigurations stay in lockstep and breaks confusingly during partial deploys.
- Rebuild `api`/`worker`/`web` together (`docker compose up -d --build api worker web`) so new frontend bundles never call routes an old api image doesn't have.
- The api logs every request as `http_request` (method, path as received post-proxy, query, status, duration, client IP from `X-Forwarded-For`, plus redacted JSON request/response bodies) and every error with its reason (`http_error` / `http_validation_error` / `http_unhandled_error`) — the first place to check when a request behaves differently between environments.

## Tests, Local Hygiene & Database Reset

The shared HTML contract fixture requires the pinned Chrome headless shell. Set the binary paths before running the gates. [Test setup](docs/TESTING.md)

```bash
make test-fast     # API unit, video-spec, sound-engine, html-runtime-contract, motion-math and Web tsc
make test-chat     # Layer 1A: Chat-Origin deterministic integration (disposable PG)
make test-all      # API unit/integration, the four shared packages, Render and Web suites
make test-e2e      # Separate full-stack browser gate
```

### Clean Local LLM Traces & Dev Logs

Dry-run by default (`--yes` to execute). Active `/tmp/rep-*.log` files are truncated in place so running `./scripts/dev.sh` processes keep writing cleanly:

```bash
python3 scripts/clean_local_logs.py                         # preview files & reclaimable size
python3 scripts/clean_local_logs.py --yes                   # clean traces & truncate /tmp/rep-*.log
make clean-logs                                             # shortcut for --yes
python3 scripts/clean_local_logs.py --yes --traces-only     # only remove LLM trace / turns/
python3 scripts/clean_local_logs.py --yes --logs-only       # only truncate /tmp/rep-*.log
python3 scripts/clean_local_logs.py --yes --all-artifacts   # also remove untracked trace/log files under artifacts/
```

### Reset Database & Object Storage

Dry-run by default (`--yes` to execute). Preserves platform prefixes (`demo/`, `music/`, `video-presets/`, `sfx/`) and automatically restores the built-in visual/SFX catalog, curated music rows, and default `configs`:

```bash
# Local dev (from apps/api/)
cd apps/api
uv run python scripts/reset_db.py                       # preview DB + storage plan
uv run python scripts/reset_db.py --yes                 # wipe DB + purge storage
uv run python scripts/reset_db.py --yes --db-only       # DB only
uv run python scripts/reset_db.py --yes --storage-only  # object storage only

# Docker deployment (always run preview first to verify target DB & bucket)
docker compose exec api python scripts/reset_db.py
docker compose exec api python scripts/reset_db.py --yes --db-only
```

## Documentation

Start with [Chat Architecture](docs/CHAT_ARCHITECTURE.md) and [Agent Architecture](docs/AGENT_ARCHITECTURE.md) for the Turn / Chat / Tool-Loop flowcharts, data contracts, and UI invariants. See [current milestones](docs/PROGRESS.md) and [domain index](docs/README.md) for the full documentation map.
