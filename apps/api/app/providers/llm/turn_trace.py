"""Per-turn diagnostics: local JSONL/Markdown traces + lightweight production S3/TOS archiving."""
from __future__ import annotations

import asyncio
import json
import os
import re
import time
from collections import defaultdict
from contextlib import asynccontextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any
from urllib.parse import urlsplit, urlunsplit

import structlog

from app.config import settings
from app.metering import current_conversation_trace
from app.providers.llm.trace import _trace_path, _trace_safe

logger = structlog.get_logger("turn_trace")

# Bound in-memory production trace buffers so even a runaway turn never leaks RAM.
_MAX_MEMORY_EVENTS = 500
_MAX_MEMORY_BYTES = 1_500_000
_pending_uploads: set[asyncio.Task[Any]] = set()


@dataclass
class _Collector:
    path: Path | None
    identity: dict[str, str]
    started: float = field(default_factory=time.monotonic)
    iterations: int = 0
    model_starts: dict[str, float] = field(default_factory=dict)
    buffer_lines: list[str] = field(default_factory=list)
    buffer_bytes: int = 0
    buffer_truncated: bool = False
    tool_count: int = 0
    tool_errors: int = 0


_current: ContextVar[_Collector | None] = ContextVar("turn_trace", default=None)


def _storage_archive_enabled() -> bool:
    """Enable lightweight S3/TOS trace archiving in production, never leaking unit tests."""
    if not settings.turn_trace_storage_enabled:
        return False
    if os.environ.get("PYTEST_CURRENT_TEST"):
        return False
    return bool(settings.s3_endpoint_url and settings.s3_bucket_name)


def _storage_key_for(identity: dict[str, str], *, now: datetime | None = None) -> str:
    prefix = (settings.turn_trace_storage_prefix or "_traces/turns").strip("/")
    day = (now or datetime.now(UTC)).strftime("%Y-%m-%d")
    scope = identity.get("project_id") or identity.get("conversation_id") or "unknown"
    turn_id = identity["turn_id"]
    return f"{prefix}/{day}/{scope}/{turn_id}.jsonl"


def collector() -> _Collector | None:
    identity = current_conversation_trace()
    if not identity:
        return None
    root = _trace_path()
    archive_enabled = _storage_archive_enabled()
    if root is None and not archive_enabled:
        return None
    active = _current.get()
    if active is not None and active.identity is identity:
        return active
    conversation, turn = identity["conversation_id"], identity["turn_id"]
    if not all(re.fullmatch(r"[\w-]+", part) for part in (conversation, turn)):
        return None
    local_path = (root.parent / "turns" / conversation / f"{turn}.jsonl") if root is not None else None
    active = _Collector(path=local_path, identity=identity)
    _current.set(active)
    return active


@asynccontextmanager
async def trace_loop():
    """Settle exceptions that bypass the normal ToolLoop result, including cancellation."""
    active = collector()
    try:
        yield
    except BaseException as exc:
        if active is not None:
            finalize_turn_trace(outcome=type(exc).__name__, total_iterations=active.iterations)
        raise


# Messages from an SDK or a tool can contain headers, URLs or media embedded
# in prose. Drop that string before applying the wire tracer's value redactor.
_sensitive = re.compile(
    r"authorization|bearer\s|cookie|(?:api[-_ ]?key|token|secret|password|credential|signature)"
    r"[\"'\s]*[:=]|\bsk-[\w-]+|https?://\S*[?@]|;base64,|[A-Za-z0-9+/]{96,}", re.I,
)


def _scrub(value: Any) -> Any:
    if isinstance(value, dict):
        return {
            k: "<redacted>" if re.search(r"api[-_]?key|token$|secret|password|cookie|authorization", k, re.I)
            else _scrub(v)
            for k, v in value.items()
        }
    if isinstance(value, (tuple, list)):
        return [_scrub(v) for v in value]
    if isinstance(value, str) and _sensitive.search(value):
        return "<redacted>"
    return value


