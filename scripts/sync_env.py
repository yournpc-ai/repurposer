#!/usr/bin/env python3
"""Non-destructively sync missing keys from .env.example into .env.

Default mode is dry-run (prints missing key names only; never reads or prints
secret values). Pass ``--apply`` to append missing keys with their template
defaults/comments to .env without touching any existing entries.
"""

from __future__ import annotations

import argparse
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXAMPLE_PATH = ROOT / ".env.example"
ENV_PATH = ROOT / ".env"


def parse_keys(path: Path) -> set[str]:
    if not path.exists():
        return set()
    keys: set[str] = set()
    for line in path.read_text(encoding="utf-8").splitlines():
        s = line.strip()
        if not s or s.startswith("#") or "=" not in s:
            continue
        keys.add(s.split("=", 1)[0].strip())
    return keys


def collect_missing_blocks(example_path: Path, existing_keys: set[str]) -> tuple[list[str], list[str]]:
    missing_keys: list[str] = []
    out_lines: list[str] = []
    pending_comments: list[str] = []

    for raw in example_path.read_text(encoding="utf-8").splitlines():
        stripped = raw.strip()
        if not stripped:
            pending_comments.clear()
            continue
        if stripped.startswith("#"):
            pending_comments.append(raw)
            continue
        if "=" not in raw:
            continue
        key = raw.split("=", 1)[0].strip()
        if key not in existing_keys:
            if pending_comments:
                if out_lines:
                    out_lines.append("")
                out_lines.extend(pending_comments)
                pending_comments.clear()
            out_lines.append(raw)
            missing_keys.append(key)
        else:
            pending_comments.clear()
    return missing_keys, out_lines


def main() -> int:
    parser = argparse.ArgumentParser(description="Sync missing keys from .env.example into .env")
    parser.add_argument("--apply", action="store_true", help="Append missing keys to .env")
    parser.add_argument("--env", type=Path, default=ENV_PATH, help="Target .env path")
    args = parser.parse_args()

    if not EXAMPLE_PATH.exists():
        print(f"ERROR: {EXAMPLE_PATH} not found")
        return 1

    existing = parse_keys(args.env)
    missing_keys, block = collect_missing_blocks(EXAMPLE_PATH, existing)

    if not missing_keys:
        print(f"OK: {args.env.name} already has all keys from {EXAMPLE_PATH.name}.")
        return 0

    print(f"Missing {len(missing_keys)} key(s) in {args.env.name}:")
    for k in missing_keys:
        print(f"  + {k}")

    if not args.apply:
        print("\nDry run only. Run with --apply (or `make sync-env-apply`) to append these keys safely.")
        return 0

    current = args.env.read_text(encoding="utf-8").rstrip("\n") if args.env.exists() else ""
    sep = "\n\n" if current else ""
    args.env.write_text(f"{current}{sep}" + "\n".join(block) + "\n", encoding="utf-8")
    print(f"\nAppended {len(missing_keys)} missing key(s) to {args.env.name} (existing keys untouched).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
