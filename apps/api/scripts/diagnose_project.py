"""One-command production diagnostic report for a user video project or turn.

Read-only tool that aggregates PostgreSQL facts (conversations, turns, hidden
``activity_forensics``, ``message_feedback``, ``CompositionVersion`` history,
``ExportJob``/``MediaJob`` receipts, ``Asset`` errors, ``ConversationUsage``,
``CreditTransaction``) and archived S3/TOS turn traces into a single Markdown
diagnostic report.

Examples::

    cd apps/api
    .venv/bin/python scripts/diagnose_project.py --project-id <UUID>
    .venv/bin/python scripts/diagnose_project.py --turn-id <UUID>
    .venv/bin/python scripts/diagnose_project.py --user-email alice@example.com
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from collections import Counter
from pathlib import Path
from typing import Any
from uuid import UUID

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy import desc, select

from app.config import settings
from app.models.database import AsyncSessionLocal
from app.models.tables import (
    Asset,
    Composition,
    CompositionVersion,
    Conversation,
    ConversationUsage,
    CreditTransaction,
    ExportJob,
    MediaJob,
    Message,
    MessageFeedback,
    Output,
    Project,
    User,
)
from app.providers.llm.turn_trace import _markdown as render_trace_markdown


def _fmt_dt(value: Any) -> str:
    return value.isoformat(timespec="seconds") if value is not None else "—"


def _clip_str(text: str | None, limit: int = 160) -> str:
    if not text:
        return ""
    one_line = " ".join(str(text).split())
    return one_line[:limit] + ("…" if len(one_line) > limit else "")


async def _find_project_by_turn(turn_id: UUID) -> UUID | None:
    async with AsyncSessionLocal() as db:
        msg = await db.get(Message, turn_id)
        if msg is None:
            return None
        conv = await db.get(Conversation, msg.conversation_id)
        return conv.project_id if conv is not None else None


async def _list_user_projects(email: str) -> list[tuple[Project, User]]:
    async with AsyncSessionLocal() as db:
        user = (await db.execute(select(User).where(User.email == email))).scalar_one_or_none()
        if user is None:
            return []
        rows = (
            await db.execute(
                select(Project)
                .where(Project.user_id == user.id)
                .order_by(desc(Project.updated_at), desc(Project.created_at))
                .limit(15)
            )
        ).scalars().all()
        return [(p, user) for p in rows]


async def _fetch_archived_traces(project_id: UUID, turn_filter: UUID | None) -> list[tuple[str, list[dict[str, Any]]]]:
    if not (settings.s3_endpoint_url and settings.s3_bucket_name):
        return []
    from app.providers import storage

    prefix = (settings.turn_trace_storage_prefix or "_traces/turns").strip("/") + "/"
    try:
        entries = await storage.list_objects_with_age(prefix)
    except Exception:
        return []

    project_needle = f"/{project_id}/"
    turn_needle = f"/{turn_filter}.jsonl" if turn_filter else None
    matched = [
        key for key, _age in entries
        if project_needle in key and key.endswith(".jsonl") and (turn_needle is None or key.endswith(turn_needle))
    ]
    matched.sort()
    results: list[tuple[str, list[dict[str, Any]]]] = []
    for key in matched[-10:]:
        try:
            raw = await storage.read(key)
            events: list[dict[str, Any]] = []
            for line in raw.decode("utf-8", errors="replace").splitlines():
                if not line.strip():
                    continue
                try:
                    events.append(json.loads(line))
                except ValueError:
                    continue
            results.append((key, events))
        except Exception:
            continue
    return results


async def build_report(
    project_id: UUID,
    *,
    turn_filter: UUID | None = None,
    include_trace: bool = True,
) -> str:
    lines: list[str] = []
    async with AsyncSessionLocal() as db:
        project = await db.get(Project, project_id)
        if project is None:
            raise SystemExit(f"Project not found: {project_id}")
        user = await db.get(User, project.user_id)

        lines.append(f"# Project Diagnostic Report: `{project.id}`")
        lines.append("")
        lines.append(f"- **Title**: {project.title or '—'}")
        lines.append(f"- **Owner**: `{project.user_id}` ({user.email if user else 'unknown'})")
        lines.append(f"- **Created / Updated**: {_fmt_dt(project.created_at)} / {_fmt_dt(project.updated_at)}")

        # 1. Assets
        assets = (
            await db.execute(select(Asset).where(Asset.project_id == project_id).order_by(Asset.created_at))
        ).scalars().all()
        status_counts = Counter(
            getattr(a.processing_status, "value", str(a.processing_status)) for a in assets
        )
        lines += ["", f"## 1. Assets ({len(assets)} total: {dict(status_counts)})", ""]
        bad_assets = [
            a for a in assets
            if getattr(a.processing_status, "value", str(a.processing_status)) not in {"ready", "completed"}
        ]
        if bad_assets:
            for a in bad_assets:
                lines.append(
                    f"- `{a.id}` [{a.type}] status=`{getattr(a.processing_status, 'value', a.processing_status)}` "
                    f"file=`{getattr(a, 'filename', None) or getattr(a, 'file_path', None) or '—'}` "
                    f"error={_clip_str(getattr(a, 'error_message', None), 240) or '—'}"
                )
        else:
            lines.append("- All project assets are ready.")

        # 2. Compositions & Versions + Outputs
        comps = (
            await db.execute(select(Composition).where(Composition.origin_project_id == project_id))
        ).scalars().all()
        outputs = (
            await db.execute(select(Output).where(Output.project_id == project_id).order_by(desc(Output.created_at)))
        ).scalars().all()
        lines += ["", f"## 2. Compositions ({len(comps)}) & Outputs ({len(outputs)})", ""]
        for comp in comps:
            versions = (
                await db.execute(
                    select(CompositionVersion)
                    .where(CompositionVersion.composition_id == comp.id)
                    .order_by(desc(CompositionVersion.created_at))
                )
            ).scalars().all()
            latest = versions[0] if versions else None
            track_count = len((latest.timeline or {}).get("tracks") or []) if latest else 0
            clip_count = (
                sum(len(t.get("clips") or []) for t in ((latest.timeline or {}).get("tracks") or []))
                if latest else 0
            )
            lines.append(
                f"- Composition `{comp.id}`: **{len(versions)} versions**, "
                f"current=`{comp.current_version_id}`, latest tracks={track_count}, clips={clip_count}, "
                f"digest=`{(latest.content_digest or '')[:12] if latest else '—'}`"
            )
        for out in outputs[:10]:
            lines.append(
                f"- Output `{out.id}`: status=`{getattr(out, 'status', '—')}`, "
                f"version=`{getattr(out, 'composition_version_id', '—')}`, "
                f"created={_fmt_dt(out.created_at)}"
            )

        # 3. ExportJobs & MediaJobs (with receipt details)
        exports = (
            await db.execute(
                select(ExportJob).where(ExportJob.project_id == project_id).order_by(desc(ExportJob.created_at))
            )
        ).scalars().all()
        media_jobs = (
            await db.execute(
                select(MediaJob).where(MediaJob.project_id == project_id).order_by(desc(MediaJob.created_at))
            )
        ).scalars().all()
        receipt_ids = [j.receipt_id for j in exports] + [j.receipt_id for j in media_jobs]
        receipts_by_id: dict[UUID, Message] = {}
        if receipt_ids:
            r_rows = (await db.execute(select(Message).where(Message.id.in_(receipt_ids)))).scalars().all()
            receipts_by_id = {m.id: m for m in r_rows}

        lines += ["", f"## 3. Export Jobs ({len(exports)}) & Media Jobs ({len(media_jobs)})", ""]
        for job in exports[:10]:
            rec = receipts_by_id.get(job.receipt_id)
            rec_intent = (rec.intent or {}) if rec else {}
            err = rec_intent.get("error") or (rec_intent.get("delivery_gate") or {}).get("issues") or ""
            lines.append(
                f"- Export `{job.id}`: status=`{job.status}` attempt={job.attempt} "
                f"version=`{job.version_id}` credits_cap={job.authorized_credits} "
                f"created={_fmt_dt(job.created_at)}" + (f" detail=`{_clip_str(json.dumps(err, ensure_ascii=False), 260)}`" if err else "")
            )
        for job in media_jobs[:15]:
            rec = receipts_by_id.get(job.receipt_id)
            rec_intent = (rec.intent or {}) if rec else {}
            err = rec_intent.get("error") or ""
            lines.append(
                f"- Media `{job.id}` [{job.kind}]: status=`{job.status}` attempt={job.attempt} "
                f"credits_cap={job.authorized_credits} created={_fmt_dt(job.created_at)}"
                + (f" error=`{_clip_str(str(err), 220)}`" if err else "")
            )

        # 4. Conversations, Turns, Hidden Activity Forensics & Feedback
        convs = (
            await db.execute(
                select(Conversation).where(Conversation.project_id == project_id).order_by(Conversation.created_at)
            )
        ).scalars().all()
        lines += ["", f"## 4. Conversations & Turns ({len(convs)} conversations)", ""]
        for conv in convs:
            msgs = (
                await db.execute(
                    select(Message).where(Message.conversation_id == conv.id).order_by(Message.seq, Message.created_at)
                )
            ).scalars().all()
            openings = [m for m in msgs if m.role == "user" and (m.turn_id is None or m.turn_id == m.id)]
            forensics_by_ref: dict[str, list[dict[str, Any]]] = {}
            failed_activities_by_turn: dict[UUID, list[dict[str, Any]]] = {}
            for m in msgs:
                intent = m.intent or {}
                itype = intent.get("type")
                if itype == "activity_forensics":
                    forensics_by_ref[str(intent.get("ref") or "")] = list(intent.get("rejections") or [])
                elif itype == "activity":
                    frame = intent.get("frame") or {}
                    if frame.get("status") in {"failed", "error"} and m.turn_id is not None:
                        failed_activities_by_turn.setdefault(m.turn_id, []).append(frame)

            max_seq = max((int(m.seq or 0) for m in msgs), default=0)
            lines.append(f"### Conversation `{conv.id}` ({len(msgs)} messages, max_seq={max_seq})")
            lines.append("")
            for op in openings:
                if turn_filter is not None and op.id != turn_filter:
                    continue
                intent = op.intent or {}
                state = getattr(op, "turn_state", None) or intent.get("turn_state") or "—"
                tpl = intent.get("template_id")
                turn_activities = [
                    m for m in msgs
                    if m.turn_id == op.id and (m.intent or {}).get("type") == "activity"
                ]
                fails = failed_activities_by_turn.get(op.id, [])
                lines.append(
                    f"- **Turn `{op.id}`** (`{_fmt_dt(op.created_at)}`, state=`{state}`, "
                    f"activities={len(turn_activities)}, failed={len(fails)}"
                    + (f", template=`{tpl}`" if tpl else "")
                    + f"): \"{_clip_str(op.content, 140)}\""
                )
                for fail in failed_activities_by_turn.get(op.id, []):
                    lines.append(
                        f"  - ❌ Activity `{fail.get('tool') or fail.get('kind')}`: "
                        f"`{_clip_str(json.dumps(fail.get('detail') or fail.get('error') or fail, ensure_ascii=False), 240)}`"
                    )
                for rej in forensics_by_ref.get(str(op.id), []):
                    lines.append(
                        f"  - 🔍 Hidden rejection (activity_forensics): "
                        f"`{_clip_str(json.dumps(rej, ensure_ascii=False), 260)}`"
                    )

        feedbacks = (
            await db.execute(
                select(MessageFeedback)
                .where(MessageFeedback.project_id == project_id)
                .order_by(desc(MessageFeedback.created_at))
            )
        ).scalars().all()
        if feedbacks:
            lines += ["", f"### User Feedback ({len(feedbacks)})", ""]
            for fb in feedbacks[:10]:
                lines.append(
                    f"- `{fb.created_at.isoformat(timespec='seconds')}` rating=`{fb.rating}` "
                    f"turn=`{fb.turn_id}` note={_clip_str(getattr(fb, 'note', None) or getattr(fb, 'comment', None), 200) or '—'}"
                )

        # 5. Usage & Credits
        usages = (
            await db.execute(
                select(ConversationUsage)
                .where(ConversationUsage.project_id == project_id)
                .order_by(ConversationUsage.created_at)
            )
        ).scalars().all()
        txns = (
            await db.execute(
                select(CreditTransaction)
                .where(CreditTransaction.user_id == project.user_id)
                .order_by(desc(CreditTransaction.created_at))
                .limit(15)
            )
        ).scalars().all()
        total_prompt = sum(int(u.prompt_tokens or 0) for u in usages)
        total_cached = sum(int(u.cached_tokens or 0) for u in usages)
        total_completion = sum(int(u.completion_tokens or 0) for u in usages)
        total_usd = sum(float(u.cost_usd or 0.0) for u in usages)
        lines += [
            "",
            f"## 5. LLM Usage ({len(usages)} rows) & Recent Wallet Ledger",
            "",
            f"- Tokens: prompt={total_prompt:,}, cached={total_cached:,}, completion={total_completion:,}, est_cost=${total_usd:.4f}",
        ]
        for tx in txns[:10]:
            lines.append(
                f"- `{_fmt_dt(tx.created_at)}` kind=`{tx.kind}` amount={tx.amount:+d} "
                f"bal={tx.balance_after} key=`{tx.idempotency_key}`"
            )

    # 6. Archived Turn Traces in S3/TOS
    if include_trace:
        traces = await _fetch_archived_traces(project_id, turn_filter)
        lines += ["", f"## 6. Archived Turn Traces in Object Storage ({len(traces)} found)", ""]
        if not traces:
            lines.append("- No archived JSONL traces found under storage prefix.")
        for key, events in traces:
            lines.append(f"### Trace `{key}` ({len(events)} events)")
            lines.append("")
            try:
                lines.append(render_trace_markdown(events).rstrip())
            except Exception:
                lines.append(f"- Raw events: {len(events)} (missing turn_summary)")
            lines.append("")

    return "\n".join(lines).rstrip() + "\n"


async def _main() -> None:
    parser = argparse.ArgumentParser(description="Diagnose a Rookie video project or turn.")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--project-id", type=UUID, help="Project UUID to inspect")
    group.add_argument("--turn-id", type=UUID, help="Opening turn Message UUID to inspect")
    group.add_argument("--user-email", type=str, help="List recent projects for a user email")
    parser.add_argument("--latest", action="store_true", help="With --user-email, diagnose the latest project")
    parser.add_argument("--no-trace", action="store_true", help="Skip fetching archived traces from S3/TOS")
    parser.add_argument("--out", type=Path, help="Optional file path to write the Markdown report")
    args = parser.parse_args()

    project_id: UUID | None = args.project_id
    turn_filter: UUID | None = args.turn_id
    if args.user_email:
        items = await _list_user_projects(args.user_email)
        if not items:
            raise SystemExit(f"No projects found for user: {args.user_email}")
        if not args.latest:
            for p, _u in items:
                print(f"{p.id}  updated={_fmt_dt(p.updated_at)}  title={p.title or '—'}")
            return
        project_id = items[0][0].id
    elif args.turn_id:
        project_id = await _find_project_by_turn(args.turn_id)
        if project_id is None:
            raise SystemExit(f"Turn not found: {args.turn_id}")

    report = await build_report(project_id, turn_filter=turn_filter, include_trace=not args.no_trace)
    if args.out:
        args.out.write_text(report, encoding="utf-8")
        print(f"Wrote diagnostic report to {args.out}")
    else:
        print(report)


if __name__ == "__main__":
    asyncio.run(_main())
