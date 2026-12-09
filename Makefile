.PHONY: test-fast test-shared test-chat test-infra test-api test-web test-render test-all test-e2e eval-chat eval-list clean-logs sync-env sync-env-apply

PYTEST_RUN = cd apps/api && uv run --extra dev python scripts/run_pytest.py

# Layer 0: Pure API unit/parity contracts + shared TS packages + Web typecheck
test-fast: test-shared
	@cd apps/api && uv run --extra dev ruff check --select F823,F811 app/
	@$(PYTEST_RUN) test/unit -m unit -q
	@pnpm --dir apps/web exec tsc --noEmit

test-shared:
	@pnpm --dir packages/video-spec test
	@pnpm --dir packages/sound-engine test
	@pnpm --dir packages/html-runtime-contract typecheck
	@pnpm --dir packages/html-runtime-contract test
	@pnpm --dir packages/motion-math typecheck
	@pnpm --dir packages/motion-math test

# Layer 1A: Flagship Chat-Origin deterministic integration suite (real PG + ASGI /api/v1/chat)
test-chat:
	@$(PYTEST_RUN) test/chat_origin -m chat_origin -q

# Layer 1B: Infrastructure & platform contracts (CAS store, storage, migrations, jobs, settings)
test-infra:
	@$(PYTEST_RUN) test/infra -m infra -q

# Full API deterministic suite (Layer 0 + Layer 1A + Layer 1B)
test-api:
	@$(PYTEST_RUN) test/unit test/chat_origin test/infra -q

# Layer 2: Frontend Studio typecheck + Vitest (includes EN<->ZH i18n parity)
test-web:
	@pnpm --dir apps/web exec tsc --noEmit
	@pnpm --dir apps/web test

# Layer 2: Render service typecheck + Node test suite
# For test-render and test-all, set ROOKIE_FFMPEG, ROOKIE_FFPROBE and ROOKIE_CHROME
# to absolute executable paths when the binaries are outside the default search paths.
test-render:
	@pnpm --dir apps/render typecheck
	@pnpm --dir apps/render test

# Layer 2.5: deterministic Chromium + Studio + FastAPI + PostgreSQL
test-e2e:
	@$(PYTEST_RUN) test/e2e_browser -m e2e_browser -v

# Full monorepo deterministic gate (zero live LLM calls, zero paid media IO)
test-all: test-api test-shared test-render test-web

# Layer 3: Reusable Live Chat-Origin Audiovisual Eval Harness (real LLM, development API + worker + owner-scoped storage)
SCENARIO ?= CASE-01
OUT_DIR ?= scratch/eval-chat/$(SCENARIO)

eval-list:
	@cd apps/api && uv run python scripts/eval_chat_e2e.py --list-scenarios

eval-chat:
	@cd apps/api && uv run --extra dev python scripts/eval_chat_e2e.py --scenario "$(SCENARIO)" --out-dir "$(abspath $(OUT_DIR))" $(if $(FIXTURES),--fixtures "$(abspath $(FIXTURES))")

# Local hygiene: preview/clean LLM trace files & truncate /tmp/rep-*.log safely
clean-logs:
	@python3 scripts/clean_local_logs.py --yes

# Env sync: preview or non-destructively append missing .env.example keys into .env
sync-env:
	@python3 scripts/sync_env.py

sync-env-apply:
	@python3 scripts/sync_env.py --apply
