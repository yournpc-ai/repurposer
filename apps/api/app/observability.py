"""Unified structured logging and cross-service correlation context.

Configures ``structlog`` and stdlib ``logging`` through a single formatter so
``api`` and ``worker`` emit machine-parsable JSON lines in containers (and
readable colored console output on interactive local terminals), with automatic
``request_id`` / ``user_id`` / ``project_id`` / ``conversation_id`` / ``turn_id`` /
``job_id`` propagation via ``structlog.contextvars``.
"""

from __future__ import annotations

import logging
import sys
from contextlib import contextmanager
from typing import Any
from uuid import uuid4

import structlog

_configured_service: str | None = None


def _resolve_json_mode(log_format: str) -> bool:
    fmt = (log_format or "auto").strip().lower()
    if fmt == "json":
        return True
    if fmt == "console":
        return False
    # Auto: structured JSON when stdout is non-interactive (Docker/systemd/CI),
    # colored console when attached to a local developer terminal.
    return not sys.stdout.isatty()


def configure_logging(
    service: str = "api",
    *,
    log_format: str | None = None,
    log_level: str | None = None,
    force: bool = False,
) -> None:
    """Configure structlog + stdlib logging once per process."""
    global _configured_service
    if _configured_service is not None and not force:
        return

    from app.config import settings

    effective_format = log_format if log_format is not None else settings.log_format
    effective_level_name = (log_level if log_level is not None else settings.log_level).upper()
    level = getattr(logging, effective_level_name, logging.INFO)
    use_json = _resolve_json_mode(effective_format)

    def _add_service(_logger: Any, _method_name: str, event_dict: dict[str, Any]) -> dict[str, Any]:
        event_dict.setdefault("service", service)
        return event_dict

    shared_processors: list[Any] = [
        structlog.contextvars.merge_contextvars,
        structlog.stdlib.add_log_level,
        structlog.stdlib.add_logger_name,
        structlog.processors.TimeStamper(fmt="iso", utc=True),
        _add_service,
        structlog.processors.StackInfoRenderer(),
        structlog.processors.format_exc_info,
    ]

    renderer: Any = (
        structlog.processors.JSONRenderer(ensure_ascii=False)
        if use_json
        else structlog.dev.ConsoleRenderer()
    )

    structlog.configure(
        processors=[
            *shared_processors,
            structlog.stdlib.ProcessorFormatter.wrap_for_formatter,
        ],
        logger_factory=structlog.stdlib.LoggerFactory(),
        wrapper_class=structlog.stdlib.BoundLogger,
        cache_logger_on_first_use=True,
    )

    formatter = structlog.stdlib.ProcessorFormatter(
        foreign_pre_chain=shared_processors,
        processors=[
            structlog.stdlib.ProcessorFormatter.remove_processors_meta,
            renderer,
        ],
    )

    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(formatter)

    root = logging.getLogger()
    root.handlers.clear()
    root.addHandler(handler)
    root.setLevel(level)

    # Keep noisy HTTP/driver loggers from drowning out application events.
    for noisy in ("httpx", "httpcore", "botocore", "urllib3", "uvicorn.access"):
        logging.getLogger(noisy).setLevel(max(level, logging.WARNING))

    _configured_service = service


def new_request_id(incoming: str | None = None) -> str:
    """Validate an incoming X-Request-Id or mint a compact correlation ID."""
    if incoming:
        cleaned = "".join(ch for ch in incoming.strip() if ch.isalnum() or ch in "-_.")[:64]
        if cleaned:
            return cleaned
    return uuid4().hex[:12]


def bind_log_context(**fields: Any) -> None:
    """Bind non-None correlation fields into structlog's async-safe contextvars."""
    clean = {k: str(v) for k, v in fields.items() if v is not None and str(v) != ""}
    if clean:
        structlog.contextvars.bind_contextvars(**clean)


def clear_log_context() -> None:
    """Clear all contextvars bound to the current task/request."""
    structlog.contextvars.clear_contextvars()


def get_log_context() -> dict[str, Any]:
    """Return a snapshot of currently bound correlation fields."""
    return dict(structlog.contextvars.get_contextvars())


@contextmanager
def scoped_log_context(**fields: Any):
    """Bind correlation fields for a nested scope and restore previous values on exit."""
    clean = {k: str(v) for k, v in fields.items() if v is not None and str(v) != ""}
    if not clean:
        yield
        return
    previous = structlog.contextvars.get_contextvars()
    prior_values = {k: previous.get(k) for k in clean}
    structlog.contextvars.bind_contextvars(**clean)
    try:
        yield
    finally:
        to_unbind = [k for k, old in prior_values.items() if old is None]
        to_restore = {k: old for k, old in prior_values.items() if old is not None}
        if to_unbind:
            structlog.contextvars.unbind_contextvars(*to_unbind)
        if to_restore:
            structlog.contextvars.bind_contextvars(**to_restore)


def trace_headers(**overrides: Any) -> dict[str, str]:
    """Build correlation HTTP headers for downstream calls (e.g. apps/render)."""
    ctx = structlog.contextvars.get_contextvars()
    merged = {**ctx, **{k: str(v) for k, v in overrides.items() if v is not None and str(v) != ""}}
    mapping = {
        "request_id": "X-Request-Id",
        "project_id": "X-Project-Id",
        "turn_id": "X-Turn-Id",
        "job_id": "X-Job-Id",
    }
    headers: dict[str, str] = {}
    for key, header_name in mapping.items():
        val = merged.get(key)
        if val:
            headers[header_name] = str(val)
    return headers
