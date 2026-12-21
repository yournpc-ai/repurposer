"""Linear chat rewind. The review, edit receipts and immutable versions are the only checkpoints."""

from datetime import UTC, datetime
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import cast, func, select, update
from sqlalchemy.dialects.postgresql import JSONB, JSONPATH
from sqlalchemy.ext.asyncio import AsyncSession

from app.chat.context import compact_cutoff
from app.chat.conversation_context import loaded_skill_ids
from app.models.schemas import (
    RewindComposition,
    RewindDocument,
    RewindPreviewResponse,
    RewindRequest,
    RewindResultResponse,
)
from app.models.tables import (
    Composition,
    CompositionVersion,
    Conversation,
    ExportJob,
    MediaJob,
    Message,
)
from app.ui_locale import current_ui_language


async def _timeline_changes(
    db: AsyncSession, conversation: Conversation, rows, *, lock: bool
) -> list[tuple[Composition, RewindComposition]]:
    # A review records the head *before* the opening. Template commits can
    # carry only a request id, and a first edit can initialize a work mid-turn.
    bases = {}
    requests = set()
    written = set()
    for row in rows:
        review = row.review or {}
        if row.role == "user" and review.get("composition_id") and review.get("version_id"):
            bases.setdefault(UUID(review["composition_id"]), UUID(review["version_id"]))
        for edit in row.commits or []:
            if edit.get("request"):
                requests.add(edit["request"])
            if edit.get("version_id"):
                written.add(UUID(edit["version_id"]))
            if edit.get("composition_id") and edit.get("base_version_id"):
                bases.setdefault(UUID(edit["composition_id"]), UUID(edit["base_version_id"]))
        if (row.media or {}).get("placed") and row.media.get("version_id"):
            written.add(UUID(row.media["version_id"]))

    if not (bases or requests or written):
        return []
    version = CompositionVersion
    edited = select(version.composition_id).where(
        version.request_id.in_(requests) | version.id.in_(written)
    )
    query = (
        select(Composition)
        .where(
            Composition.owner_id == conversation.user_id,
            Composition.origin_project_id == conversation.project_id,
            Composition.id.in_(bases) | Composition.id.in_(edited),
        )
        .order_by(Composition.id)
    )
    works = list(await db.scalars(query.with_for_update() if lock else query))
    # Read only lineage metadata. After a previous rewind the parent may be
    # several version numbers behind, so version subtraction is not an edit count.
    versions = {
        v.id: v
        for v in await db.execute(
            select(
                version.id,
                version.composition_id,
                version.version,
                version.base_version_id,
                version.request_id,
            ).where(version.composition_id.in_([w.id for w in works]))
        )
    }
    changes = []
    for work in works:
        head = versions.get(work.current_version_id)
        if not head or head.composition_id != work.id:
            continue
        base = versions.get(bases.get(work.id))
        target = head
        edits = 0
        fallback = False
        while target.base_version_id:
            # A proposal presented after an edit may itself point to that edit.
            # A matching receipt takes precedence. Only untagged legacy writes
            # fall back to a recorded checkpoint on this work.
            if target.request_id not in requests and target.id not in written:
                if (
                    target.request_id
                    or not base
                    or base.composition_id != work.id
                    or target.version <= base.version
                ):
                    break
                fallback = True
            parent = versions.get(target.base_version_id)
            if not parent or parent.composition_id != work.id or parent.version >= target.version:
                break
            target = parent
            edits += 1
            if target == base:
                fallback = False
        # An untagged version is ambiguous when the recorded checkpoint
        # isn't an ancestor of this head.
        if edits and not fallback:
            changes.append((work, head, target, edits))

    if not changes:
        return []
    ids = {v.id for _, head, target, _ in changes for v in (head, target)}
    clips = dict(
        (
            await db.execute(
                select(
                    version.id,
                    func.jsonb_array_length(
                        func.jsonb_path_query_array(
                            version.timeline,
                            cast("$.tracks[*].clips[*]", JSONPATH),
                        )
                    ),
                ).where(version.id.in_(ids))
            )
        ).all()
    )
    return [
        (
            work,
            RewindComposition(
                composition_id=work.id,
                name=work.name,
                current_version=head.version,
                current_version_id=head.id,
                current_clip_count=clips[head.id],
                target_version=target.version,
                target_version_id=target.id,
                target_clip_count=clips[target.id],
                edit_count=edits,
            ),
        )
        for work, head, target, edits in changes
    ]


def _rewind_context(context, rows, start):
    context = dict(context or {})
    if compact_cutoff(context.get("compact_summary")) >= start:
        context.pop("compact_summary")
    context.pop("context_usage", None)
    removed = {str(r.id) for r in rows}
    items = [item for item in context.get("items", []) if item.get("turn_id") not in removed]
    context["items"] = items
    if working := context.get("working_context"):
        # The next opening takes its goal from the last surviving review.
        questions = removed | {r.answered_question_id for r in rows if r.answered_question_id}
        context["working_context"] = {
            **working,
            "active_goal": {},
            "latest_preview": None,
            "user_decisions": [
                d
                for d in working.get("user_decisions", [])
                if d.get("question_id") not in questions
            ],
            "active_skills": list(
                dict.fromkeys(
                    sid
                    for item in items
                    if item.get("tool") == "load_skill" and item.get("ok")
                    for sid in loaded_skill_ids(item.get("arguments"), item.get("text"))
                )
            ),
        }
    return context


