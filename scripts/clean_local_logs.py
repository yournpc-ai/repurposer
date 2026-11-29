#!/usr/bin/env python3
"""Clean local LLM trace artifacts and truncate dev server logs.

Safe by default:
- Dry-run unless ``--yes`` is passed.
- Active dev logs (``/tmp/rep-*.log``) are truncated in place so running
  ``./scripts/dev.sh`` processes keep writing without broken file descriptors.
- Never removes git-tracked files.

Usage (from repo root):
    python3 scripts/clean_local_logs.py                   # dry-run preview
    python3 scripts/clean_local_logs.py --yes             # clean traces + truncate /tmp/rep-*.log
    python3 scripts/clean_local_logs.py --yes --traces-only
    python3 scripts/clean_local_logs.py --yes --logs-only
    python3 scripts/clean_local_logs.py --yes --all-artifacts
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
ARTIFACTS_DIR = REPO_ROOT / "artifacts"
DEV_LOG_FILES = (
    Path("/tmp/rep-api.log"),
    Path("/tmp/rep-worker.log"),
    Path("/tmp/rep-render.log"),
    Path("/tmp/rep-web.log"),
)
TRACE_SUFFIXES = (".jsonl", ".summary.md", ".log")


def _fmt_bytes(n: int) -> str:
    value = float(n)
    for unit in ("B", "KB", "MB", "GB"):
        if value < 1024 or unit == "GB":
            return f"{value:.0f} {unit}" if unit == "B" else f"{value:.1f} {unit}"
        value /= 1024
    return f"{value:.1f} GB"


def _read_env_trace_paths() -> list[Path]:
    """Read LLM_TRACE_PATH / MINIMAX_JOURNEY_TRACE from env or .env."""
    raw_values: list[str] = []
    for key in ("LLM_TRACE_PATH", "MINIMAX_JOURNEY_TRACE"):
        if val := os.environ.get(key, "").strip():
            raw_values.append(val)

    env_file = REPO_ROOT / ".env"
    if env_file.is_file():
        for line in env_file.read_text(encoding="utf-8", errors="ignore").splitlines():
            stripped = line.strip()
            if not stripped or stripped.startswith("#") or "=" not in stripped:
                continue
            key, val = stripped.split("=", 1)
            if key.strip() in ("LLM_TRACE_PATH", "MINIMAX_JOURNEY_TRACE"):
                cleaned = val.strip().strip('"').strip("'")
                if cleaned:
                    raw_values.append(cleaned)

    paths: list[Path] = []
    seen: set[Path] = set()
    for raw in raw_values:
        p = Path(raw)
        if not p.is_absolute():
            p = (REPO_ROOT / p).resolve()
        else:
            p = p.resolve()
        if p not in seen:
            seen.add(p)
            paths.append(p)
    return paths


def _git_tracked_files() -> set[Path]:
    try:
        out = subprocess.check_output(
            ["git", "ls-files", "-z"],
            cwd=REPO_ROOT,
            stderr=subprocess.DEVNULL,
        )
        return {(REPO_ROOT / entry).resolve() for entry in out.decode("utf-8", errors="ignore").split("\0") if entry}
    except Exception:
        return set()


def _dir_size(path: Path) -> tuple[int, int]:
    files = 0
    total = 0
    if path.is_file():
        return 1, path.stat().st_size
    if path.is_dir():
        for item in path.rglob("*"):
            if item.is_file():
                files += 1
                total += item.stat().st_size
    return files, total


def _is_within_repo(path: Path) -> bool:
    try:
        path.resolve().relative_to(REPO_ROOT.resolve())
        return True
    except ValueError:
        return False


def _collect_trace_targets(all_artifacts: bool, tracked: set[Path]) -> list[Path]:
    targets: list[Path] = []
    seen: set[Path] = set()

    def _add(p: Path) -> None:
        rp = p.resolve()
        if not rp.exists() or rp in seen:
            return
        if not _is_within_repo(rp):
            return
        if rp.is_file() and rp in tracked:
            return
        seen.add(rp)
        targets.append(rp)

    for trace_file in _read_env_trace_paths():
        _add(trace_file)
        turns_dir = trace_file.parent / "turns"
        if turns_dir.is_dir():
            _add(turns_dir)

    if ARTIFACTS_DIR.is_dir():
        # Always include any turns/ directories under artifacts/
        for turns_dir in ARTIFACTS_DIR.rglob("turns"):
            if turns_dir.is_dir():
                _add(turns_dir)
        # Always include provider-exchange.jsonl files under artifacts/
        for trace_file in ARTIFACTS_DIR.rglob("provider-exchange.jsonl"):
            if trace_file.is_file():
                _add(trace_file)
        if all_artifacts:
            for item in ARTIFACTS_DIR.rglob("*"):
                if item.is_file() and item.name.endswith(TRACE_SUFFIXES):
                    if not any(parent in seen for parent in item.parents):
                        _add(item)

    # Filter out any child whose parent directory is already scheduled for deletion
    dir_targets = {t for t in targets if t.is_dir()}
    return [t for t in targets if not any(parent in dir_targets for parent in t.parents)]


def _prune_empty_dirs(root: Path) -> None:
    if not root.is_dir():
        return
    for d in sorted((p for p in root.rglob("*") if p.is_dir()), key=lambda p: len(p.parts), reverse=True):
        try:
            next(d.iterdir())
        except StopIteration:
            d.rmdir()


def main() -> None:
    parser = argparse.ArgumentParser(description="Clean local LLM trace artifacts and truncate dev logs.")
    parser.add_argument("--yes", action="store_true", help="Actually clean files (dry-run by default).")
    parser.add_argument("--traces-only", action="store_true", help="Only remove local LLM trace files/dirs.")
    parser.add_argument("--logs-only", action="store_true", help="Only truncate /tmp/rep-*.log files.")
    parser.add_argument(
        "--all-artifacts",
        action="store_true",
        help="Also remove all untracked *.jsonl / *.summary.md / *.log files under artifacts/.",
    )
    args = parser.parse_args()
    if args.traces_only and args.logs_only:
        parser.error("--traces-only and --logs-only are mutually exclusive")

    do_traces = not args.logs_only
    do_logs = not args.traces_only
    tracked = _git_tracked_files()

    trace_targets = _collect_trace_targets(args.all_artifacts, tracked) if do_traces else []
    log_targets = [p for p in DEV_LOG_FILES if p.is_file() and p.stat().st_size > 0] if do_logs else []

    if not trace_targets and not log_targets:
        print("Already clean — no local trace artifacts or non-empty dev logs found.")
        return

    total_files = 0
    total_bytes = 0

    if trace_targets:
        print("LLM trace targets (remove):")
        for target in trace_targets:
            n_files, n_bytes = _dir_size(target)
            total_files += n_files
            total_bytes += n_bytes
            rel = target.relative_to(REPO_ROOT)
            kind = "dir " if target.is_dir() else "file"
            print(f"  [{kind}] {rel}  ({n_files} files, {_fmt_bytes(n_bytes)})")

    if log_targets:
        print("Dev server logs (truncate in place — safe while dev.sh is running):")
        for log_file in log_targets:
            size = log_file.stat().st_size
            total_files += 1
            total_bytes += size
            print(f"  [log ] {log_file}  ({_fmt_bytes(size)})")

    print(f"\nTotal reclaimable: {total_files} files, {_fmt_bytes(total_bytes)}")

    if not args.yes:
        print("\nDRY-RUN — pass --yes to execute.")
        return

    for target in trace_targets:
        if target.is_dir():
            # Respect any tracked file inside a dir just in case
            has_tracked = any(f.resolve() in tracked for f in target.rglob("*") if f.is_file())
            if has_tracked:
                for f in target.rglob("*"):
                    if f.is_file() and f.resolve() not in tracked:
                        f.unlink()
                _prune_empty_dirs(target)
            else:
                shutil.rmtree(target)
        elif target.is_file():
            target.unlink()

    for log_file in log_targets:
        with log_file.open("r+b") as fh:
            fh.truncate(0)

    print("Done — local traces removed and dev logs truncated cleanly.")


if __name__ == "__main__":
    main()
