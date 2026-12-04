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
| **Layer 3 · Live Chat-Origin Audiovisual Eval (Primary Business Regression)** | `apps/api/scripts/eval_chat_e2e.py` | `make eval-chat` (explicit opt-in; required post-Wave 0–2 regression gate) | Minutes (live LLM) | Running local Studio, API, worker and Render, matching migrated PostgreSQL and storage, authenticated evaluation account and live LLM | Multi-turn Chat Case Table (`CASE-01`–`CASE-08` in [Master Charter](tasks/nextgen-video-engine-and-creation-plan.md#ws-3a-chat-origin-多轮回归-case-表与全真验收门禁)): real `/api/v1/chat` multi-turn SSE execution, live `focus`/`steps`/`detail` capture, local edit isolation & cache reuse, MiniMax H3 asset persistence/reuse, zero internal ID leaks, 1080p H.264 + 48 kHz AAC MP4 probing, mid-act Contact Sheet extraction, non-black visual & audible non-clipping checks; emits `eval_scorecard.json` + `EVAL_REPORT.md`. |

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

### Live multi-turn Chat evaluation

The 2026-12-04 WS-3A rerun finished with **1 PASS, 6 FAIL and 1 BLOCKED** using MiniMax-M3.1-Flash, a freshly migrated evaluation database and two SHA-256-verified H3 assets already in TOS. CASE-03 scores selected measured onset indices on the actual display frame clock. CASE-08 reads assistant prose and the QuestionDock body in the side-chat turn. The deterministic gates passed 100 targeted API tests, 16 frontend tests and `make test-fast` (650 API tests and the shared package and TypeScript checks). [Case reports](../scratch/eval-chat/ws-3a/indexed-acceptance/suite/EVAL_REPORT.md) · [Source verification](../scratch/eval-chat/ws-3a/indexed-acceptance/h3-import.json).

| Case | Tools in each scored turn | Result from the real Chat flow |
|---|---|---|
| 01 | 2 / 21 | No delivered Output pinned to the version requested for comparison. |
| 02 | 5 / 12 / 8 / 10 | MP4 passed the media probe. The export turn changed the version after the requested local edit. |
| 03 | 8 | The second turn timed out at 720 s before the montage could be scored. |
| 04 | 33 / 2 / 13 / 7 | Both projects used the existing H3 assets and exported. First turn exceeded 16 calls. |
| 05 | 6 | Reference evidence recorded. The second turn timed out at 720 s. |
| 06 | — | Home submitted the first request. The stream timed out before a turn could be scored. |
| 07 | 19 / 1 / 1 / 2 | Selection, isolated title edit, scene/audio cache reuse and export passed. First turn exceeded 16 calls. |
| 08 | 16 / 0 / 1 / 4 | PASS. The side-chat boundary reply survived replay, Stop released the 10-credit hold and the resumed edit exported. |

The first full run passed 0/8. The rerun produced verified MP4s in cases 02, 04, 07 and 08. No new H3 job was submitted in either run or the targeted rechecks. The rerun ledger recorded six completed export charges and released the cancelled export hold. [Initial eight-case report](../scratch/eval-chat/ws-3a/indexed-final/suite/EVAL_REPORT.md) · [Job and ledger audit](../scratch/eval-chat/ws-3a/indexed-acceptance/billing-check.json).

Counts come from completed turns in each scorecard. The timeouts above retain partial SSE files. In CASE-02, rebasing one fractional-frame preview window produced zero-frame clips and the renderer rejected the batch. After correcting the projection, all three windows on that saved version returned HTTP 200 and their MP4s decoded. A separate real CASE-02 rerun after the correction timed out in turn 2. [Window verification](../scratch/eval-chat/ws-3a/indexed-acceptance/preview-window-verification.json) · [Post-fix CASE-02](../scratch/eval-chat/ws-3a/indexed-preview-recheck/suite/CASE-02/EVAL_REPORT.md).

Start the development stack with the same database, object store and FFmpeg/Chrome configuration as the evaluation process. Use a signed-in evaluation account with credit confirmation set to “Ask”. Set `EVAL_STUDIO_STATE` to a private Playwright storage-state file for that account or set `EVAL_STUDIO_TOKEN` in the local environment. The default API and Studio origins are `http://127.0.0.1:8000` and `http://localhost:3000`. Override them together with `EVAL_LOCAL_API` and `EVAL_STUDIO_ORIGIN` for an isolated stack. CASE-07 inspects Render's on-disk caches and needs to run on its host. For a private loopback HTTPS media fixture, `EVAL_MEDIA_SPKI` takes the base64 SHA-256 fingerprint of that fixture certificate’s public key.

```sh
make eval-list
make eval-chat SCENARIO=CASE-07 OUT_DIR=scratch/eval-chat/selection-01
make eval-chat SCENARIO=all FIXTURES=/absolute/path/fixtures.json OUT_DIR=scratch/eval-chat/suite-01
```

Supply one JSON object with the fields below. Use absolute file paths. Each run requires a fresh output directory.

| Field | Input | Used by |
| --- | --- | --- |
| `figure5` | Original figure as an image, or its manuscript as a UTF-8 text or Markdown file | 01 |
| `city_clips`, `music` | Array of at least ten distinct camera recordings and a path to the drum track | 03 |
| `harbour`, `speaker` | Owner's existing library asset UUIDs. For project-upload cases, `{"file": "/absolute/path/clip.mp4"}` supplies an original clip instead. CASE-04 requires both existing H3 UUIDs in the test owner’s permanent TOS library. | 02, 04, 05, 06, 08 |
| `reference` | Reference MP4 for the joint frame/audio/ASR observation | 05 |

Run CASE-06 in an isolated Studio catalog. It opens a Home prompt card, publishes the first cut through the template license gate, then opens that exact template card with a replacement shot. CASE-04 verifies the two originals are bound in both projects before deleting project A, opening the preview and requesting the final export in project B. The driver can approve quoted exports within 24 credits per case, or 36 for the three deliveries in CASE-05. It declines other paid production requests. Model inference also consumes provider quota.

Each case saves streamed exchanges, replayed messages, composition versions, `eval_scorecard.json` and `EVAL_REPORT.md`. Delivered versions add the verified `film.mp4`, per-scene midframes and contact sheets. The suite exits with a failure status if any case fails or cannot start. A playable intermediate cut is kept in `before/`. Read the actual conversation and inspect the corresponding cut for editorial quality, boundary explanations and source fidelity. Retain each attempt when repeating a model run. Keep raw histories, browser diagnostics and session state private.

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
