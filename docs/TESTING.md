# Testing — Chat-Origin Test Architecture

Chat 的确定性浏览器用例位于 `apps/api/test/e2e_browser/test_turn_blocks.py`，经真实 Chromium、ASGI 与临时 PostgreSQL 验证 Worked、Steps、两种问答、Markdown、Stop、继续与刷新。桌面宽 1440px，Workbench 面板与并排聊天栏各宽 360px，手机视口宽 375px。


Rookie Cut is a Chat-Origin video creation studio: Chat edits enter through `POST /api/v1/chat`. Workbench preview and Home template discovery have their own read and publication routes. The test suite mirrors that surface across layers, prioritizing fast deterministic feedback on real user contracts and cross-runtime parity.

## 真实用户体验验收

**Composer 交稿到复看**　工程回归可运行 `test/chat_origin/test_proposal_delivery.py`、`test/chat_origin/test_review_style.py`、`test/chat_origin/test_sound_engine_v3.py` 和 `test/e2e_browser/test_proposal_delivery.py`。记录原话、同一对话 ID、两份文档与附帧、批准范围、审片请求中各版证据、播放器版本、播至结尾和刷新复看。脚本化回复、预置审片意见、固定工程同帧对照仅验证链路。原始素材上从一句话自主完成须另验，保留第一次未交付或中断。未经本轮模型、预算、停止点授权不发起付费复跑。

**判断 Rookie 能否完成一项制片委托，以普通用户沿产品入口实际获得的结果为准。** 测试 Agent 可以扮演用户、观察员和评审员，所有创作判断与执行都交给受测产品。验收前先问一句，拿掉测试人员在幕后做的事，用户凭相同的输入、素材和界面操作，还能获得这一类成果吗？

| 要证明的事 | 所需证据 | 可下的结论 |
|---|---|---|
| 后端具备能力 | 确定性测试、请求载荷、工具回执、数据库或渲染产物 | 只判对应的协议、证据传递或执行能力 |
| 模型自主使用了能力 | 真实模型在原始委托下的同轮请求、选择、工具结果与输出 | 判断模型实际做了什么。看到资料和正确采用资料分别核对 |
| 用户实际获得了结果 | 同一条真实产品旅程里的界面实录、原始对话和用户能打开、播放或下载的对应成果 | 只有这一层能判定所测阶段的用户体验通过。主观感受与真人用时另需人评 |

**原生 Chat 从真实 Studio 开始。** 在浏览器里用正常界面上传、选择或引用素材，通过 Composer 发送原话，沿产品提供的交互继续。使用实际运行的 System、模型、工具和权限。可用脚本操作用户可见控件、记录时间、截图录屏、只读检查请求与结果。其他入口按各自公开给用户的路径单独验收，不能代替 Studio 旅程。

