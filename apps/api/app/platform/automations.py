"""Rookie Native Automations Engine — cloud credits & Desktop BYOK execution + email delivery.

Allows Rookie's scheduled automation system (daily leads, daily ops/review reports, and general
scheduled tasks) to run completely independently of any external host CLI:
- Rookie Cloud models (`MiniMax-M4`, `DeepSeek-Flash`, etc.): runs Rookie's native tool loop
  and meters exact token cost to the user's Rookie wallet.
- Desktop BYOK models (`local:anthropic:*`, `local:openai:*`, `local:gemini:*`, etc.): runs the
  exact same Rookie tool loop while routing final LLM HTTP calls through Desktop Keychain WS Relay
  at 0 Rookie credits.
"""

from __future__ import annotations

import asyncio
import html
import json
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Literal
from uuid import UUID

import structlog
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from httpx import AsyncClient, HTTPStatusError
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from app.config import settings
from app.dependencies import DBDep, get_current_user_required
from app.metering import collect_execution_cost
from app.models.database import AsyncSessionLocal
from app.models.tables import Output, Project, User
from app.platform import studio_mcp
from app.platform.billing import charge_chat_tokens, peek_balance
from app.platform.email import RESEND_API_URL
from app.providers.llm import get_llm_client, price_text_tokens
from app.providers.llm.base import (
    LLMError,
    bind_chat_model,
    bind_reasoning_effort,
    parse_local_chat_model,
    validate_chat_model,
)
from app.tools.research.web import fetch_text, web_search

logger = structlog.get_logger()
automations_router = APIRouter()

AutomationKind = Literal["leads", "daily_report", "general"]

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class AutomationRunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: AutomationKind = "general"
    prompt: str = Field(..., min_length=1, max_length=16000)
    model: str | None = Field(default=None, max_length=160)
    day: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    local_context: dict[str, Any] | None = None
    max_iterations: int = Field(default=10, ge=1, le=20)
    run_id: str | None = Field(default=None, max_length=64)


class DeliverEmailRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    subject: str = Field(..., min_length=1, max_length=180)
    markdown: str = Field(..., min_length=1, max_length=100000)
    to_email: str | None = Field(default=None, max_length=254)


_BASE_TOOLS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "search_web",
            "description": (
                "Search the public web for recent product launches, Show HN, Product Hunt, Reddit, "
                "Indie Hackers, DEV.to, or factual research."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Search query string."},
                    "max_results": {"type": "integer", "minimum": 1, "maximum": 12, "default": 8},
                },
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_web_page",
            "description": "Fetch and read the clean readable text of a public HTTP(S) webpage.",
            "parameters": {
                "type": "object",
                "properties": {
                    "url": {"type": "string", "description": "Public http(s) URL to read."},
                },
                "required": ["url"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_user_projects",
            "description": (
                "List the signed-in user's Rookie Studio projects (optionally filtered to a YYYY-MM-DD day)."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "day": {"type": "string", "description": "Optional YYYY-MM-DD date filter."},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 50, "default": 20},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_user_outputs",
            "description": (
                "List the signed-in user's exported Rookie video outputs (optionally filtered to a YYYY-MM-DD day)."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "day": {"type": "string", "description": "Optional YYYY-MM-DD date filter."},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 50, "default": 20},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_rookie_skills",
            "description": "List Rookie's built-in directing and video-craft skills.",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_stock_media",
            "description": "Search royalty-free stock photos and videos for reference or planning.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string"},
                    "media_type": {"type": "string", "enum": ["any", "video", "image"], "default": "any"},
                    "orientation": {"type": "string", "enum": ["any", "landscape", "portrait", "square"], "default": "any"},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 10, "default": 6},
                },
                "required": ["query"],
            },
        },
    },
]