def _memory_safe(value: Any) -> Any:
    """Redaction mirror of _trace_safe when archiving without a local media directory."""
    if isinstance(value, dict):
        return {
            k: "<redacted>" if k.lower() in {"authorization", "cookie", "api_key", "apikey", "token"}
            else _memory_safe(v)
            for k, v in value.items()
        }
    if isinstance(value, list):
        return [_memory_safe(item) for item in value]
    if isinstance(value, str):
        if value.startswith("data:") and ";base64," in value:
            return {"binary_ref": "<omitted>", "bytes": len(value)}
        if value.startswith(("https://", "http://")):
            parts = urlsplit(value)
            if parts.query:
                return urlunsplit((parts.scheme, parts.netloc, parts.path, "", "")) + "?<redacted-query>"
        return value
    return value


def _write(event: str, fields: dict[str, Any]) -> None:
    active = collector()
    if active is None:
        return
    try:
        scrubbed = _scrub({**active.identity, "event": event, "at": datetime.now(UTC).isoformat(), **fields})
        if active.path is not None:
            record = _trace_safe(scrubbed, active.path)
        else:
            record = _memory_safe(scrubbed)
        line = json.dumps(record, ensure_ascii=False)
        if active.path is not None:
            active.path.parent.mkdir(parents=True, exist_ok=True)
            with active.path.open("a", encoding="utf-8") as out:
                out.write(line + "\n")
        if _storage_archive_enabled():
            line_bytes = len(line.encode("utf-8")) + 1
            if (
                len(active.buffer_lines) < _MAX_MEMORY_EVENTS
                and active.buffer_bytes + line_bytes <= _MAX_MEMORY_BYTES
            ):
                active.buffer_lines.append(line)
                active.buffer_bytes += line_bytes
            else:
                active.buffer_truncated = True
    except Exception:
        pass


def record_mid_run_ask(phase, question_id):
    _write("mid_run_ask", {"phase": phase, "question_id": str(question_id)})


def record_prompt_assembly(*, iteration, agent, template_files, context_sources, project_resources, offered_tools, diagnostics=None):
    payload = {k: v for k, v in locals().items() if v is not None or k != "diagnostics"}
    _write("prompt_assembly", payload)


def record_llm_exchange(*, iteration, model_call_id, provider, model, prompt_tokens, cached_tokens,
                        completion_tokens, duration_ms, tool_calls, error=None):
    _write("llm_exchange", locals())


def record_tool_span(*, iteration, tool_call_id, tool_name, args_summary, duration_ms, ok,
                     produced_version=None, produced_output_id=None, sub_steps=None, debug=None, error=None):
    active = collector()
    if active is not None:
        active.tool_count += 1
        if not ok:
            active.tool_errors += 1
    payload = {k: v for k, v in locals().items() if k not in {"active"} and (v is not None or k != "debug")}
    _write("tool_span", payload)


