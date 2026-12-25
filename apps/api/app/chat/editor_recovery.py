"""Reconcile interrupted Chat replies from editor writes in the immutable store."""

import asyncio
import re
from collections import Counter
from datetime import UTC, datetime
from json import JSONDecodeError
from uuid import UUID, uuid5

import httpx
import structlog
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import String, cast, func, or_, select

from app.models.tables import Composition, CompositionVersion, Conversation, Message, Output, Project

logger = structlog.get_logger()


def editor_lock_key(turn_id):
    # Stable signed bigint in PostgreSQL's advisory-lock key space.
    return int.from_bytes(turn_id.bytes[:8], "big", signed=True)


EDIT_LABELS = {
    "insert_sfx": ("放置音效", "place sound effects"),
    "configure_timeline": ("设置时间线", "configure timeline"),
    "set_subtitles": ("设置全片字幕", "set film subtitles"),
    "edit_audio_clip": ("调整音频片段", "edit audio clip"),
    "arrange_music": ("分轨编排配乐", "arrange music stems"),
    "set_transition": ("设置转场", "set transition"),
    "insert_visual": ("插入画中画/视觉层", "insert visual overlay"),
    "update_visual": ("调整画面外观", "update visual styling"),
    "insert_program": ("添加场景动效", "add scene graphics"),
    "set_layer_order": ("调整图层顺序", "adjust layer order"),
    "set_camera": ("调整镜头", "Animate camera"),
    "animate_object": ("调整关键帧动效", "animate object keyframes"),
    "set_mask": ("设置几何蒙版", "apply geometric mask"),
    "set_clip_speed": ("调整片段变速", "adjust clip speed"),
    "set_color_grade": ("应用电影调色", "apply color grade"),
    "set_post_process": ("调整光学与介质后处理", "apply post-processing"),
    "insert_adjustment": ("添加调整层", "insert adjustment layer"),
    "insert_audio": ("插入音频", "insert audio"),
    "split_clip": ("分割", "split"),
    "remove_clip": ("移除片段", "remove clip"),
    "trim_clip": ("裁剪", "trim"),
    "move_clip": ("移动片段", "move"),
}


async def _committed_edits(db, opening):
    """Recover only attributable commits, including older placements with no edit marker."""
    from app.chat.creative_review import from_message

    if opening.role != "user":
        return []
    markers = {m["request"]: m for m in (opening.intent or {}).get("editor_commits", [])}
    conversation = await db.get(Conversation, opening.conversation_id)
    sounds = await db.scalars(select(Message).where(
        Message.turn_id == opening.id, Message.conversation_id == opening.conversation_id,
        Message.role == "assistant", Message.intent["tool"].astext == "insert_sfx",
        Message.intent["media_result"]["placed"].astext == "true",
    ))
    verified = {}
    for row in sounds:
        intent = row.intent
        facts = intent["media_result"]
        call = intent.get("native_call_id")
        if not call or facts.get("status") != "available":
            continue
        identity = str(uuid5(opening.id, call))
        if intent.get("editor_media") != identity or intent.get("composition_id") != facts.get("composition_id"):
            continue
        key = f"sfx_place:{identity}"
        marker = {
            "tool": "insert_sfx", "request": key, "native_call_id": call,
            "fingerprint": intent.get("fingerprint"), "activity_row": intent.get("activity_id"),
            "base_version_id": intent.get("version_id"), "version_id": facts.get("version_id"),
            "content_digest": facts.get("content_digest"), "composition_id": facts.get("composition_id"),
        }
        if marker["fingerprint"] and markers.setdefault(key, marker) == marker:
            verified[key] = marker
    if not markers:
        return []
    review = from_message(opening)
    rows = await db.scalars(
        select(CompositionVersion)
        .join(Composition, Composition.id == CompositionVersion.composition_id)
        .where(
            CompositionVersion.request_id.in_(markers.keys()),
            Composition.owner_id == conversation.user_id,
            Composition.origin_project_id == conversation.project_id,
        )
    )
    commits = []
    expected = review.version_id if review else None
    work = review.composition_id if review else None
    for version in sorted(rows, key=lambda v: v.version):
        key = version.request_id
        marker = markers[key]
        if marker["tool"] == "insert_sfx" or key.startswith("sfx_place:"):
            if key not in verified:
                break
        elif call := marker.get("native_call_id"):
            name = f"template:{call}" if marker["tool"] == "instantiate_template" else call
            if key != str(uuid5(opening.id, name)):
                break
        if work and work != version.composition_id or expected and expected != version.base_version_id:
            break
        if any(marker[field] != str(getattr(version, attr)) for field, attr in (
            ("version_id", "id"), ("base_version_id", "base_version_id"),
            ("composition_id", "composition_id"), ("content_digest", "content_digest"),
        ) if field in marker):
            break
        if not expected and version.version > 1 and review:
            # The implicit empty timeline may be born on the first write.
            parent = await db.get(CompositionVersion, version.base_version_id)
            if not parent or parent.composition_id != version.composition_id or parent.version != 1:
                break
        commits.append((marker, version))
        expected, work = version.id, version.composition_id
    return commits