- **锁定输入。** 开始前记录版本、环境、原始素材、用户原话、允许的追问答复与停止点。可预制合成原片，经正常入口提交。预置转写、词轴、已处理资产或数据库种子只能证明给定前提下的能力。测上传与识别时，从原始文件开始。测已有项目时，交代资料如何进入该项目。
- **禁止代做。** 不给模型补充选材结论、正确答案、示范稿、隐形提示或临时指定的方法。不得绕过界面发创作请求、替产品调用工具、选镜头、写脚本、改时间线、拼片、修成片，或注入会话、数据库和前端状态。预定的用户反馈通过真实界面发送，保留原话。需要临时指导才能继续时，单列为辅助实验。
- **保留首次结果。** 每次尝试计入记录，错误、卡住、超时、无结果和需要额外帮助的步骤原样保留。不能挑成功重跑替换失败样本。修复后另开一次旅程，注明改动和条件。达到预定的审稿停顿可验收呈稿，不能据此宣称已经出片。
- **先交用户证据。** 按[用户旅程取证清单](JOURNEYS.md#真实旅程取证清单)交付同一次运行的脱敏界面截图或录屏和原始成果。SSE、Trace、SQL、离线评分与自行重建的 HTML 报告仅辅助诊断。禁止以重新排版的回复代替 Studio 实际呈现。缺失关键证据标为「未验证」，实际观察到不符合要求则记「失败」。保留脱敏前的敏感资料时限于受控本地环境。

- **动态证据。** 发送前录完整浏览器视口。以相同时间基准对齐点击、浏览器接收的 SSE、可见正文、链接可用性、卡片、滚动位置及播放器。检查正文元素的实际文字、高度和视口交集并抽查对应录像帧。仅凭打字机内部的码点数增加，可能漏掉 Markdown 延迟整段提交。保留等速原片和实际系统输出。先记录普通观众实听实看的结论，再查独立审片的版本与输入。
- **异常复验。** 在隔离浏览器分别覆盖密集小包、拆分表情、重复和迟到的快照、文档先到、慢图、收尾积压、连续 EOF、批次排队未执行、选字后回到底部及减少动态效果。录制修前与修后的同类输入，并写明哪些场景使用回放。

以下各层测试继续用于独立回归。带脚本化模型的浏览器回放能验证交互，直连 Chat API 的真实推理能验证模型行为。两次独立运行的结果不能拼成一次真实用户体验验收。

## 1. Test layers

| Layer | Location | Marker / Runner | Runtime Target | Dependencies | Owned Invariants |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Layer 0 · Pure Contracts & Parity** | `apps/api/test/unit/`, `packages/video-spec/`, `packages/sound-engine/`, `packages/html-runtime-contract/`, `packages/motion-math/` | `pytest -m unit`, `pytest -m parity`, package tests and typechecks | Seconds | Node, pinned Chrome headless shell and loopback HTTPS for the HTML fixture | HTML manifest, four-bus and iframe message contracts, offline/live frame parity, deterministic motion curves, geometry and text layout. Timing quantization, `video-spec` Zod parity, all registered `CompositionStyle` presets + WCAG contrast Py↔TS parity, all registered `TextStyle` presets + bilingual cinema Py↔TS parity, all registered `sound-engine` recipes Py↔TS parity, numbered composition-template slot previews, draw-2d/Remotion generator budgets, scrub previews, rendered-artifact probe gate, output audio/video signal checks, SKU pricing/metering/Stripe adjudication, external skill archive safety & `/text-animation`, web capture SSRF IP truth table & readiness, LLM streaming wire/trace protocol, Chat turn tool-surface policy, Layer 3 eval scorer & media probes. |
| **Layer 1A · Chat-Origin Integration** | `apps/api/test/chat_origin/` | `pytest -m chat_origin` | Fast (single session DB) | Real disposable PostgreSQL + FastAPI ASGI (`/api/v1/chat`) + scripted LLM | End-to-end SSE & JSON `/api/v1/chat` creation (`create_video` native shots, `style_preset`, zero internal ID leakage), multi-turn editing (`set_composition_style`, `insert_text`/`edit_text`, atomic `generate_sfx`, split/trim/move, uploaded video & narration), live observation & side-chat (`update_focus`, `update_steps`, semantic `detail` replay, pending approval/question tangent Q&A, explicit `skip`, paid-credit non-bypass), Project `1:N` Conversation & shared assets, `/compact` context pruning, `message_feedback` Eval `context_snapshot` freeze, `/workbench` active jobs & owner 404 isolation, composition templates (`POST /api/v1/skills/templatize` and numbered slot previews), numbered video/image/text replacement for `composition_template_v1` with source-duration and digest checks, paid media authorization gates, export/stop commit races, presentation ACK, and media preparation/recovery. |
| **Layer 1B · Infrastructure & Platform** | `apps/api/test/infra/` | `pytest -m infra` | Fast (single session DB) | Real disposable PostgreSQL | FastAPI boot & OpenAPI core route check, single Alembic head + `alembic upgrade head` vs `Base.metadata` table/column parity, Composition CAS write door & idempotency replay, `local://` storage adapter & loopback route, export public URLs & staging cleanup, project/job deletion lock ordering, worker asset claims, owner-scoped Skill store, idempotent publication dispatch, account settings & session revocation. |
| **Layer 2 · Frontend Studio & Renderer** | `apps/web/src/**/*.test.*`, `apps/render/src/**/*.test.ts` | Vitest (`apps/web`), `tsx --test` (`apps/render`), `tsc --noEmit` | Seconds to minutes | jsdom, Node, Chromium, FFmpeg and ffprobe | Live Workbench iframe identity, seeking and object selection, Home Templates and Use template, Studio Workbench split pane & Markdown artifact links, backend Turn snapshots and SSE updates, WorkFold, Steps, QuestionDock, MessageActionBar feedback, WaveformPlayer & preview spec, EN↔ZH i18n dictionary key & `{{placeholder}}` parity (`apps/web/src/lib/i18n/parity.test.ts`), HTML+CDP frame rendering and bundle publication, per-scene visual caching, four-bus audio mixing and M4A reuse, isolated rendering of full TSX projects, audio staging, upload recovery, and component isolation. |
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

The final 2026-12-04 WS-3A run recorded **1 PASS and 7 FAIL on the first attempt**. CASE-07 passed. CASE-08 subsequently passed the remaining browser and feedback checks on the same delivery, bringing the verified result to **2 of 8**. MiniMax-M3.1-Flash used a fresh database and two existing, hash-verified TOS library assets. The isolated test wallet allowed up to 160 ordinary export credits per case. Six exports captured 69 test credits, and Stop released the cancelled 10-credit hold. Across two full runs and seven targeted case runs, all seven database audits found zero new H3 jobs and zero H3 debits. [Final eight-case report](../scratch/eval-chat/ws-3a/review-consolidated/suite/EVAL_REPORT.md) · [Provider, saved-head and billing audit](../scratch/eval-chat/ws-3a/review-consolidated/verified-scorecard.json) · [CASE-08 replay evidence](../scratch/eval-chat/ws-3a/review-consolidated/case-08-replay/result.json) · [Source verification](../scratch/eval-chat/ws-3a/review-consolidated/h3-import.json).

| Case | Model iterations per scored turn | Result from the final run |
|---|---|---|
| 01 | 2 / 11 | FAIL. Turn 2 tried three times to set a shape to its existing values. The loop stopped without delivering the comparison copy. |
| 02 | 2 / 5 / 11 / 6 | FAIL. Turn 2 stalled on a transition edit. The delivered head passed the MP4 probe and preserved the requested yellow text, cutout speaker over the harbour and original voice. |
| 03 | 2 / 13 / 2 / 2 | FAIL. The saved montage had 44 overlay clips. The requested local edit and formal delivery each exhausted the inference budget. |
| 04 | 13 / 4 / 12 / 2 | FAIL. Both projects reused the verified H3 sources and exported. Project B survived deletion of project A and a hard refresh. The first turn exhausted its budget. A separate four-turn run passed all checks. |
| 05 | 20 / 13 | FAIL. The reference observation was saved. The second turn exhausted its budget before delivering the baseline for comparison. |
| 06 | 11 / 5 | FAIL. Home completed in 518.27 s and saved the opening draft. The requested final-scene addition and export exhausted turn 2 before the first delivery. |
| 07 | 11 / 3 / 3 / 2 | PASS. Live selection changed just the target title. Scene and audio cache reuse and the delivered 1080p/48 kHz MP4 were verified. |
| 08 | 14 / 2 / 1 / 5 | Browser closed during the final refresh check. All four turns, the boundary reply, the Stop refund and the resumed MP4 passed. A fresh browser opened the original project and verified all 52 messages, the head, the ledger and the feedback snapshot. |

The final provider trace contained 119 image parts with zero duplicates within their respective model contexts. The scorer found zero internal identifier leaks in the scored replies. Both the first full run and the later CASE-02 recheck independently verified the requested local edits in the delivered head. In an earlier CASE-02 turn, a transport retry had resent two images. The terminal trace also identified an exhausted CASE-03 edit whose generic no-save reply lacked iteration metadata. That reply now persists the loop outcome, covered by a real Chat-route/PostgreSQL regression. [First full run](../scratch/eval-chat/ws-3a/review-acceptance/verified-scorecard.json) · [CASE-02 and CASE-06 recheck](../scratch/eval-chat/ws-3a/review-final-recheck/verified-scorecard.json).

The earlier CASE-06 trace shows the Home POST reached the tool loop. Repeated repairs to a 5.166667-second source window and an overlapping slowed shot grew the prompt from roughly 50k to 125k tokens. One model request took 214 s and a later inference was still pending at the 720 s stream cutoff. The loop now supplies physical source duration, sends each distinct image once per loop and reserves a minute to close and persist the turn when inference exhausts its budget. In the full rerun, a different failure surfaced when Chrome first painted frame zero before seeking to a requested interior frame. Sparse review now stages that initial source plate. Replaying the saved Home composition against its original TOS media then returned a contact sheet and audio measurements in 1.08 s. [Original Home request and provider timings](../scratch/eval-chat/ws-3a/indexed-acceptance/api.log) · [Earlier eight-case run](../scratch/eval-chat/ws-3a/indexed-acceptance/suite/EVAL_REPORT.md) · [Saved-version review](../scratch/eval-chat/ws-3a/review-acceptance/verified-home-review.json).

The two independent CASE-06 Home rechecks also ended normally at 525 s and 569 s. Both exported the first project and opened its published template with the replacement footage. At that point the model requested an additional H3 generation before saving the replacement. The driver declined it. The regular export cap also blocked the final quote on those attempts. The expanded allowance in the final run removed that test constraint. [Template recheck](../scratch/eval-chat/ws-3a/review-template-recheck/verified-scorecard.json) · [No-narration and export-budget recheck](../scratch/eval-chat/ws-3a/review-brief-recheck/verified-scorecard.json).

On the same 60-second 1080p30 production fixture, six CDP samples with four audio-bus measurements took 1.10 s and a cold full MP4 took 51.00 s (46.2×). A 60 fps smoke fixture sampled 3,600 frames of timeline in 0.45 s. `make test-fast` passed 662 API unit tests, shared-package checks and the Studio typecheck. `make test-render` passed 54 tests. A 60 fps HTTP boundary check sampled frame 17,999 of 18,000, rejected 18,001, and decoded a 61-second inline H.264 MP4 with all 3,660 frames. Targeted Chat, PostgreSQL, migration and browser checks covered save/defer, replay of inline playback, and Stop/release. [60 fps boundary and playback probe](../scratch/eval-chat/ws-3a/review-acceptance/frame-limit-http.json) · [Render measurements](../scratch/eval-chat/ws-3a/review-acceptance/review-performance.json).

After aligning the projected checklist with the state that accepts step updates, **CASE-04 passed all four turns** in a fresh run. Both projects used the original H3 library objects, playback and export in project B survived deletion of project A, and a hard refresh kept the correct head and ledger. [Post-fix CASE-04](../scratch/eval-chat/ws-3a/review-roadmap-recheck/suite/CASE-04/EVAL_REPORT.md) · [Independent wire and billing audit](../scratch/eval-chat/ws-3a/review-roadmap-recheck/verified-scorecard.json).

The scorecard records model iterations, elapsed time, flat tool calls and removals. Complex batches can pass. A repeated failure that stops the loop, an unfinished turn, a repeated image within one model context, a leaked identifier or an unhealthy delivered MP4 fails its own check. For CASE-02, the Turn 3 yellow spans, foreground layering and original voice must survive in the exported head. An added SFX clip can produce a later version.

Start the development stack with the same database, object store and FFmpeg/Chrome configuration as the evaluation process. Set `LLM_TRACE_PATH` to a local JSONL shared by the development API and the scorer to check image delivery at the provider boundary. Use a signed-in evaluation account with credit confirmation set to “Ask”. Set `EVAL_STUDIO_STATE` to a private Playwright storage-state file for that account or set `EVAL_STUDIO_TOKEN` in the local environment. The default API and Studio origins are `http://127.0.0.1:8000` and `http://localhost:3000`. Override them together with `EVAL_LOCAL_API` and `EVAL_STUDIO_ORIGIN` for an isolated stack. CASE-07 inspects Render's on-disk caches and needs to run on its host. For a private loopback HTTPS media fixture, `EVAL_MEDIA_SPKI` takes the base64 SHA-256 fingerprint of that fixture certificate’s public key.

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

Run CASE-06 in an isolated Studio catalog. It opens a Home prompt card, publishes the first cut through the template license gate, then opens that exact template card with a replacement shot. CASE-04 verifies the two originals are bound in both projects before deleting project A, opening the preview and requesting the final export in project B. The default cumulative export allowance is 24 credits per case, or 36 for the three deliveries in CASE-05. Set `EVAL_EXPORT_CREDITS_PER_CASE` to an explicit nonnegative allowance for a funded evaluation account. Every approval still requires an explicit export request and a quote within the remaining allowance. The driver declines paid generation requests. Model inference also consumes provider quota.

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

风格帧的[权限与改稿](../apps/api/test/chat_origin/test_style_frames.py)、[批准与版本](../apps/api/test/chat_origin/test_creative_review.py)和[桌面及手机 Studio](../apps/api/test/e2e_browser/test_style_frame_studio.py)属于隔离工程验证。前两者可替换 PNG，浏览器用脚本化工具请求走真实渲染。外网隔离，临时本地存储。真实[共创旅程](JOURNEYS.md#从一句话到共同审稿和复看)单独起项目，模型自己设计，保留实际交付文件与原始截图。

- **Test contracts, not prompt prose**: Never lock exact prompt wording or internal helper constants; verify observable tool schemas, state transitions, SSE frames, database truth, and Py↔TS parity.
- **Keep Layer 0 DB-free**: Tests under `apps/api/test/unit/` must never request the `database` fixture or make network/browser calls.
- **Enter through `/api/v1/chat` for user flows**: New Chat-Origin features add deterministic coverage under `apps/api/test/chat_origin/` using `full_api_client` + `ScriptedToolClient` + `bind_test_database`.
- **Maintain EN↔ZH parity**: Every new key in `apps/web/src/lib/i18n/locales/en.ts` must mirror into `zh.ts` with identical `{{placeholder}}` names; `parity.test.ts` enforces this on every `make test-web`.

- **Guard the HTTP boundary.** `test/unit/test_chat_origin_http_gate.py` checks each Chat module for an HTTP entry, its explicit layer marker and prohibited internal entry points. It checks every Make command in this guide against the root Makefile.
- **Use Playwright for repeatable user journeys.** Run the independent browser gate for Studio and Chat changes. The fixture builds Studio, signs in through the verification-code API, and replays saved messages after a full reload. Native previews use a private Render process and a loopback HTTPS media origin with a test certificate. The runner checks `E2E_CHROME_PATH`, bundled Chromium, macOS Chrome and Remotion headless shell in order. A missing browser, uncaught page exception or server error fails the test.
- **Use browser agents for exploratory and visual QA.** During development, use `/browser` or `ego` to explore unfamiliar interactions, playback and layout. Inspect the full-page PNGs and `report.json` under `scratch/e2e-audit/<case>/`. Failed browser cases also preserve a Playwright trace. Keep these local diagnostics private because traces can include authenticated requests.