def _markdown(events):
    summaries = [e for e in events if e["event"] == "turn_summary"]
    end = summaries[-1]
    lines = [f"# Turn {end['turn_id']}", ""]
    for key in ("conversation_id", "turn_id", "project_id", "outcome"):
        lines.append(f"- {key}: {end.get(key, '—')}")
    for key in ("duration_ms", "total_iterations"):
        lines.append(f"- {key}: {sum(s[key] for s in summaries)}")

    prompts = [e for e in events if e["event"] == "prompt_assembly"]
    files = dict.fromkeys(f for p in prompts for f in p["template_files"])
    lines += ["", "## Prompt & context", "", "- Templates / skills: " + (", ".join(files) or "—")]
    sizes = defaultdict(list)
    for prompt in prompts:
        for key, size in prompt["context_sources"].items():
            sizes[key].append(size)
    for key, values in sizes.items():
        span = str(min(values)) if min(values) == max(values) else f"{min(values)}–{max(values)}"
        lines.append(f"- {key}: {span} bytes")

    lines += ["", "## Project resources", ""]
    snapshots = [p["project_resources"] for p in prompts if p["project_resources"]]
    if snapshots:
        lines.append("First → last observed")
        for key in dict.fromkeys([*snapshots[0], *snapshots[-1]]):
            first, last = (json.dumps(s.get(key), ensure_ascii=False) for s in (snapshots[0], snapshots[-1]))
            lines.append(f"- {key}: {first}" + (f" → {last}" if first != last else ""))
    else:
        lines.append("No project snapshot observed.")

    # Surface Story x Emotion director spine prominently so visual & audio reviews can inspect it at a glance.
    loaded_skills: list[str] = []
    for p in prompts:
        for sid in (p.get("diagnostics") or {}).get("active_skills") or ():
            if sid not in loaded_skills:
                loaded_skills.append(str(sid))
    proposal_dbg: dict[str, Any] | None = None
    ledger_dbg: dict[str, Any] | None = None
    for e in events:
        if e.get("event") != "tool_span" or not e.get("ok"):
            continue
        dbg = e.get("debug") if isinstance(e.get("debug"), dict) else None
        if not dbg:
            continue
        if e.get("tool_name") == "load_skill":
            sids = dbg.get("skills") or ([dbg["skill"]] if dbg.get("skill") else [])
            for sid in sids:
                if str(sid) not in loaded_skills:
                    loaded_skills.append(str(sid))
        elif e.get("tool_name") == "submit_proposal":
            proposal_dbg = dbg
        elif e.get("tool_name") == "freeze_director_ledger":
            ledger_dbg = dbg
    fallback_ledger = next(
        (
            p["diagnostics"]["director_ledger"]
            for p in reversed(prompts)
            if isinstance((p.get("diagnostics") or {}).get("director_ledger"), dict)
        ),
        None,
    )
    if loaded_skills or proposal_dbg or ledger_dbg or fallback_ledger:
        lines += ["", "## Story & Emotion (Director Spine)", ""]
        if loaded_skills:
            lines.append("- Active skills: " + ", ".join(loaded_skills))
        if proposal_dbg:
            lines.append(
                f"- Proposal: {proposal_dbg.get('title') or '—'} "
                f"(id={proposal_dbg.get('document_id') or '—'}, chars={proposal_dbg.get('content_chars', 0)}, "
                f"frames={proposal_dbg.get('frame_count', 0)})"
            )
            if proposal_dbg.get("headings"):
                lines.append("  - Outline: " + " | ".join(str(h) for h in proposal_dbg["headings"]))
        active_ledger = ledger_dbg or fallback_ledger
        if active_ledger:
            lines.append(f"- Rhythm axis (Story × Emotion): {active_ledger.get('rhythm_axis') or '—'}")
            lines.append(f"- Style anchor: {active_ledger.get('style_anchor') or '—'}")
            scenes = active_ledger.get("scenes") if isinstance(active_ledger.get("scenes"), list) else []
            if scenes:
                lines.append(f"- Scenes ({len(scenes)}):")
                for idx, sc in enumerate(scenes, 1):
                    win = f"[{sc['time_window']}] " if sc.get("time_window") else ""
                    mode = f" ({sc['staging_mode']})" if sc.get("staging_mode") else ""
                    tr = f" → {sc['transition']}" if sc.get("transition") else ""
                    lines.append(f"  {idx}. {win}{sc.get('scene', '—')}{mode}: {sc.get('materials', '—')}{tr}")
            elif active_ledger.get("scene_count"):
                modes = active_ledger.get("staging_modes") or []
                lines.append(
                    f"- Scenes: {active_ledger['scene_count']}"
                    + (f" (modes={', '.join(str(m) for m in modes)})" if modes else "")
                )

    lines += ["", "## Call flow", ""]
    previous = None
    last_printed_ledger: dict[str, Any] | None = None
    for e in events:
        if e["event"] == "turn_summary":
            lines.append(f"- End: {e['outcome']} ({e['duration_ms']} ms)")
            previous = None
            continue
        iteration = e.get("iteration")
        if previous is None or iteration != previous or e["event"] == "prompt_assembly":
            lines.append(f"- iter {iteration if iteration is not None else '—'}")
        previous = iteration
        if e["event"] == "llm_exchange":
            calls = ", ".join(c["name"] for c in e["tool_calls"] if c.get("name"))
            lines.append(f"  - {e['model']}: prompt_tokens={e['prompt_tokens']}, cached_tokens={e['cached_tokens']}"
                         f" ({e['duration_ms']} ms)" + (f" → {calls}" if calls else ""))
        elif e["event"] == "prompt_assembly" and e.get("diagnostics"):
            diag_view = dict(e["diagnostics"])
            cur_ledger = diag_view.get("director_ledger")
            if isinstance(cur_ledger, dict):
                if cur_ledger == last_printed_ledger:
                    diag_view.pop("director_ledger", None)
                else:
                    last_printed_ledger = cur_ledger
            lines.append(f"  - assembly_diagnostics: {json.dumps(diag_view, ensure_ascii=False)}")
        elif e["event"] == "tool_span":
            lines.append(f"  - {e['tool_name']} ({e['duration_ms']} ms): {'ok' if e['ok'] else 'failed'}")
            for key in ("produced_version", "produced_output_id", "debug", "sub_steps"):
                if e.get(key):
                    lines.append(f"    - {key}: {json.dumps(e[key], ensure_ascii=False)}")
        if e.get("error"):
            lines.append("    - " + json.dumps(e["error"], ensure_ascii=False))
    return "\n".join(lines) + "\n"