async def rewind_turn(
    db: AsyncSession,
    user_id: UUID,
    conversation_id: UUID,
    turn_id: UUID,
    request: RewindRequest | None = None,
) -> RewindPreviewResponse | RewindResultResponse:
    conversation = await db.scalar(
        select(Conversation).where(
            Conversation.id == conversation_id,
            Conversation.user_id == user_id,
        )
    )
    if not conversation:
        raise HTTPException(404, "Conversation not found")
    scope = (
        Message.conversation_id == conversation_id,
        Message.turn_state.is_distinct_from("retracted"),
    )
    opening = (*scope, Message.role == "user", Message.turn_id == Message.id)
    in_flight = select(Message.id).where(*scope, Message.turn_state == "in_flight").limit(1)
    # A writer may hold the opening lock throughout a long-running turn.
    # Return a conflict immediately and recheck after locking on the idle path.
    busy = bool(await db.scalar(in_flight))
    if request is not None and not busy:
        # Serialize with prepare_chat_turn. As in Stop and answer, lock the
        # opening before the conversation so a resume cannot slip past us.
        if conversation.project_id:
            await db.execute(
                select(func.pg_advisory_xact_lock(conversation.project_id.int % (1 << 63)))
            )
        await db.scalar(
            select(Message.id)
            .where(*opening)
            .order_by(Message.seq.desc())
            .limit(1)
            .with_for_update()
        )
        await db.refresh(conversation, with_for_update=True)
        busy = bool(await db.scalar(in_flight))

    target = (
        await db.execute(
            select(
                Message.seq,
                Message.content,
                Message.intent["answered_question_id"].astext.label("answered_question_id"),
            ).where(
                *opening,
                Message.id == turn_id,
                Message.seq.is_not(None),
            )
        )
    ).one_or_none()
    if target is None:
        raise HTTPException(404, "Turn not found")

    billed = False
    for job in (ExportJob, MediaJob):
        receipts = await db.execute(
            select(
                job.status,
                job.authorized_credits,
                Message.intent["media_result"]["charged_credits"].as_integer(),
            )
            .join(Message, Message.id == job.receipt_id)
            .where(
                *scope,
                job.status.in_(("queued", "running"))
                | ((job.status == "succeeded") & (Message.seq >= target.seq)),
            )
        )
        for job_status, authorized, charged in receipts:
            if job_status in ("queued", "running"):
                busy = True
            elif (charged if charged is not None else authorized) > 0:
                billed = True
    reason = None
    if busy:
        reason = (
            "请先停止当前正在进行的制作，或等待制作完成后再回溯。"
            if (current_ui_language() or conversation.ui_language or "").startswith("zh")
            else "Stop the current production or wait for it to finish before rewinding."
        )
        if request is not None:
            raise HTTPException(409, reason)

    tail = (*scope, Message.seq >= target.seq)
    rows = (
        await db.execute(
            select(
                Message.id,
                Message.role,
                Message.turn_id,
                Message.blocks,
                Message.intent["creative_review"].label("review"),
                Message.intent["editor_commits"].label("commits"),
                Message.intent["media_result"].label("media"),
                Message.intent["answered_question_id"].astext.label("answered_question_id"),
            )
            .where(*tail)
            .order_by(Message.seq)
        )
    ).all()
    count = sum(r.role == "user" and r.id == r.turn_id for r in rows)
    documents = [
        RewindDocument(
            id=b["id"], title=b.get("title") or "", frame_count=len(b.get("frames") or [])
        )
        for row in rows
        for b in row.blocks or []
        if b.get("kind") == "director_script" and b.get("id")
    ]
    changes = []
    if request is None or request.revert_timeline:
        changes = await _timeline_changes(db, conversation, rows, lock=request is not None)
    compositions = [change for _, change in changes]
    if request is None:
        return RewindPreviewResponse(
            can_rewind=not busy,
            blocked_reason=reason,
            retracted_turns=count,
            compositions=compositions,
            documents=documents,
            has_billed_artifacts=billed,
        )

    now = datetime.now(UTC)
    await db.execute(
        update(Message)
        .where(*tail)
        .values(
            turn_state="retracted",
            intent=func.coalesce(Message.intent, cast({}, JSONB)).op("||")(
                cast({"retracted_at": now.isoformat()}, JSONB)
            ),
        )
    )
    removed_ids = {str(r.id) for r in rows}
    reopened_question_ids: list[UUID] = []
    for row in rows:
        qid = row.answered_question_id
        if qid and qid not in removed_ids:
            try:
                reopened_question_ids.append(UUID(qid))
            except ValueError:
                pass
    reopened_target_question = False
    if reopened_question_ids:
        surviving_asks = list(
            await db.scalars(
                select(Message).where(
                    *scope,
                    Message.id.in_(reopened_question_ids),
                    Message.seq < target.seq,
                )
            )
        )
        for ask_msg in surviving_asks:
            ask_msg.answer = None
            ask_msg.intent = {
                k: v for k, v in (ask_msg.intent or {}).items() if k != "answer_turn_id"
            }
            if target.answered_question_id == str(ask_msg.id):
                reopened_target_question = True
    for work, change in changes:
        work.current_version_id = change.target_version_id
    conversation.context = _rewind_context(conversation.context, rows, target.seq)
    await db.commit()
    return RewindResultResponse(
        restored_user_text="" if reopened_target_question else (target.content or ""),
        retracted_turn_count=count,
        retracted_document_ids=[d.id for d in documents],
        reverted_compositions=compositions,
    )
