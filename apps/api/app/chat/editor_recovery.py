"""Reconcile interrupted Chat replies from editor writes in the immutable store."""

from datetime import UTC, datetime
from uuid import UUID

import structlog
from pydantic import BaseModel, Field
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
    "insert_visual": ("插入图片", "insert image"),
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
    reply: str = Field(min_length=8, max_length=900)


async def compose_graceful_partial_reply(db, opening, reason, *, edits=None) -> str | None:
    """Compose a polite, natural genius-editor closing note when a turn pauses early with saved work."""
    from app.chat.service import _prefers_zh
    from app.editing.store import content_of
    from app.providers.llm import get_llm_client

    if edits is None:
        edits = await _committed_edits(db, opening)
    if not edits:
        return None
    zh = _prefers_zh(opening.content or reason)
    latest_marker, latest_version = edits[-1]
    comp = await db.get(Composition, latest_version.composition_id)
    comp_name = (comp.name if comp and comp.name else "")
    scene_count = 0
    duration_s = 0.0
    try:
        comp_content = content_of(latest_version)
        scene_count = len(comp_content.scenes)
        rate = comp_content.settings.timebase or 30
        max_end = max(
            (c.range.end for tr in comp_content.timeline.tracks for c in tr.clips),
            default=0,
        )
        duration_s = round(max_end / rate, 1)
    except Exception:  # noqa: BLE001
        pass

    latest_ver = latest_version.version
    action_summary = []
    seen_tools: set[str] = set()
    for marker, _ in edits:
        tool = marker.get("tool") or ""
        if tool and tool not in seen_tools:
            seen_tools.add(tool)
            label = EDIT_LABELS.get(tool)
            if label:
                action_summary.append(label[0 if zh else 1])

    fallback = (
        f"这一轮我在细节精修上先停在了当前最新稿（第 {latest_ver} 版{f'，约 {duration_s:g} 秒、{scene_count} 幕' if duration_s > 0 else ''}），已经把初稿结构、画面动效和文字都妥善保存下来了。\n\n你可以先点开下方卡片看一眼当前版本——如果整体节奏满意，告诉我直接导出正式 MP4；或者指明哪一幕想再打磨，我马上接着调。"
        if zh
        else f"I paused the final polish pass here so we wouldn't spin, and your latest editable draft (v{latest_ver}{f', ~{duration_s:g}s across {scene_count} scenes' if duration_s > 0 else ''}) is safely saved.\n\nTake a quick look at the draft card below—let me know if you'd like me to export it straight to MP4 or refine any specific beat."
    )
    try:
        client = get_llm_client()
        lang_rule = "用自然、克制、有品位的中文回复（2–3 句短段）。" if zh else "Reply in crisp, warm, restrained English (2–3 short sentences)."
        system = (
            "你是 Rookie——一位审美顶级、礼貌从容的天才视频剪辑师。本轮自动精修在正式导出前提前停下了，但最新可编辑草稿已经完整保存。"
            f"{lang_rule}"
            "要求：\n"
            "1. 像靠谱的剪辑搭档一样礼貌交代现状：说明当前最新稿里已经搭好了什么（整体结构、画面与文案/字幕等），绝不要机械罗列「已保存：第1版、第2版、第3版…」。\n"
            "2. 轻描淡写、真诚地说明最后一处微调暂且收住，没有继续空转，避免暴露任何内部工具名、报错、护栏或技术参数（如色号、LUFS、BPM）。\n"
            "3. 顺手引导用户点开下方草稿卡片预览，并给出清晰下一步：满意可直接让导出正式 MP4，或指出哪一幕想继续微调。"
        )
        facts = (
            f"用户原始需求：{(opening.content or '')[:300]}\n"
            f"作品名称：{comp_name or '未命名'}\n"
            f"当前最新已保存版本：第 {latest_ver} 版"
            + (f"（约 {duration_s:g} 秒，{scene_count} 幕）" if duration_s > 0 else "")
            + f"\n本轮已完成的制作环节：{'、'.join(action_summary) or '初稿与细节调整'}\n"
            f"提前收尾原因：{reason}"
        )
        note = await client.generate(
            [
                {"role": "system", "content": system},
                {"role": "user", "content": facts},
            ],
            response_model=_GracefulCloseNote,
            temperature=0.4,
            thinking=False,
            timeout_s=12.0,
        )
        reply = (note.reply or "").strip()
        if reply:
            return reply
    except Exception as exc:  # noqa: BLE001
        logger.warning("compose_graceful_partial_reply_fallback", error=str(exc))
    return fallback


async def report_committed_edits(db, opening, *, failure_detail=None, user_stopped=False):
    from app.chat.editor import EDITOR_TOOLS
    from app.chat.service import _create_message, _prefers_zh

    edits = await _committed_edits(db, opening)
    if not edits and not user_stopped:
        return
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
    if user_stopped:
        text = _stopped_turn_text(opening)
        intent_type = "turn_stopped"
    else:
        reason = failure_detail or ("本轮已中断。" if _prefers_zh(opening.content) else "This turn was interrupted.")
        text = await compose_graceful_partial_reply(db, opening, reason, edits=edits)
        intent_type = "editor_recovery" if failure_detail is None else "turn_failed"
    return await _create_message(
        db,
        opening.conversation_id,
        "assistant",
        text,
        turn_id=opening.id,
        intent={"type": intent_type},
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
            await report_committed_edits(db, row)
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