_EMIT_LEADS_TOOL: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": "emit_leads",
        "description": (
            "Submit the final verified list of curated founder promotion leads. "
            "Call this tool ONCE when you have finished researching and verifying all leads."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "leads": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "productName": {"type": "string"},
                            "platform": {"type": "string"},
                            "postUrl": {"type": "string"},
                            "websiteUrl": {"type": "string"},
                            "publishedAt": {"type": "string"},
                            "commentCount": {"type": "integer"},
                            "visualAngle": {"type": "string"},
                            "commentDraft": {"type": "string"},
                            "composerPrompt": {"type": "string"},
                        },
                        "required": ["productName", "postUrl", "commentDraft", "composerPrompt"],
                    },
                },
                "summary": {
                    "type": "string",
                    "description": "Short 1-2 sentence summary of today's scouting run.",
                },
            },
            "required": ["leads"],
        },
    },
}


def _sse(event: str, data: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def _system_prompt(kind: AutomationKind, day: str) -> str:
    if kind == "leads":
        return (
            f"You are Rookie's autonomous growth-scouting agent. Today is {day}.\n"
            "Use `search_web` and `get_web_page` to find fresh, real founder product launches and "
            "verify each post URL and product website before including it.\n"
            "Never fabricate URLs or metrics. When ready, call `emit_leads` with the verified structured leads."
        )
    if kind == "daily_report":
        return (
            f"You are Rookie's daily review & operations briefing assistant. Target report date: {day}.\n"
            "Synthesize all provided local desktop ledger data (leads scouted, videos created, manual comments posted, "
            "optional local Git commits) together with Rookie cloud projects and exported videos "
            "(call `list_user_projects` and `list_user_outputs` to get real cloud activity).\n"
            "Output a clean, executive-ready Markdown daily report with concrete numbers, clickable links, "
            "highlights, and 2-3 actionable priorities for tomorrow. Write in the language of the user's prompt."
        )
    return (
        f"You are Rookie's scheduled automation agent. Today is {day}.\n"
        "Use the available Rookie tools (`search_web`, `get_web_page`, `list_user_projects`, `list_user_outputs`, "
        "`list_rookie_skills`, `search_stock_media`) to thoroughly complete the scheduled task and produce a "
        "clear, structured Markdown report with verified links and next steps."
    )


async def _exec_tool(user_id: UUID, name: str, args: dict[str, Any]) -> str:
    try:
        if name == "search_web":
            query = str(args.get("query") or "").strip()
            if not query:
                return json.dumps({"error": "query is required"})
            limit = int(args.get("max_results") or 8)
            hits = await web_search(query, max_results=max(1, min(12, limit)))
            return json.dumps({"query": query, "results": hits}, ensure_ascii=False)

        if name == "get_web_page":
            url = str(args.get("url") or "").strip()
            if not url.startswith(("http://", "https://")):
                return json.dumps({"error": "valid http(s) url is required"})
            text = await fetch_text(url)
            if not text:
                return json.dumps({"url": url, "error": "unreachable or no readable text"})
            return json.dumps({"url": url, "text": text}, ensure_ascii=False)

        if name == "list_user_projects":
            day_filter = str(args.get("day") or "").strip() or None
            limit = max(1, min(50, int(args.get("limit") or 20)))
            async with AsyncSessionLocal() as db:
                stmt = (
                    select(Project)
                    .where(Project.user_id == user_id)
                    .order_by(Project.updated_at.desc())
                    .limit(limit)
                )
                rows = (await db.scalars(stmt)).all()
            items = []
            for p in rows:
                created_day = p.created_at.strftime("%Y-%m-%d") if p.created_at else None
                updated_day = p.updated_at.strftime("%Y-%m-%d") if p.updated_at else None
                if day_filter and created_day != day_filter and updated_day != day_filter:
                    continue
                items.append(
                    {
                        "id": str(p.id),
                        "title": p.title,
                        "status": p.status,
                        "language": p.language,
                        "created_at": p.created_at.isoformat() if p.created_at else None,
                        "updated_at": p.updated_at.isoformat() if p.updated_at else None,
                    }
                )
            return json.dumps({"projects": items, "count": len(items)}, ensure_ascii=False)

        if name == "list_user_outputs":
            day_filter = str(args.get("day") or "").strip() or None
            limit = max(1, min(50, int(args.get("limit") or 20)))
            async with AsyncSessionLocal() as db:
                stmt = (
                    select(Output)
                    .join(Project, Output.project_id == Project.id)
                    .where(Project.user_id == user_id)
                    .order_by(Output.created_at.desc())
                    .limit(limit)
                )
                rows = (await db.scalars(stmt)).all()
            items = []
            for o in rows:
                created_day = o.created_at.strftime("%Y-%m-%d") if o.created_at else None
                if day_filter and created_day != day_filter:
                    continue
                payload = o.payload if isinstance(o.payload, dict) else {}
                items.append(
                    {
                        "id": str(o.id),
                        "project_id": str(o.project_id),
                        "type": o.type,
                        "status": o.status,
                        "name": payload.get("name"),
                        "duration_seconds": payload.get("duration_seconds") or payload.get("duration"),
                        "created_at": o.created_at.isoformat() if o.created_at else None,
                    }
                )
            return json.dumps({"outputs": items, "count": len(items)}, ensure_ascii=False)

        if name == "list_rookie_skills":
            return json.dumps(studio_mcp.list_skills(), ensure_ascii=False)

        if name == "search_stock_media":
            stock_args = studio_mcp.SearchStockArgs(
                query=str(args.get("query") or ""),
                media_type=args.get("media_type") or "any",
                orientation=args.get("orientation") or "any",
                limit=max(1, min(10, int(args.get("limit") or 6))),
            )
            res = await studio_mcp.search_stock_tool(stock_args)
            return json.dumps(res, ensure_ascii=False)

        return json.dumps({"error": f"Unknown tool: {name}"})
    except Exception as exc:
        return json.dumps({"error": f"Tool {name} failed: {str(exc)[:300]}"}, ensure_ascii=False)


def _try_parse_json_leads(text: str) -> dict[str, Any] | None:
    stripped = text.strip()
    if not stripped:
        return None
    fenced = re.search(r"```(?:json)?\s*([\s\S]+?)\s*```", stripped)
    candidate = fenced.group(1) if fenced else stripped
    try:
        parsed = json.loads(candidate)
        if isinstance(parsed, dict) and isinstance(parsed.get("leads"), list):
            return parsed
        if isinstance(parsed, list):
            return {"leads": parsed}
    except Exception:
        return None
    return None


@automations_router.post("/run")
async def run_automation(
    body: AutomationRunRequest,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
):
    """Run a Rookie scheduled automation using Rookie cloud credits or Desktop BYOK key (SSE stream)."""
    effective_model = (body.model or "").strip() or settings.llm_model or "DeepSeek-Flash"
    try:
        validate_chat_model(effective_model)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    is_byok = parse_local_chat_model(effective_model) is not None
    if not is_byok:
        balance = await peek_balance(db, current_user.id)
        if balance <= 0:
            raise HTTPException(
                status_code=402,
                detail="Insufficient Rookie credits to run cloud automation. Top up credits or switch to a local BYOK / CLI model.",
            )

    day = body.day or datetime.now(timezone.utc).strftime("%Y-%m-%d")
    run_id = (body.run_id or "").strip() or f"auto_{uuid.uuid4().hex[:16]}"
    user_id = current_user.id
    tools = [*_BASE_TOOLS, _EMIT_LEADS_TOOL] if body.kind == "leads" else list(_BASE_TOOLS)

    user_parts = [body.prompt.strip()]
    if body.local_context:
        ctx_json = json.dumps(body.local_context, ensure_ascii=False)
        if len(ctx_json) > 40000:
            ctx_json = ctx_json[:40000] + "...[truncated]"
        user_parts.append(f"\n\n[Desktop Local Context for {day}]\n```json\n{ctx_json}\n```")
    user_message = "\n".join(user_parts)

    async def event_stream():
        queue: asyncio.Queue[str | None] = asyncio.Queue()

        async def worker():
            total_prompt = 0
            total_completion = 0
            total_cached = 0
            final_text = ""
            structured: dict[str, Any] | None = None

            try:
                with (
                    collect_execution_cost() as cost_meter,
                    bind_chat_model(effective_model, user_id=user_id),
                    bind_reasoning_effort("medium"),
                ):
                    client = get_llm_client()
                    await queue.put(
                        _sse(
                            "start",
                            {
                                "provider": "byok" if is_byok else "rookie-cloud",
                                "model": effective_model,
                                "run_id": run_id,
                            },
                        )
                    )

                    messages: list[dict[str, Any]] = [
                        {"role": "system", "content": _system_prompt(body.kind, day)},
                        {"role": "user", "content": user_message},
                    ]

                    for _step in range(body.max_iterations):
                        step_text_parts: list[str] = []

                        async def on_delta(delta: str):
                            if delta:
                                step_text_parts.append(delta)
                                await queue.put(_sse("text", {"delta": delta}))

                        gen = await client.generate_stream_with_tools(
                            messages=messages,
                            tools=tools,
                            on_delta=on_delta,
                        )

                        step_text = "".join(step_text_parts) or (gen.content or "")
                        if step_text:
                            final_text = step_text

                        if not gen.tool_calls:
                            break

                        assistant_msg = gen.assistant_message or {
                            "role": "assistant",
                            "content": gen.content or "",
                            "tool_calls": [
                                {
                                    "id": tc.id,
                                    "type": "function",
                                    "function": {
                                        "name": tc.name,
                                        "arguments": json.dumps(tc.arguments, ensure_ascii=False),
                                    },
                                }
                                for tc in gen.tool_calls
                            ],
                        }
                        messages.append(assistant_msg)

                        terminal_hit = False
                        for tc in gen.tool_calls:
                            await queue.put(_sse("tool", {"name": tc.name, "input": tc.arguments}))
                            if tc.name == "emit_leads":
                                raw_leads = tc.arguments.get("leads") if isinstance(tc.arguments, dict) else []
                                structured = {"leads": raw_leads if isinstance(raw_leads, list) else []}
                                summary = tc.arguments.get("summary") if isinstance(tc.arguments, dict) else None
                                if isinstance(summary, str) and summary.strip():
                                    final_text = summary.strip()
                                    await queue.put(_sse("text", {"delta": f"\n{final_text}"}))
                                terminal_hit = True
                                break
                            obs = await _exec_tool(user_id, tc.name, tc.arguments if isinstance(tc.arguments, dict) else {})
                            messages.append(
                                {
                                    "role": "tool",
                                    "tool_call_id": tc.id,
                                    "content": obs,
                                }
                            )
                        if terminal_hit:
                            break

                    total_prompt = int(cost_meter.accrued.get("prompt_tokens") or 0)
                    total_completion = int(cost_meter.accrued.get("completion_tokens") or 0)
                    total_cached = int(cost_meter.accrued.get("cached_tokens") or 0)
                    metered_usd = cost_meter.accrued.get("token_cost_usd")

                if body.kind == "leads" and structured is None:
                    structured = _try_parse_json_leads(final_text)

                credits_charged = 0
                cost_usd = 0.0
                if not is_byok and (total_prompt > 0 or total_completion > 0):
                    cost_usd = (
                        float(metered_usd)
                        if metered_usd is not None
                        else price_text_tokens(
                            total_prompt,
                            total_completion,
                            cached_tokens=total_cached,
                            provider=cost_meter.accrued.get("provider") or getattr(client, "provider", None),
                            model=effective_model,
                        )
                    )
                    async with AsyncSessionLocal() as bill_db:
                        credits_charged = await charge_chat_tokens(
                            bill_db,
                            user_id=user_id,
                            turn_id=run_id,
                            cost_usd=cost_usd,
                            prompt_tokens=total_prompt,
                            completion_tokens=total_completion,
                            cached_tokens=total_cached,
                            model=effective_model,
                            billing_phase="automation",
                        )
                        await bill_db.commit()

                await queue.put(
                    _sse(
                        "result",
                        {
                            "text": final_text,
                            "structured": structured,
                            "usage": {
                                "inputTokens": total_prompt,
                                "outputTokens": total_completion,
                                "costUsd": round(cost_usd, 6),
                                "creditsCharged": credits_charged,
                            },
                        },
                    )
                )
            except LLMError as exc:
                await queue.put(_sse("error", {"message": str(exc)[:600]}))
            except Exception as exc:
                logger.exception("automation_run_failed", run_id=run_id, user_id=str(user_id))
                await queue.put(_sse("error", {"message": f"Automation execution failed: {str(exc)[:400]}"}))
            finally:
                await queue.put(None)

        task = asyncio.create_task(worker())
        try:
            while True:
                item = await queue.get()
                if item is None:
                    break
                yield item
        finally:
            if not task.done():
                task.cancel()

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-store",
            "X-Accel-Buffering": "no",
        },
    )