def _stopped_turn_text(opening) -> str:
    from app.chat.service import _prefers_zh

    return "本轮对话已终止" if _prefers_zh(opening.content) else "This turn has been stopped."


class _GracefulCloseNote(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    reply: str = Field(min_length=8, max_length=900)


def _freeze_opening_steps(opening: Message) -> list[dict[str, str]] | None:
    """Freeze any in_progress step on the opening row to stopped so recovery never leaves a stuck spinner."""
    from app.chat.activity import finalize_steps

    intent = dict(opening.intent or {})
    raw_steps = intent.get("steps")
    if not isinstance(raw_steps, list) or not raw_steps:
        return None
    frozen = finalize_steps(raw_steps, completed=False, stopped=True)
    if frozen:
        intent["steps"] = frozen
        opening.intent = intent
    return frozen


async def _recent_completed_activity_summary(db, opening: Message) -> list[str]:
    """Summarize completed research/prep tool calls on an interrupted turn for the closing LLM."""
    rows = list(
        (
            await db.scalars(
                select(Message)
                .where(
                    Message.turn_id == opening.id,
                    Message.intent["type"].astext == "activity",
                    Message.intent["frame"]["status"].astext == "completed",
                )
                .order_by(Message.seq)
            )
        ).all()
    )
    seen: list[str] = []
    for row in rows:
        tool_name = ((row.intent or {}).get("frame") or {}).get("tool_name")
        if isinstance(tool_name, str) and tool_name and tool_name not in seen:
            seen.append(tool_name)
    return seen


def _saved_action(tool, version, base, zh):
    del version, base
    return EDIT_LABELS.get(tool, ("调整剪辑", "edit the draft"))[0 if zh else 1]


def _watch_label(zh, name=None):
    title = re.sub(r"[\[\]\\*_`\r\n]+", " ", str(name or "")).strip()
    if title:
        return f"观看 {title}" if zh else f"Watch {title}"
    return "观看预览" if zh else "Watch preview"


def _details_label(zh, name=None):
    title = re.sub(r"[\[\]\\*_`\r\n]+", " ", str(name or "")).strip()
    if title:
        return f"{title} 详情" if zh else f"{title} details"
    return "视频详情" if zh else "Video details"


def draft_link(version, zh):
    label = _watch_label(zh, (getattr(version, "settings", None) or {}).get("name"))
    return f"[{label}](#workbench:version/{version.id})"


# Remove an unsupported success claim without deleting the director's notes,
# viewing cues, caveats or document links in other sentences.
_REVIEW_SUCCESS = re.compile(
    r"^(?:做好了|已完成制作|All done)[。.!！]?$|(?:审片|复审|复验|审核)(?:已经|已|全部|顺利|均|都)*(?:通过|完成|合格)|"
    r"(?:已|顺利)通过(?:了)?(?:独立|整片)?(?:审片|复审|审核)|"
    r"\breview (?:has |is )?(?:passed|complete[d]?|approved)\b|\bpassed (?:the )?(?:independent )?review\b",
    re.I,
)
_FILE_SUCCESS = re.compile(
    r"(?:正式文件|成片|视频)(?:已经|已)(?:导出|交付)|(?:已经|已)导出(?:了)?(?:正式文件|成片|视频)|"
    r"导出(?:已)?成功|\b(?:export (?:succeeded|is complete)|(?:file|video) (?:has been |was )?(?:exported|delivered))\b",
    re.I,
)


def _keep_supported_prose(text, *, review_pending, file_pending):
    return "".join(
        part
        for part in re.split(r"(?<=[。！？\n])|(?<=[.!?])(?=\s)", text)
        if not (review_pending and _REVIEW_SUCCESS.search(part.strip()))
        and not (file_pending and _FILE_SUCCESS.search(part))
    ).strip()


async def attach_workbench_link(turn, message, *, completed):
    """Finish against this turn's actual version or delivered file, never a guessed head."""
    from app.chat.service import _prefers_zh

    # A director can attach a shot list to a finished cut. Only invitations
    # to approve a document are a reason to withhold the playback link.
    if (
        message.question
        or (message.intent or {}).get("review_pause")
        or not getattr(turn, "project", None)
    ):
        return completed
    if any(b.get("awaiting_approval") for b in getattr(message, "blocks", None) or []):
        return completed
    delivered = getattr(turn, "_editor_delivery", None) or {}
    recent = getattr(turn, "_editor_recent", None) or {}
    export = getattr(turn, "_editor_export", None) or {}
    reviews = getattr(turn, "_editor_draft_review_history", ())
    stale_review = False
    review_pending = False
    failed = getattr(turn, "_draft_review_failed", False)
    review = getattr(turn, "creative_review", None)
    file_pending = bool(export or (review and review.can_make and review.goal.get("wants_delivery")))
    status = []
    zh = _prefers_zh(turn.text)
    title = getattr(turn.project, "title", None)
    if delivered.get("delivered_to_chat"):
        file_pending = False
        playback = {"kind": "output", "id": str(delivered["output_id"])}
        target = f"#workbench:output/{delivered['output_id']}"
        label = _details_label(zh, title)
        link = f"[{label}]({target})"
    else:
        if not (recent or any(not r["focused"] for r in reviews) or failed or file_pending):
            return completed
        base = getattr(turn, "_video_base_ref", None) or {}
        vid = recent.get("version_id") or base.get("composition_version_id")
        if not vid:
            return completed
        version = await turn.db.scalar(
            select(CompositionVersion)
            .join(Composition, Composition.id == CompositionVersion.composition_id)
            .where(
                CompositionVersion.id == UUID(str(vid)),
                Composition.owner_id == turn.project.user_id,
                Composition.origin_project_id == turn.project.id,
            )
        )
        if not version or not any(t.get("clips") for t in version.timeline.get("tracks", [])):
            return completed
        whole = next(
            (
                r
                for r in reversed(reviews)
                if not r["focused"]
                and r.get("composition_id", str(version.composition_id))
                == str(version.composition_id)
            ),
            None,
        )
        playback = {"kind": "version", "id": str(version.id)}
        label = _watch_label(zh, (getattr(version, "settings", None) or {}).get("name") or title)
        target = f"#workbench:version/{version.id}"
        link = f"[{label}]({target})"
        stale_review = bool(
            whole
            and (
                whole["version_id"] != str(version.id)
                or whole["content_digest"] != version.content_digest
            )
        )
        if failed:
            status.append("独立审片未完成。" if zh else "Independent review did not finish.")
        elif stale_review:
            if not re.search(
                r"(?:尚未|还没(?:有)?|未能)[^。\n]{0,14}(?:复审|复验|重新审片)|not yet (?:been )?re-?reviewed",
                message.content or "",
                re.I,
            ):
                status.append(
                    "最后的改动还没重新看过，请先看这版预览。"
                    if zh
                    else "The latest changes still need review."
                )
        elif whole and whole["verdict"] == "blocked":
            status.append(
                "审片发现的问题仍待修正。"
                if zh
                else "Issues found during review still need correction."
            )
        elif not whole and review and review.status == "approved":
            status.append(
                "这版尚未完成独立审片。"
                if zh
                else "Independent review is still pending for this draft."
            )
        review_pending = failed or not whole or stale_review or whole["verdict"] == "blocked"
        if file_pending:
            status.append("正式文件尚未交付。" if zh else "The final file has not been delivered.")
        if (
            await turn.db.scalar(
                select(Composition.current_version_id).where(
                    Composition.id == version.composition_id
                )
            )
            != version.id
        ):
            status.append("此后作品已有新版。" if zh else "A newer version is available.")
    # Keep valid inline embeds and natural links to this exact cut (including ?t= time jumps).
    # Different or fabricated versions/outputs are stripped.
    def _keep_valid_target(m: re.Match[str]) -> str:
        bang, text, href = m.group(1), m.group(2), m.group(3)
        if bang == "!":
            return m.group(0) if href == target and delivered.get("delivered_to_chat") else ""
        if href == target or href.split("?")[0] == target:
            return m.group(0) if text.strip() else link
        return ""

    content = re.sub(
        r"(!?)\[([^\]\n]*)\]\((#workbench:(?:version|output|storyboard)/[^)\s]+)\)",
        _keep_valid_target,
        message.content or "",
    )
    if completed:
        content = _keep_supported_prose(
            content, review_pending=review_pending, file_pending=file_pending
        )
        if recent or delivered.get("delivered_to_chat"):
            message.intent = {**(message.intent or {}), "playback": {**playback, "title": label}}
    if f"]({target})" not in content and f"]({target}?" not in content:
        content = (content.strip() + "\n\n" + link).strip()
    if status:
        content += " " + ("" if zh else " ").join(status)
    message.content = content
    return completed and not status and not stale_review


async def _saved_edit_reply(db, opening, reason, edits, zh):
    from app.pipeline.outputs import is_delivered_output

    actions = Counter()
    saved = {}
    for marker, version in edits:
        tool = marker["tool"]
        action = _saved_action(tool, version, None, zh)
        actions[action] += 1
        saved[version.composition_id] = version.id

    lines = [
        "最新剪辑进度已保存到当前草稿，你可以先在工作台实时预览。"
        if zh else "Your latest edit progress is saved to the draft and ready to preview in the Workbench.",
        reason,
    ]
    heads = await db.execute(select(Composition.id, Composition.current_version_id).where(Composition.id.in_(saved)))
    if any(head != saved[comp_id] for comp_id, head in heads):
        lines.append("此后作品还有其他已保存的修改。" if zh else "The draft has also changed since these edits.")

    # Only a delivery card in this chat whose Output still matches its provenance is usable.
    deliveries = await db.execute(
        select(Output, Message.turn_id)
        .join(Message, Message.intent["output_refs"].has_key(cast(Output.id, String)))
        .join(Conversation, Conversation.id == Message.conversation_id)
        .where(
            Message.conversation_id == opening.conversation_id, Message.role == "assistant",
            Message.turn_state.is_distinct_from("retracted"),
            or_(Message.seq < opening.seq, Message.turn_id == opening.id),
            func.coalesce(Message.intent["delivered_version"], Message.intent["reviewed_version"])
            == Output.render_spec["provenance"],
            Output.project_id == Conversation.project_id,
            Output.composition_id.in_(saved), Output.archived_at.is_(None),
        ).order_by(Message.seq.desc())
    )
    delivered = next(((output.id, turn_id) for output, turn_id in deliveries if is_delivered_output(output)), None)
    if delivered:
        if delivered[1] == opening.id:
            lines.append("这轮交付的成片可以从交付消息打开。" if zh else "You can open this turn’s film from its delivery message.")
        else:
            lines.append("之前交付的成片仍可从原消息打开。" if zh else "You can open the previously delivered film from its original message.")

    receipts = await db.scalars(select(Message).where(
        Message.turn_id == opening.id, Message.conversation_id == opening.conversation_id,
        or_(Message.question.is_not(None), Message.intent.has_key("media_permission"),
            Message.intent.has_key("media_job"), Message.intent.has_key("export_job")),
    ).order_by(Message.seq))
    for receipt in receipts:
        intent = receipt.intent
        if receipt.question and not receipt.answer:
            if "media_permission" in intent:
                lines.append("还有一项费用等待确认。" if zh else "A charge still awaits your approval.")
            elif question := receipt.question.get("question"):
                lines.append(question)
        elif ("export_job" in intent or "media_job" in intent) and receipt.content:
            if not delivered or (intent.get("media_result") or {}).get("output_id") != str(delivered[0]):
                lines.append(receipt.content)
    lines.append("可以从当前稿接着改。" if zh else "We can keep editing from the current draft.")
    parts: list[str] = []
    for raw in lines:
        piece = (raw or "").strip()
        if not piece:
            continue
        if parts:
            prev = parts[-1]
            if not zh:
                parts.append(" ")
            elif prev[-1].isascii() and prev[-1].isalnum():
                parts.append(". ")
            elif prev[-1] not in "。！？.!?…":
                parts.append("。")
        parts.append(piece)
    text = "".join(parts)
    latest = edits[-1][1]
    if any(track.get("clips") for track in latest.timeline.get("tracks", [])):
        text += "\n\n" + draft_link(latest, zh)
    return text


async def compose_graceful_partial_reply(db, opening, reason, *, edits=None, allow_without_edits=False) -> str | None:
    """Committed edits speak for themselves. A preparation-only turn can use a short closing note."""
    from app.chat.service import _prefers_zh
    from app.providers.llm import get_llm_client
    from app.providers.llm.base import LLMError

    if edits is None:
        edits = await _committed_edits(db, opening)
    zh = _prefers_zh(opening.content or reason)
    if edits:
        return await _saved_edit_reply(db, opening, reason, edits, zh)
    if not allow_without_edits:
        return None

    steps = (opening.intent or {}).get("steps") or []
    done = [s["title"] for s in steps if s.get("status") == "done" and s.get("title")]
    tools = await _recent_completed_activity_summary(db, opening)
    system = (
        "用简短、自然的中文，从剪辑师的角度说明已经完成的准备、还没保存新草稿以及如何回复「继续」。"
        if zh else "As the editor, briefly explain the completed preparation, that no new draft was saved, and how to continue."
    )
    try:
        async with asyncio.timeout(12):
            note = await get_llm_client().generate(
                [{"role": "system", "content": system + " State only the supplied facts. Omit internal tool names. Return JSON with a reply field."},
                 {"role": "user", "content": f"Reason: {reason}\nCompleted steps: {done}\nCompleted tools: {tools}"}],
                response_model=_GracefulCloseNote, temperature=0.4, thinking=False, timeout_s=12.0,
            )
        return note.reply
    except (LLMError, httpx.HTTPError, JSONDecodeError, TimeoutError) as exc:
        logger.warning("compose_graceful_partial_reply_no_edits_fallback", error=str(exc))
        return (f"{reason}这轮还没有保存新草稿。回复「继续」，我会接着准备。"
                if zh else f"{reason} No new draft was saved. Say ‘continue’ and I’ll pick up from here.")


async def report_committed_edits(
    db,
    opening,
    *,
    failure_detail=None,
    user_stopped=False,
    allow_without_edits: bool = False,
):
    from app.chat.editor import EDITOR_TOOLS
    from app.chat.service import _create_message, _prefers_zh

    edits = await _committed_edits(db, opening)
    if not edits and not user_stopped and not allow_without_edits:
        return None
    done = {}
    for marker, _ in edits:
        if marker.get("activity_row"):
            done[UUID(marker["activity_row"])] = next(
                t.presentation.done_key for t in EDITOR_TOOLS if t.name == marker["tool"]
            )
    if edits:
        activities = await db.scalars(
            select(Message).where(
                Message.turn_id == opening.id,
                Message.intent["type"].astext == "activity",
                Message.intent["frame"]["status"].astext.in_(["active", "cancelled"]),
            )
        )
        for row in activities:
            frame = dict(row.intent["frame"])
            if row.id in done:
                frame.update(status="completed", key=done[row.id])
            elif frame["status"] == "active":
                frame["status"] = "cancelled"
            if frame.get("group_id"):
                frame["call_state"] = "not_executed" if frame.get("call_state") == "queued" else frame["status"]
            frame["settled_at"] = datetime.now(UTC).isoformat()
            row.intent = {**row.intent, "frame": frame}
    frozen_steps = _freeze_opening_steps(opening)
    if user_stopped:
        text = _stopped_turn_text(opening)
        intent_type = "turn_stopped"
    else:
        reason = failure_detail or ("本轮已中断。" if _prefers_zh(opening.content) else "This turn was interrupted.")
        text = await compose_graceful_partial_reply(
            db,
            opening,
            reason,
            edits=edits,
            allow_without_edits=allow_without_edits,
        )
        if not text:
            return None
        intent_type = "editor_recovery" if failure_detail is None else "turn_failed"
    msg_intent: dict = {"type": intent_type}
    if frozen_steps:
        msg_intent["steps"] = frozen_steps
    if not user_stopped and not edits:
        msg_intent["checkpoint"] = {
            "code": "turn_interrupted",
            "retryable": True,
            "decision_committed": True,
            "user_message": text,
        }
    return await _create_message(
        db,
        opening.conversation_id,
        "assistant",
        text,
        turn_id=opening.id,
        intent=msg_intent,
    )


async def settle_interrupted_members(db, turn_id):
    active = await db.scalars(select(Message).where(
        Message.turn_id == turn_id, Message.intent["frame"].has_key("group_id"),
        Message.intent["frame"]["status"].astext == "active"))
    for member in active:
        frame = dict(member.intent["frame"])
        frame.update(status="cancelled", settled_at=datetime.now(UTC).isoformat(),
                     call_state="not_executed" if frame["call_state"] == "queued" else "cancelled")
        member.intent = {**member.intent, "frame": frame}


async def recover_interrupted_edits(db, conversation_id):
    """Called on history load and next submission. A live writer owns the
    advisory lock until its outer Chat transaction commits or rolls back."""
    recovered = False
    media_turns = select(Message.turn_id).where(
        Message.conversation_id == conversation_id, Message.intent.has_key("editor_media"))
    batch_turns = select(Message.turn_id).where(
        Message.conversation_id == conversation_id, Message.intent["frame"].has_key("group_id"))
    ids = list(
        await db.scalars(
            select(Message.id).where(
                Message.conversation_id == conversation_id,
                Message.turn_state == "in_flight",
                or_(Message.intent.has_key("editor_commits"), Message.id.in_(media_turns), Message.id.in_(batch_turns)),
            )
        )
    )
    for turn_id in ids:
        if not await db.scalar(select(func.pg_try_advisory_xact_lock(editor_lock_key(turn_id)))):
            continue
        row = await db.get(Message, turn_id, with_for_update=True, populate_existing=True)
        if row is not None and row.turn_state == "in_flight":
            media = list(await db.scalars(select(Message).where(
                Message.turn_id == row.id, or_(Message.intent.has_key("editor_media"), Message.question.is_not(None)),
            ).order_by(Message.seq)))
            if any(m.question and not m.answer for m in media):
                continue
            if any((m.intent.get("export_job") or m.intent.get("media_job")) and m.intent.get("media_result") and
                   not (row.intent or {}).get("resumed_media") for m in media):
                # The worker polls durable results and competes for the existing opening lock.
                continue
            pending = any((m.intent.get("export_job") or m.intent.get("media_job")) and not m.intent.get("media_result") for m in media)
            if pending:
                continue
            for receipt in media:
                await settle_media_activity(db, receipt)
            existing_close = await db.scalar(
                select(Message.id)
                .where(
                    Message.turn_id == row.id,
                    Message.conversation_id == conversation_id,
                    Message.intent["type"].astext.in_(("editor_recovery", "turn_failed", "turn_stopped")),
                )
                .limit(1)
            )
            if existing_close is None:
                await report_committed_edits(db, row, allow_without_edits=True)
            else:
                _freeze_opening_steps(row)
            await settle_interrupted_members(db, turn_id)
            row.turn_state = "failed"
            await db.flush()
            recovered = True
    return recovered


async def settle_media_activity(db, receipt):
    from app.chat.editor import EDITOR_TOOLS

    name = receipt.intent.get("tool")
    tool = next((t for t in EDITOR_TOOLS if t.name == name), None)
    if tool is None:
        return
    activity_id = receipt.intent.get("activity_id")
    query = select(Message).where(Message.turn_id == receipt.turn_id,
        Message.intent["frame"]["key"].astext == tool.presentation.active_key,
        Message.intent["frame"]["status"].astext == "active")
    if activity_id:
        query = query.where(Message.id == UUID(activity_id))
    activity = await db.scalar(query.order_by(Message.seq.desc()).limit(1))
    if activity:
        success = (receipt.intent.get("media_result") or {}).get("status") == "available"
        frame = {**activity.intent["frame"], "status": "completed" if success else "failed",
                 "settled_at": datetime.now(UTC).isoformat()}
        if frame.get("group_id"):
            result_status = (receipt.intent.get("media_result") or {}).get("status")
            frame["call_state"] = "provider_unknown" if result_status == "provider_unknown" else frame["status"]
        if success:
            frame["key"] = tool.presentation.done_key
        activity.intent = {**activity.intent, "frame": frame}


async def resume_job_receipts():
    """One bounded scan; the live API and every worker share the opening lock."""
    from sqlalchemy.orm import aliased
    from app.models.database import AsyncSessionLocal
    from app.chat.editor_media import continue_media_turn
    from app.platform.desktop_relay import desktop_relay_hub

    opening = aliased(Message)
    later = aliased(Message)
    async with AsyncSessionLocal() as db:
        rows = (await db.execute(select(Conversation.project_id, Message.id, Conversation.user_id, opening.intent["chat_model"].astext)
            .select_from(Message).join(Conversation, Conversation.id == Message.conversation_id)
            .join(opening, opening.id == Message.turn_id)
            .where(opening.turn_state == "in_flight", Message.intent.has_key("media_result"),
                   or_(Message.intent.has_key("media_job"), Message.intent.has_key("export_job"),
                       Message.intent["media_permission"]["recovery_quote"].as_boolean().is_(True)))
            .where(~select(later.id).where(later.turn_id == opening.id, later.seq > Message.seq,
                                         (later.intent.has_key("editor_media") |
                                          (later.question.isnot(None) & later.answer.is_(None)))).exists())
            .order_by(Message.created_at).limit(32))).all()
    for project_id, receipt_id, user_id, chat_model in rows:
        # Desktop local/CLI turns rely on the API process's live WebSocket tunnel;
        # a separate worker process has no relay connection and must never hijack or fail them.
        if isinstance(chat_model, str) and chat_model.startswith(("cli:", "local:")):
            if desktop_relay_hub.get(user_id) is None:
                continue
        async with AsyncSessionLocal() as db:
            await continue_media_turn(db, await db.get(Project, project_id), await db.get(Message, receipt_id))
