# Testing — Chat-Origin Test Architecture

Rookie Cut is a Chat-Origin video creation studio: Chat edits enter through `POST /api/v1/chat`. Workbench preview and Home template discovery have their own read and publication routes. The test suite mirrors that surface across layers, prioritizing fast deterministic feedback on real user contracts and cross-runtime parity.

## 1. Test layers

| Layer | Location | Marker / Runner | Runtime Target | Dependencies | Owned Invariants |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Layer 0 · Pure Contracts & Parity** | `apps/api/test/unit/`, `packages/video-spec/`, `packages/sound-engine/`, `packages/html-runtime-contract/`, `packages/motion-math/` | `pytest -m unit`, `pytest -m parity`, package tests and typechecks | Seconds | Node, pinned Chrome headless shell and loopback HTTPS for the HTML fixture | HTML manifest, four-bus and iframe message contracts, offline/live frame parity, deterministic motion curves, geometry and text layout. Timing quantization, `video-spec` Zod parity, all registered `CompositionStyle` presets + WCAG contrast Py↔TS parity, all registered `TextStyle` presets + bilingual cinema Py↔TS parity, all registered `sound-engine` recipes Py↔TS parity, numbered composition-template slot previews, draw-2d/Remotion generator budgets, scrub previews, rendered-artifact probe gate, output audio/video signal checks, SKU pricing/metering/Stripe adjudication, external skill archive safety & `/text-animation`, web capture SSRF IP truth table & readiness, LLM streaming wire/trace protocol, Chat turn tool-surface policy, Layer 3 eval scorer & media probes. |
| **Layer 1A · Chat-Origin Integration** | `apps/api/test/chat_origin/` | `pytest -m chat_origin` | Fast (single session DB) | Real disposable PostgreSQL + FastAPI ASGI (`/api/v1/chat`) + scripted LLM | End-to-end SSE & JSON `/api/v1/chat` creation (`create_video` native shots, `style_preset`, zero internal ID leakage), multi-turn editing (`set_composition_style`, `insert_text`/`edit_text`, atomic `generate_sfx`, split/trim/move, uploaded video & narration), live observation & side-chat (`update_focus`, `update_steps`, semantic `detail` replay, pending approval/question tangent Q&A, explicit `skip`, paid-credit non-bypass), Project `1:N` Conversation & shared assets, `/compact` context pruning, `message_feedback` Eval `context_snapshot` freeze, `/workbench` active jobs & owner 404 isolation, composition templates (`POST /api/v1/skills/templatize` and numbered slot previews), numbered video/image/text replacement for `composition_template_v1` with source-duration and digest checks, paid media authorization gates, export/stop commit races, presentation ACK, and media preparation/recovery. |
| **Layer 1B · Infrastructure & Platform** | `apps/api/test/infra/` | `pytest -m infra` | Fast (single session DB) | Real disposable PostgreSQL | FastAPI boot & OpenAPI core route check, single Alembic head + `alembic upgrade head` vs `Base.metadata` table/column parity, Composition CAS write door & idempotency replay, `local://` storage adapter & loopback route, export public URLs & staging cleanup, project/job deletion lock ordering, worker asset claims, owner-scoped Skill store, idempotent publication dispatch, account settings & session revocation. |
| **Layer 2 · Frontend Studio & Renderer** | `apps/web/src/**/*.test.*`, `apps/render/src/**/*.test.ts` | Vitest (`apps/web`), `tsx --test` (`apps/render`), `tsc --noEmit` | Seconds to minutes | jsdom, Node, Chromium, FFmpeg and ffprobe | Live Workbench iframe identity, seeking and object selection, Home Templates and Use template, Studio Workbench split pane & Markdown artifact links, multi-conversation thread/timeline projection, ActivityStream & QuestionDock, MessageActionBar feedback, WaveformPlayer & preview spec, EN↔ZH i18n dictionary key & `{{placeholder}}` parity (`apps/web/src/lib/i18n/parity.test.ts`), HTML+CDP frame rendering and bundle publication, per-scene visual caching, four-bus audio mixing and M4A reuse, isolated rendering of full TSX projects, audio staging, upload recovery, and component isolation. |
| **Layer 2.5 · Deterministic Studio E2E** | `apps/api/test/e2e_browser/` | `make test-e2e` | Real Chromium | Production Studio, Vite preview, FastAPI/uvicorn, Render, loopback HTTPS media storage, migrated disposable PostgreSQL and scripted LLM | Question submission and draft creation, native drafts, sound placements, question receipts and numbered template slots. Each case checks live DOM, SQL rows and full-page reload. |
| **Layer 3 · Live Chat-Origin Audiovisual Eval (Primary Business Regression)** | `apps/api/scripts/eval_chat_e2e.py` | `make eval-chat` (explicit opt-in; required post-Wave 0–2 regression gate) | Minutes (live LLM) | Disposable PostgreSQL (`alembic upgrade head`) + `local://` or TOS storage + live LLM | Multi-turn Chat Case Table (`CASE-01`–`CASE-08` in [Master Charter](tasks/nextgen-video-engine-and-creation-plan.md#ws-3a-chat-origin-多轮回归-case-表与全真验收门禁)): real `/api/v1/chat` multi-turn SSE execution, live `focus`/`steps`/`detail` capture, local edit isolation & cache reuse, MiniMax H3 asset persistence/reuse, zero internal ID leaks, 1080p H.264 + 48 kHz AAC MP4 probing, mid-act Contact Sheet extraction, non-black visual & audible non-clipping checks; emits `eval_scorecard.json` + `EVAL_REPORT.md`. |

## 2. Developer Commands

All deterministic gates are unified in the root `Makefile`:

```sh
make test-fast    # API unit/parity, tests for four shared packages and Web tsc
make test-chat    # Layer 1A Chat-Origin deterministic integration suite
make test-infra   # Layer 1B infrastructure, storage, CAS store & Alembic parity suite
make test-api     # Full API deterministic suite (Layer 0 + Layer 1A + Layer 1B)
make test-web     # Layer 2 Web TypeScript check + Vitest (incl. EN<->ZH i18n parity)
make test-render  # Layer 2 Render service TypeScript check + Node tests
make test-e2e     # Independent full-stack browser gate
make test-all     # API unit/chat/infra, four shared packages, Render and Web
```

Both `test-fast` and `test-all` run the `video-spec` and `sound-engine` tests, plus typecheck and tests for `html-runtime-contract` and `motion-math`. The browser E2E gate runs separately. The HTML fixture launches a real browser over loopback HTTPS. It needs OpenSSL and the macOS arm64 Chrome headless shell matching the recorded SHA-256. [Replay manifest](experiments/mg-render/boundary/evidence/manifest.json)

For isolated worktrees, export the executable paths from the checkout that holds the downloaded tools before running the gates:

```sh
# Run from the checkout that contains scratch/, before switching worktrees.
export ROOKIE_CHROME="$PWD/scratch/html-contract-verification/chrome-headless-shell-mac-arm64/chrome-headless-shell"
export ROOKIE_FFMPEG="$PWD/scratch/ffmpeg-static/ffmpeg" ROOKIE_FFPROBE="$PWD/scratch/ffmpeg-static/ffprobe"
export LLM_TRACE_PATH="" MINIMAX_JOURNEY_TRACE="" MINIMAX_API_KEY=""
```

`ROOKIE_CHROME` selects the pinned browser for the HTML fixture and the native renderer. On macOS, the historical component test runs under Seatbelt, which can read the browser from Render’s local dependency directory. In a fresh arm64 worktree, copy the full pinned shell there before running `test-render` or `test-all`:

```sh
runner_chrome_dir=apps/render/node_modules/.remotion/chrome-headless-shell/mac-arm64
mkdir -p "$runner_chrome_dir"
cp -R "${ROOKIE_CHROME%/*}" "$runner_chrome_dir/"
```

Live Layer 3 audiovisual evaluation (opt-in, uses live LLM quota):

```sh
make eval-list                                   # List registered eval scenarios
make eval-chat SCENARIO=native_scene_promo       # Run live scenario -> scratch/eval-chat/
```

Offline media probe against an already rendered MP4:

```sh
cd apps/api && uv run python scripts/eval_chat_e2e.py \
  --probe-mp4 /path/to/film.mp4 --out-dir ../../scratch/eval-probe
```

## 3. Database Isolation & Speed Architecture

For a worktree run, give the checkout its own local `.env` with `DATABASE_URL` pointing to a migrated, disposable PostgreSQL instance and `S3_ENDPOINT_URL` pointing to `local://` storage. The pytest launcher otherwise loads the common checkout’s `.env`. The capture-readiness path opens an application session in addition to the fixture session, so the configured database also needs the current schema for `test-api` and `test-all`.

- `apps/api/test/conftest.py` creates **one** session-scoped disposable PostgreSQL database with `synchronous_commit = off` and runs `Base.metadata.create_all` once at session start, dropping it once at session end.
- Every DB test receives a clean database via a single pooled-connection batched `DELETE` across all tables (~5–7 ms per test) and disposes its async engine in `finally` to prevent connection leaks.
- Shared DB/ASGI/media helpers live in `apps/api/test/support/` so test modules never import from other test modules.
- `apps/api/test/infra/test_platform_boot_and_migrations.py` verifies on a fresh database that `alembic upgrade head` produces a single head whose tables and columns exactly match `Base.metadata`.

## 4. Authoring Rules

- **Test contracts, not prompt prose**: Never lock exact prompt wording or internal helper constants; verify observable tool schemas, state transitions, SSE frames, database truth, and Py↔TS parity.
- **Keep Layer 0 DB-free**: Tests under `apps/api/test/unit/` must never request the `database` fixture or make network/browser calls.
- **Enter through `/api/v1/chat` for user flows**: New Chat-Origin features add deterministic coverage under `apps/api/test/chat_origin/` using `full_api_client` + `ScriptedToolClient` + `bind_test_database`.
- **Maintain EN↔ZH parity**: Every new key in `apps/web/src/lib/i18n/locales/en.ts` must mirror into `zh.ts` with identical `{{placeholder}}` names; `parity.test.ts` enforces this on every `make test-web`.

- **Guard the HTTP boundary.** `test/unit/test_chat_origin_http_gate.py` checks each Chat module for an HTTP entry, its explicit layer marker and prohibited internal entry points. It checks every Make command in this guide against the root Makefile.
- **Use Playwright for repeatable user journeys.** Run the independent browser gate for Studio and Chat changes. The fixture builds Studio, signs in through the verification-code API, and replays saved messages after a full reload. Native previews use a private Render process and a loopback HTTPS media origin with a test certificate. The runner checks `E2E_CHROME_PATH`, bundled Chromium, macOS Chrome and Remotion headless shell in order. A missing browser, uncaught page exception or server error fails the test.
- **Use browser agents for exploratory and visual QA.** During development, use `/browser` or `ego` to explore unfamiliar interactions, playback and layout. Inspect the full-page PNGs and `report.json` under `scratch/e2e-audit/<case>/`. Failed browser cases also preserve a Playwright trace. Keep these local diagnostics private because traces can include authenticated requests.