def _markdown_to_simple_html(md: str) -> str:
    """Minimal safe HTML renderer for daily report emails (escapes all raw HTML)."""
    lines = md.splitlines()
    out: list[str] = []
    in_list = False
    for raw in lines:
        line = raw.rstrip()
        if not line.strip():
            if in_list:
                out.append("</ul>")
                in_list = False
            continue
        esc = html.escape(line)
        esc = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", esc)
        esc = re.sub(r"`([^`]+)`", r"<code style='background:#f3f4f6;padding:1px 4px;border-radius:3px'>\1</code>", esc)
        esc = re.sub(
            r"\[([^\]]+)\]\((https?://[^)\s]+)\)",
            r"<a href='\2' style='color:#111827;text-decoration:underline'>\1</a>",
            esc,
        )
        if line.startswith("### "):
            if in_list:
                out.append("</ul>")
                in_list = False
            out.append(f"<h3 style='margin:16px 0 6px;font-size:15px'>{esc[4:]}</h3>")
        elif line.startswith("## "):
            if in_list:
                out.append("</ul>")
                in_list = False
            out.append(f"<h2 style='margin:20px 0 8px;font-size:17px;border-bottom:1px solid #e5e7eb;padding-bottom:4px'>{esc[3:]}</h2>")
        elif line.startswith("# "):
            if in_list:
                out.append("</ul>")
                in_list = False
            out.append(f"<h1 style='margin:0 0 12px;font-size:20px'>{esc[2:]}</h1>")
        elif line.lstrip().startswith(("- ", "* ")):
            if not in_list:
                out.append("<ul style='margin:6px 0 12px;padding-left:20px'>")
                in_list = True
            body_text = esc.lstrip()[2:]
            out.append(f"<li style='margin:4px 0;line-height:1.5'>{body_text}</li>")
        else:
            if in_list:
                out.append("</ul>")
                in_list = False
            out.append(f"<p style='margin:6px 0;line-height:1.6'>{esc}</p>")
    if in_list:
        out.append("</ul>")
    return (
        "<div style='font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;"
        "max-width:680px;margin:0 auto;color:#111827;font-size:14px'>"
        + "\n".join(out)
        + "</div>"
    )