async def _upload_trace_bytes(key: str, payload: bytes) -> None:
    try:
        from app.providers import storage

        await storage.save(key, payload, content_type="application/x-ndjson")
    except Exception as exc:  # noqa: BLE001 — telemetry must never affect user turns
        logger.warning("turn_trace_archive_failed", trace_key=key, error=type(exc).__name__)


def _schedule_storage_archive(key: str, payload: bytes) -> bool:
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return False
    task = loop.create_task(_upload_trace_bytes(key, payload))
    _pending_uploads.add(task)
    task.add_done_callback(_pending_uploads.discard)
    return True


def finalize_turn_trace(*, outcome, total_iterations, credits_delta=None):
    active = collector()
    if active is None:
        return
    duration_ms = int((time.monotonic() - active.started) * 1000)
    try:
        _write("turn_summary", {
            "outcome": outcome,
            "total_iterations": total_iterations,
            "duration_ms": duration_ms,
            "credits_delta": credits_delta,
            "tool_count": active.tool_count,
            "tool_errors": active.tool_errors,
            **({"truncated": True} if active.buffer_truncated else {}),
        })
        if active.path is not None:
            # A resumed turn may already have events from an earlier worker/process.
            with active.path.open(encoding="utf-8") as source:
                events = []
                for line in source:
                    try:
                        events.append(json.loads(line))
                    except ValueError:
                        continue
            markdown = _markdown(events)
            with TemporaryDirectory(dir=active.path.parent) as tmp:
                draft = Path(tmp) / "summary.md"
                draft.write_text(markdown, encoding="utf-8")
                draft.replace(active.path.with_suffix(".summary.md"))

        trace_key: str | None = None
        if _storage_archive_enabled() and active.buffer_lines:
            trace_key = _storage_key_for(active.identity)
            payload = ("\n".join(active.buffer_lines) + "\n").encode("utf-8")
            _schedule_storage_archive(trace_key, payload)

        logger.info(
            "turn_trace_finished",
            outcome=outcome,
            total_iterations=total_iterations,
            duration_ms=duration_ms,
            tool_count=active.tool_count,
            tool_errors=active.tool_errors,
            credits_delta=credits_delta,
            trace_key=trace_key,
        )
    except Exception:
        pass
    finally:
        _current.set(None)
