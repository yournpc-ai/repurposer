"""Reconcile interrupted Chat replies from editor writes in the immutable store."""

import asyncio
from collections import Counter
from datetime import UTC, datetime
from json import JSONDecodeError
from uuid import UUID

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
    "create_video": ("创建初稿", "create draft"),
    "instantiate_skill_blueprint": ("展开 Skill 蓝图", "instantiate Skill blueprint"),
    "insert_visual_component": ("添加动态图形", "add motion graphics"),
    "update_visual_component": ("调整动态图形", "update motion graphics"),
    "insert_motion_block": ("加入动效组件", "insert motion block"),
    "update_motion_block": ("调整动效组件", "update motion block"),
    "set_composition_style": ("切换整片视觉风格", "apply visual style"),
    "insert_text": ("添加文字或字幕", "insert text or captions"),
    "edit_text": ("编辑文字与字幕", "edit text and captions"),
    "edit_audio_clip": ("调整音频片段", "edit audio clip"),
    "set_transition": ("设置转场", "set transition"),
    "insert_visual": ("插入画中画/视觉层", "insert visual overlay"),
    "update_visual": ("调整画面外观", "update visual styling"),
    "set_layer_order": ("调整图层顺序", "adjust layer order"),
    "animate_object": ("调整关键帧动效", "animate object keyframes"),
    "set_mask": ("设置几何蒙版", "apply geometric mask"),
    "set_clip_speed": ("调整片段变速", "adjust clip speed"),
    "set_color_grade": ("应用电影调色", "apply color grade"),
    "insert_audio": ("插入音频", "insert audio"),
    "bind_clip_source": ("绑定固定素材", "bind fixed source"),
    "split_clip": ("分割", "split"),
    "remove_clip": ("移除片段", "remove clip"),
    "trim_clip": ("裁剪", "trim"),
    "extend_still": ("延长片段", "extend clip"),
    "move_clip": ("移动片段", "move"),
    "translate": ("平移画面", "translation"),
    "set_keyframe": ("调整关键帧", "adjust keyframe"),
    "scale": ("缩放", "scale"),
}


async def _committed_edits(db, opening):
    markers = (opening.intent or {}).get("editor_commits") or []
    if not markers:
        return []
    conversation = await db.get(Conversation, opening.conversation_id)
    rows = await db.scalars(
        select(CompositionVersion)
        .join(Composition, Composition.id == CompositionVersion.composition_id)
        .where(
            CompositionVersion.request_id.in_([m["request"] for m in markers]),
            Composition.owner_id == conversation.user_id,
            Composition.origin_project_id == conversation.project_id,
        )
    )
    versions = {v.request_id: v for v in rows}
    return [(m, versions[m["request"]]) for m in markers if m["request"] in versions]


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
    from app.editing.store import content_of

    label = EDIT_LABELS.get(tool, ("调整剪辑", "edit the draft"))[0 if zh else 1]
    if tool != "extend_still" or base is None:
        return label

    before = content_of(base)
    after = content_of(version)
    ends = {c.clip_id: c.range.end for t in before.timeline.tracks for c in t.clips}
    for track in after.timeline.tracks:
        for clip in track.clips:
            previous = ends.get(clip.clip_id)
            if previous is None or previous >= clip.range.end:
                continue
            seconds = (clip.range.end - previous) / after.settings.timebase
            names = {"image": ("图片", "image"), "shape": ("图形", "shape"), "text": ("文字", "text")}
            name = ("字幕", "caption") if track.role == "caption" else names.get(clip.object.kind, ("片段", "clip"))
            action = f"{name[0]}延长了 {seconds:g} 秒" if zh else f"extended the {name[1]} by {seconds:g} seconds"
            main_picture = [c for t in after.timeline.tracks if t.kind == "visual" and t.role == "main" for c in t.clips]
            if main_picture and all(ends.get(c.clip_id) == c.range.end for c in main_picture):
                action += "，没有延长主画面" if zh else ", without extending the main picture"
            return action
    return label


async def _saved_edit_reply(db, opening, reason, edits, zh):
    from app.pipeline.outputs import is_delivered_output

    actions = Counter()
    saved = {}
    for marker, version in edits:
        tool = marker["tool"]
        base = await db.get(CompositionVersion, version.base_version_id) if tool == "extend_still" else None
        action = _saved_action(tool, version, base, zh)
        actions[action] += 1
        saved[version.composition_id] = version.id

    changes = ("、" if zh else ", ").join(
        action if count == 1 else f"{action} ×{count}" for action, count in actions.items()
    )
    lines = [f"草稿已保存。{changes}。" if zh else f"I saved this edit pass ({changes}) to your draft.", reason]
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
        or_(Message.intent.has_key("ask_activity_id"), Message.intent.has_key("media_permission"),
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
    return ("" if zh else " ").join(lines)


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
                Message.turn_id == row.id, or_(Message.intent.has_key("editor_media"), Message.intent.has_key("ask_activity_id")),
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

    opening = aliased(Message)
    later = aliased(Message)
    async with AsyncSessionLocal() as db:
        rows = (await db.execute(select(Conversation.project_id, Message.id)
            .select_from(Message).join(Conversation, Conversation.id == Message.conversation_id)
            .join(opening, opening.id == Message.turn_id)
            .where(opening.turn_state == "in_flight", Message.intent.has_key("media_result"),
                   or_(Message.intent.has_key("media_job"), Message.intent.has_key("export_job"),
                       Message.intent["media_permission"]["recovery_quote"].as_boolean().is_(True)))
            .where(~select(later.id).where(later.turn_id == opening.id, later.seq > Message.seq,
                                         (later.intent.has_key("editor_media") |
                                          (later.question.isnot(None) & later.answer.is_(None)))).exists())
            .order_by(Message.created_at).limit(32))).all()
    for project_id, receipt_id in rows:
        async with AsyncSessionLocal() as db:
            await continue_media_turn(db, await db.get(Project, project_id), await db.get(Message, receipt_id))