@automations_router.post("/deliver-email")
async def deliver_report_email(
    body: DeliverEmailRequest,
    current_user: User = Depends(get_current_user_required),
):
    """Deliver a generated automation report via Rookie's configured Resend email service."""
    recipient = (body.to_email or current_user.email or "").strip()
    if not recipient or not _EMAIL_RE.match(recipient):
        raise HTTPException(status_code=400, detail="A valid recipient email address is required.")
    if not settings.resend_api_key or not settings.from_email:
        raise HTTPException(status_code=503, detail="Email delivery is not configured on this server (missing RESEND_API_KEY).")

    payload = {
        "from": settings.from_email,
        "to": [recipient],
        "subject": body.subject.strip(),
        "html": _markdown_to_simple_html(body.markdown),
        "text": body.markdown,
    }
    headers = {
        "Authorization": f"Bearer {settings.resend_api_key}",
        "Content-Type": "application/json",
    }
    async with AsyncClient(timeout=15.0) as client:
        try:
            resp = await client.post(RESEND_API_URL, json=payload, headers=headers)
            resp.raise_for_status()
        except HTTPStatusError as exc:
            logger.warning("automation_email_failed", status=exc.response.status_code, recipient=recipient)
            raise HTTPException(
                status_code=502,
                detail=f"Email provider rejected request ({exc.response.status_code})",
            ) from exc

    logger.info("automation_email_sent", user_id=str(current_user.id), recipient=recipient)
    return {"sent": True, "recipient": recipient}
