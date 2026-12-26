"""Project chat requests, authorized decisions and TurnView streams."""

import asyncio
import json
import re
from datetime import UTC, datetime
from uuid import UUID, uuid4

import structlog
from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, Field, TypeAdapter
from sqlalchemy import delete, select

from app.agents.contexts import output_one_liner
from app.agents.tool_loop import BatchDeclared, BatchMember, ContextUsage, ReadExecuting
from app.platform.billing import CreditsInsufficientError
from app.chat.activity import (
    KIND_READ,
    KIND_RUN,
    KIND_DRAFT,
    STATUS_ACTIVE,
    ActivityProjector,
    frame_persistence,
    project_tool_detail,
)
from app.chat.turn_projection import active_action_label, conversation_turns, turn_changes
from app.chat.rewind import rewind_turn
from app.chat.run_bus import run_bus
from app.chat.service import (
    alloc_message_seq,
    TurnStopped,
    answer_question,
    _match_option,
    opening_state_after,
    append_activity_row,
    chat,
    compact_conversation_context,
    execute_chat_turn,
    list_conversation_messages,
    persist_partial_prose,
    prepare_chat_turn,
    record_activity_forensics,
    record_candidates_log,
    settle_activity_row,
    settle_failed_chat_turn,
    settle_refused_chat_turn,
    settle_streamed_prose,
    stop_turn,
    upsert_message_feedback,
)
from app.chat.turn_tools import make_tool_echo_delta_filter
from app.dependencies import DBDep, get_current_user_required
from app.models.schemas import (
    AnswerRequest,
    ChatMention,
    QuestionPayload,
    OptionAnswerRequest,
    ChatRequest,
    ChatTurnStopRequest,
    CompactConversationResponse,
    ConversationResponse,
    MessageFeedbackRequest,
    MessageFeedbackResponse,
    MessageFeedbackSummary,
    ProjectConversationSummary,
    RenameConversationRequest,
    RewindPreviewResponse,
    RewindRequest,
    RewindResultResponse,
)
from app.models.tables import Conversation, ExportJob, MediaJob, Message, Project, User
from app.pipeline.errors import user_error_line
from app.platform.conversation_context import (
    find_conversation,
    latest_pending_question,
    visible_conversation_message_filter,
)
from app.platform.project_context import get_output_for_user, get_project_for_user
from app.providers.llm.base import LLMError
from app.ui_locale import current_ui_language

logger = structlog.get_logger()

chat_router = APIRouter()


@chat_router.get("/conversation", response_model=ConversationResponse)
async def get_conversation(
    project_id: UUID,
    conversation_id: UUID | None = None,
    include_context: bool = False,
    db: DBDep = None,
    current_user: User = Depends(get_current_user_required),
) -> ConversationResponse | None:
    """Get a specific project conversation or the most recently active one.

    Returns 404 if no matching conversation exists yet.
    """
    await get_project_for_user(db, project_id, UUID(str(current_user.id)))
    conversation = await find_conversation(
        db,
        UUID(str(current_user.id)),
        project_id,
        conversation_id=conversation_id,
    )
    if conversation is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Conversation not found",
        )
    response = ConversationResponse.model_validate(conversation)
    compact = (conversation.context or {}).get("compact_summary")
    response.compact_summary = compact if isinstance(compact, dict) else None
    # Large model-facing history is opt-in; it is never accepted as input.
    if not include_context:
        response.context = None
    return response


def _sse(event: str, data: str) -> str:
    """One SSE frame (same wire format as the run-events stream)."""
    return f"event: {event}\ndata: {data}\n\n"


_HEARTBEAT_SECONDS = 15


def _new_activity_projector() -> ActivityProjector:
    from app.chat.intent import intent_router

    from app.chat.conversation_context import conversation_context_tool

    return ActivityProjector([*intent_router.tools, conversation_context_tool()])


_INTERNAL_TOOL_ERROR_RE = re.compile(
    r"Invalid\s+\w+\s+props|Check\s+get_\w+|Field\s+required|Extra\s+inputs\s+are\s+not\s+permitted|"
    r"Input\s+should\s+be|String\s+should\s+have|ValidationError|Include\s+the\s+complete\s+transition|"
    r"candidate_id|content_digest|base_version_id",
    re.I,
)


def _is_internal_tool_error(message: str | None) -> bool:
    if not message:
        return False
    return bool(_INTERNAL_TOOL_ERROR_RE.search(message))


def _make_activity_persister(
    queue: asyncio.Queue,
    projector: ActivityProjector,
    conversation_id: UUID,
    turn_id: UUID | None = None,
    owner_db=None,
    run_id: str | None = None,
):
    """每帧一行 + SSE 镜像 (ADR-108 §2/§3/§5)。"""
    open_rows: dict[str, tuple[UUID, dict]] = {}

    async def _append(frame: dict) -> None:
        try:
            from app.models.database import AsyncSessionLocal

            async with AsyncSessionLocal() as db:
                row = await append_activity_row(
                    db, conversation_id, frame, turn_id=turn_id, run_id=run_id
                )
                await db.commit()
            if frame["status"] == STATUS_ACTIVE:
                open_rows[frame["activity_id"]] = (row.id, frame)
            if queue is not None:
                await queue.refresh()
        except TurnStopped:
            raise
        except Exception as e:  # noqa: BLE001 — additive history is best-effort
            logger.warning(
                "activity_row_append_failed",
                conversation_id=str(conversation_id),
                error=str(e),
            )

    async def append_open_read(event=None):
        if isinstance(event, BatchDeclared):
            from sqlalchemy import func
            from app.chat.editor_recovery import editor_lock_key
            from app.models.database import AsyncSessionLocal

            if turn_id and owner_db is not None:
                await owner_db.execute(select(func.pg_advisory_xact_lock(editor_lock_key(turn_id))))
            declared = []
            async with AsyncSessionLocal() as db:
                for member in event.members:
                    stream_started = (
                        queue.consume_stream_start(member.tool_name)
                        if hasattr(queue, "consume_stream_start")
                        else None
                    )
                    frame = {
                        "activity_id": member.call_id, "kind": KIND_READ, "status": STATUS_ACTIVE,
                        "key": member.key, "at": datetime.now(UTC).isoformat(), "group_id": member.group_id,
                        "call_id": member.call_id, "tool_name": member.tool_name, "call_index": member.call_index,
                        "call_count": member.call_count, "call_state": "queued",
                        **({"stream_started_at": stream_started} if stream_started else {}),
                    }
                    row = await append_activity_row(
                        db, conversation_id, frame, turn_id=turn_id, run_id=run_id
                    )
                    declared.append((row, frame))
                await db.commit()
            for row, frame in declared:
                open_rows[frame["activity_id"]] = (row.id, frame)
                if queue is not None:
                    await queue.refresh()
            return
        if isinstance(event, BatchMember):
            if event.call_id in open_rows:
                row_id, frame = open_rows[event.call_id]
                merged = {**frame, "call_state": event.state, "key": event.key}
                if event.params is not None:
                    detail = project_tool_detail(event.tool_name, event.params)
                    if detail is not None:
                        merged["detail"] = detail
                if event.user_error and not _is_internal_tool_error(event.user_error):
                    merged["error"] = event.user_error[:500]
                if event.state == "running":
                    merged["started_at"] = datetime.now(UTC).isoformat()
                    open_rows[event.call_id] = (row_id, merged)
                else:
                    open_rows.pop(event.call_id)
                    merged["status"] = {"completed": "completed", "failed": "failed", "provider_unknown": "failed"}.get(event.state, "cancelled")
                    merged["settled_at"] = datetime.now(UTC).isoformat()
                    if event.duration_ms is not None:
                        merged["duration_ms"] = event.duration_ms
                await update_row(row_id, merged)
            return
        desc = projector.open_activity()
        if event and event.group_id and event.call_id in open_rows:
            # A batch also includes tools without a standalone Activity presentation.
            key = desc[2] if desc else open_rows[event.call_id][1]["key"]
            desc = (event.call_id, KIND_READ, key)
        if desc is None:
            return None
        activity_id, kind, key = desc
        detail = projector.open_activity_detail(activity_id)
        if detail is None and event is not None:
            detail = project_tool_detail(event.tool_name, getattr(event, "params", None))
        if activity_id in open_rows and event and event.group_id:
            row_id, frame = open_rows[activity_id]
            merged = {
                **frame,
                "call_state": "running",
                "retry_key": event.retry_key,
                "key": key,
                "started_at": datetime.now(UTC).isoformat(),
                **({"detail": detail} if detail is not None else {}),
            }
            open_rows[activity_id] = (row_id, merged)
            await update_row(row_id, merged)
            return
        if kind not in (KIND_READ, KIND_DRAFT, KIND_RUN) or activity_id in open_rows:
            return None
        stream_started = (
            queue.consume_stream_start(event.tool_name)
            if event is not None and hasattr(queue, "consume_stream_start")
            else None
        )
        await _append(
            {
                "activity_id": activity_id,
                **({"call_id": event.call_id, "tool_name": event.tool_name, "retry_key": event.retry_key} if event else {}),
                "kind": kind,
                "status": STATUS_ACTIVE,
                "key": key,
                "at": datetime.now(UTC).isoformat(),
                **({"stream_started_at": stream_started} if stream_started else {}),
                **({"detail": detail} if detail is not None else {}),
            }
        )

    async def update_row(row_id, frame):
        from app.models.database import AsyncSessionLocal

        async with AsyncSessionLocal() as db:
            await settle_activity_row(db, row_id, frame)
            await db.commit()
        if queue is not None:
            await queue.refresh()

    async def mirror(frame) -> None:
        """Persist-side mirror of one emitted activity frame — the mapping
        lives in ``frame_persistence`` (activity.py, 一法一座)."""
        action = frame_persistence(frame)
        if action == "append":
            await _append(frame.to_dict())  # born-terminal
            return
        updating = frame.status == STATUS_ACTIVE and frame.activity_id in open_rows
        if updating and open_rows[frame.activity_id][1].get("key") == frame.key:
            return
        if not updating and action != "settle":
            return
        entry = open_rows.get(frame.activity_id) if updating else open_rows.pop(frame.activity_id, None)
        if entry is None:
            return  # rejected before execute entry — never appended
        row_id, open_d = entry
        merged = {
            **open_d,
            "status": frame.status,
            "key": frame.key,
            **({} if updating else {"settled_at": frame.at}),
            **({"call_state": frame.status} if open_d.get("group_id") and not updating else {}),
        }
        if frame.duration_ms is not None:
            merged["duration_ms"] = frame.duration_ms
        if frame.detail is not None:
            merged["detail"] = frame.detail
        if frame.receipt is not None and frame.receipt.kind != "skill_read":
            merged["receipt"] = frame.receipt.model_dump(mode="json")
        try:
            await update_row(row_id, merged)
            if updating:
                open_rows[frame.activity_id] = (row_id, merged)
        except TurnStopped:
            raise
        except Exception as e:  # noqa: BLE001 — additive history is best-effort
            logger.warning(
                "activity_row_settle_failed",
                conversation_id=str(conversation_id),
                error=str(e),
            )

    async def cancel_open() -> None:
        """Client-disconnect path (BaseException — the sweep never runs):
        settle every appended-but-open row CANCELLED, so the durable
        transcript never claims a read is still in flight forever."""
        for row_id, open_d in list(open_rows.values()):
            merged = {**open_d, "status": "cancelled", "cancelled_at": datetime.now(UTC).isoformat()}
            if open_d.get("group_id"):
                merged["call_state"] = "not_executed" if open_d.get("call_state") == "queued" else "cancelled"
            try:
                await update_row(row_id, merged)
            except TurnStopped:
                continue
            except Exception as e:  # noqa: BLE001 — best-effort on teardown
                logger.warning("activity_row_cancel_failed", error=str(e))
        open_rows.clear()

    return append_open_read, mirror, cancel_open


def _make_loop_event_hook(queue: asyncio.Queue, projector: ActivityProjector, append_open_read, mirror, conversation_id=None):
    """The typed loop-event channel's SSE seat (U1): internal events in,
    user-safe activity frames out — the translation lives entirely in the
    projector. ReadExecuting additionally seats the row append (ADR-108)."""
    async def on_loop_event(event) -> None:
        if isinstance(event, ContextUsage):
            if queue is not None and conversation_id is not None:
                queue.send("conversation.context_usage", event.payload(conversation_id))
            return
        if isinstance(event, (BatchDeclared, BatchMember)):
            await append_open_read(event)
            return
        frames = projector.feed_event(event)
        if isinstance(event, ReadExecuting):
            await append_open_read(event)
        for frame in frames:
            await mirror(frame)

    return on_loop_event


def persistent_activity_hooks(db, conversation_id, turn_id):
    """No SSE subscriber: project JSON and Worker decisions into the same history."""
    projector = _new_activity_projector()
    append, mirror, cancel = _make_activity_persister(None, projector, conversation_id, turn_id, owner_db=db)

    async def on_tool_call(name):
        for frame in projector.name_known(name):
            await mirror(frame)

    return {"on_tool_call": on_tool_call,
            "on_loop_event": _make_loop_event_hook(None, projector, append, mirror)}, cancel


def _failure_detail(
    exc: Exception,
    ui_language: str,
    *,
    decision_committed: bool = False,
) -> str | dict:
    """Map an exception into a user-safe localized line or typed structured payload."""
    if isinstance(exc, CreditsInsufficientError):
        return {"code": "credits.insufficient", "balance": exc.balance, "required": exc.required}
    if isinstance(exc, HTTPException):
        return exc.detail if isinstance(exc.detail, dict) else str(exc.detail)
    if isinstance(exc, LLMError):
        return user_error_line(exc, ui_language)
    if getattr(exc, "user_key", None):
        return user_error_line(exc, ui_language)
    zh = (ui_language or "en").lower().startswith("zh")
    if decision_committed:
        return (
            "执行后续创作时遇到系统异常，你的确认选项与已采集素材已安全保留，点击重试即可继续。"
            if zh
            else "Something went wrong while continuing creation. Your selections and gathered materials are safely preserved — click Retry to resume."
        )
    return (
        "处理这一步时遇到系统异常，已完成的进度已保留，点击重试即可继续。"
        if zh
        else "Something went wrong during this step. Completed progress has been preserved — click Retry to continue."
    )


async def _turn_decision_committed(turn_id: UUID | None) -> bool:
    if turn_id is None:
        return False
    from app.models.database import AsyncSessionLocal

    try:
        async with AsyncSessionLocal() as db:
            opening = await db.get(Message, turn_id)
            if opening is None:
                return False
            intent = opening.intent or {}
            review = intent.get("creative_review") or {}
            if review.get("status") in {"approved", "direct"}:
                return True
            if intent.get("editor_commits"):
                return True
            media_row = await db.scalar(
                select(Message.id)
                .where(
                    Message.turn_id == turn_id,
                    Message.intent.has_key("editor_media"),
                )
                .limit(1)
            )
            return media_row is not None
    except Exception:
        logger.warning("failure_decision_committed_lookup_failed", turn_id=str(turn_id), exc_info=True)
        return False


def _build_failure_checkpoint(
    exc: Exception,
    detail: str | dict,
    *,
    run_id: str | None = None,
    decision_committed: bool = False,
) -> dict | None:
    """Build durable metadata for a FailureCheckpointCard when the failure is prose-backed."""
    if not isinstance(detail, str) or not detail.strip():
        return None
    if isinstance(exc, HTTPException) and 400 <= exc.status_code < 500:
        code = "request_rejected"
        retryable = False
    elif isinstance(exc, LLMError):
        code = "model_unavailable"
        retryable = True
    else:
        code = "execution_error"
        retryable = True
    return {
        "code": code,
        "run_id": run_id,
        "retryable": retryable,
        "decision_committed": decision_committed,
        "user_message": detail,
    }


# Strong references to active and detached turn tasks so Python's GC never
# drops a turn running after an SSE disconnect, while explicit /stop can still
# cancel the exact in-flight task immediately.
_ACTIVE_TURN_TASKS: dict[UUID, asyncio.Task] = {}
_DETACHED_TASKS: set[asyncio.Task] = set()


def _register_turn_task(turn_id: UUID | None, task: asyncio.Task | None) -> None:
    if turn_id is None or task is None:
        return
    _ACTIVE_TURN_TASKS[turn_id] = task

    def _cleanup(done_task: asyncio.Task) -> None:
        if _ACTIVE_TURN_TASKS.get(turn_id) is done_task:
            _ACTIVE_TURN_TASKS.pop(turn_id, None)

    task.add_done_callback(_cleanup)


def _cancel_active_turn_task(turn_id: UUID) -> bool:
    task = _ACTIVE_TURN_TASKS.pop(turn_id, None)
    if task is not None and not task.done():
        task.cancel()
        return True
    return False


def _retain_detached_task(task: asyncio.Task) -> None:
    _DETACHED_TASKS.add(task)

    def _on_done(done_task: asyncio.Task) -> None:
        _DETACHED_TASKS.discard(done_task)
        if done_task.cancelled():
            return
        exc = done_task.exception()
        if exc is not None:
            logger.warning("detached_turn_task_failed", error=str(exc))

    task.add_done_callback(_on_done)


class TurnStream:
    _SILENT_STREAM_TOOLS = frozenset({
        "update_focus",
        "update_steps",
        "load_skill",
        "resolve_pending_question",
        "record_creative_decision",
        "freeze_director_ledger",
    })

    def __init__(self):
        self.queue = asyncio.Queue()
        self.conversation_id = None
        self.turn_id = None
        self.previous = {}
        self.partial_id = None
        self.closing = None
        self.detached = False
        self.streaming_tool = None
        self.streaming_tool_started_at: dict[str, str] = {}
        self.ui_language = "zh"
        self.lock = asyncio.Lock()

    def consume_stream_start(self, tool_name: str | None) -> str | None:
        if not tool_name:
            return None
        return self.streaming_tool_started_at.pop(tool_name, None)

    def send(self, event, payload):
        frame = _sse(event, json.dumps(payload, ensure_ascii=False))
        if self.conversation_id:
            run_bus.observe_frame(self.conversation_id, str(self.turn_id), frame)
        if not self.detached:
            self.queue.put_nowait(frame)

    async def prime(self, db, conversation_id):
        turns = await conversation_turns(db, conversation_id)
        self.previous = {turn["turn_id"]: turn for turn in turns}

    async def start(self, conversation_id, turn_id):
        self.conversation_id, self.turn_id = conversation_id, turn_id
        run_bus.start_run(conversation_id, run_id=str(turn_id), turn_id=turn_id)
        _register_turn_task(turn_id, asyncio.current_task())
        await self.refresh(started=True)

    async def refresh(self, *_args, settled=False, current_only=False, started=False):
        if self.turn_id is None:
            return
        from app.models.database import AsyncSessionLocal

        async with self.lock:
            async with AsyncSessionLocal() as reader:
                turns = await conversation_turns(
                    reader, self.conversation_id, current_turn=self.turn_id if current_only else None
                )
            for turn in turns:
                tid = turn["turn_id"]
                if (
                    tid == str(self.turn_id)
                    and not settled
                    and turn.get("status") == "working"
                    and self.streaming_tool
                ):
                    work = turn.setdefault(
                        "work",
                        {"collapsed": False, "items": [], "started_at_ms": turn["user"]["at"], "elapsed_ms": 0},
                    )
                    work["live_label"] = active_action_label(
                        self.streaming_tool, self.ui_language.lower().startswith("zh")
                    )
                prev = self.previous.get(tid)
                self.previous[tid] = turn
                if tid != str(self.turn_id) and prev == turn:
                    continue
                header = {"conversation_id": str(self.conversation_id), "turn_id": tid, "seq": turn["seq"]}
                if prev is None or ((settled or started) and tid == str(self.turn_id)):
                    self.send("turn.settled" if settled else "turn.started", {**header, "turn": turn})
                    continue
                for name, patch in turn_changes(prev, turn):
                    # The owning stream sends its terminal snapshot after all
                    # hooks close. Other turns may finish in this refresh.
                    if name == "turn.settled" and tid == str(self.turn_id):
                        continue
                    self.send(name, {**header, **patch})

    def hooks(self, db):
        projector = _new_activity_projector()
        append, mirror, cancel = _make_activity_persister(
            self, projector, self.conversation_id, self.turn_id, owner_db=db, run_id=str(self.turn_id)
        )

        async def close(outcome):
            from app.models.database import AsyncSessionLocal

            if outcome == "stopped":
                await cancel()
                return
            for frame in projector.sweep(outcome):
                await mirror(frame)
            if rejected := projector.rejected_calls():
                async with AsyncSessionLocal() as writer:
                    await record_activity_forensics(
                        writer, self.conversation_id, ref=str(uuid4()), rejections=rejected
                    )
                    await writer.commit()

        self.closing = close

        async def delta(fragment):
            from app.models.database import AsyncSessionLocal

            self.streaming_tool = None
            self.streaming_tool_started_at.clear()
            async with AsyncSessionLocal() as writer:
                row = await persist_partial_prose(
                    writer, self.conversation_id, self.turn_id, fragment, message_id=self.partial_id
                )
                await writer.commit()
                self.partial_id = row.id
            await self.refresh(current_only=True)

        async def note(*_args):
            self.partial_id = None
            self.streaming_tool = None
            self.streaming_tool_started_at.clear()
            await self.refresh()

        async def tool(name):
            for frame in projector.name_known(name):
                await mirror(frame)

        async def tool_stream(name):
            if not name or name in self._SILENT_STREAM_TOOLS or self.streaming_tool == name:
                return
            self.streaming_tool = name
            self.streaming_tool_started_at.setdefault(name, datetime.now(UTC).isoformat())
            await self.refresh(current_only=True)

        raw_loop_event = _make_loop_event_hook(self, projector, append, mirror, self.conversation_id)

        async def loop_event(event):
            if self.streaming_tool is not None and not isinstance(event, ContextUsage):
                self.streaming_tool = None
            await raw_loop_event(event)
            if not isinstance(event, (ContextUsage, BatchDeclared, BatchMember, ReadExecuting)):
                self.streaming_tool_started_at.clear()

        async def activity(key, count):
            await mirror(projector.explore_milestone(key, count=count))

        async def candidates(event):
            from app.models.database import AsyncSessionLocal

            async with AsyncSessionLocal() as writer:
                await record_candidates_log(
                    writer, self.conversation_id, [event], ref=str(uuid4()), turn_id=self.turn_id
                )
                await writer.commit()
            await self.refresh()

        prose = make_tool_echo_delta_filter(delta)
        prose.work_started = lambda: bool(
            (self.previous.get(str(self.turn_id), {}).get("work") or {}).get("items")
        )
        return dict(
            on_delta=prose,
            on_tool_call=tool,
            on_tool_stream=tool_stream,
            on_interim_prose=note,
            on_activity=activity,
            on_candidates=candidates,
            on_row_append=self.refresh,
            on_loop_event=loop_event,
        )

    async def run(self, operation, language):
        self.ui_language = language or "zh"
        outcome = "completed"
        try:
            await operation(self)
        except (TurnStopped, asyncio.CancelledError):
            outcome = "stopped"
        except Exception as exc:
            if self.turn_id and isinstance(exc, LLMError) and exc.user_key == "provider_content_blocked":
                reply = await settle_refused_chat_turn(
                    self.turn_id, self.conversation_id, user_error_line(exc, language)
                )
                outcome = "completed" if reply is not None else "stopped"
                return
            outcome = "failed"
            logger.exception("chat_execution_failed", turn_id=str(self.turn_id))
            decision_committed = await _turn_decision_committed(self.turn_id)
            detail = _failure_detail(exc, language, decision_committed=decision_committed)
            if self.turn_id:
                topup = isinstance(detail, dict) and detail.get("code") == "credits.insufficient"
                line = ("积分不足" if language.startswith("zh") else "Insufficient credits") if topup else detail
                await settle_failed_chat_turn(
                    self.turn_id, self.conversation_id, line if isinstance(line, str) else None,
                    checkpoint=_build_failure_checkpoint(
                        exc, detail, run_id=str(self.turn_id), decision_committed=decision_committed,
                    ),
                    credit_topup=detail if topup else None,
                )
            else:
                self.send("turn.settled", {"error": detail})
        finally:
            try:
                try:
                    if self.closing:
                        await self.closing(outcome)
                except TurnStopped:
                    pass
                finally:
                    await self.refresh(settled=True)
            finally:
                if self.conversation_id:
                    run_bus.finish_run(self.conversation_id, str(self.turn_id))
                self.queue.put_nowait(None)

    async def frames(self, operation, language):
        task = asyncio.create_task(self.run(operation, language))
        _retain_detached_task(task)
        try:
            while True:
                try:
                    frame = await asyncio.wait_for(self.queue.get(), timeout=_HEARTBEAT_SECONDS)
                except TimeoutError:
                    yield ": heartbeat\n\n"
                    continue
                if frame is None:
                    break
                yield frame
        finally:
            self.detached = True


def _turn_stream(user_id, data, ui_language, previous_conversation_id=None):
    async def operation(stream):
        from app.models.database import AsyncSessionLocal
        from app.chat.titles import maybe_refine_titles_after_turn

        async with AsyncSessionLocal() as db:
            if previous_conversation_id:
                await stream.prime(db, previous_conversation_id)
            prepared = await prepare_chat_turn(db, user_id, data)
            await stream.start(prepared.conversation_id, prepared.user_message.id)
            await execute_chat_turn(db, prepared, data, run_id=str(stream.turn_id), **stream.hooks(db))
        try:
            await maybe_refine_titles_after_turn(stream.conversation_id, data.project_id)
        except Exception:
            logger.warning("chat_title_refinement_failed", exc_info=True)

    return TurnStream().frames(operation, ui_language)


async def _answer_with_projection(db, user_id, message_id, data, stream=None):
    hooks = {}
    close = None

    async def committed(message, _run_id):
        nonlocal close
        next_id = (message.intent or {}).get("answer_turn_id")
        tid = UUID(next_id) if next_id else message.turn_id
        if stream is None:
            durable, close = persistent_activity_hooks(db, message.conversation_id, tid)
            hooks.update(durable)
        else:
            await stream.start(message.conversation_id, tid)
            hooks.update(stream.hooks(db))

    def dispatch(name):
        async def forward(*args):
            if name in hooks:
                await hooks[name](*args)

        if name == "on_delta":
            forward.work_started = lambda: "on_delta" in hooks and hooks["on_delta"].work_started()
        return forward

    names = ["on_tool_call", "on_loop_event"]
    if stream is not None:
        names.extend(["on_delta", "on_tool_stream", "on_interim_prose", "on_activity", "on_candidates", "on_row_append"])
    try:
        message, _ = await answer_question(
            db,
            user_id,
            message_id,
            data,
            on_decision_committed=committed,
            **{name: dispatch(name) for name in names},
        )
        return message
    finally:
        if close:
            await close()


def _answer_stream(user_id, message_id, data, ui_language):
    async def operation(stream):
        from app.models.database import AsyncSessionLocal

        async with AsyncSessionLocal() as db:
            owner = await db.scalar(
                select(Message.conversation_id)
                .join(Conversation)
                .where(Message.id == message_id, Conversation.user_id == user_id)
            )
            if owner:
                await stream.prime(db, owner)
            message = await _answer_with_projection(db, user_id, message_id, data, stream)
            if stream.turn_id is None:
                await stream.start(message.conversation_id, message.turn_id)

    return TurnStream().frames(operation, ui_language)


def _resume_stream(user_id, conversation_id, ui_language):
    async def operation(stream):
        from app.models.database import AsyncSessionLocal
        from app.chat.service import _plan_turn, _lock_turn_for_final_commit
        from app.metering import bind_conversation_turn, fold_conversation_usage

        async with AsyncSessionLocal() as db:
            conversation = await db.get(Conversation, conversation_id)
            await stream.prime(db, conversation_id)
            project = await db.get(Project, conversation.project_id)
            from sqlalchemy import func
            from app.chat.editor_recovery import editor_lock_key

            async with AsyncSessionLocal() as writer:
                opening = await writer.scalar(
                    select(Message)
                    .where(Message.conversation_id == conversation_id, Message.role == "user",
                           Message.turn_state.is_distinct_from("retracted"))
                    .order_by(Message.seq.desc())
                    .limit(1)
                    .with_for_update()
                )
                if opening is None or opening.turn_state not in ("failed", "cancelled"):
                    raise HTTPException(409, "No interrupted turn to resume")
                # Publish in_flight only after the outer writer owns the recovery
                # lock. A history GET on another device may arrive before the
                # first tool, and previous attempts can already have batch rows.
                if not await db.scalar(select(func.pg_try_advisory_xact_lock(editor_lock_key(opening.id)))):
                    raise HTTPException(409, "This turn is still running")
                intent = dict(opening.intent or {})
                last_write = await writer.scalar(
                    select(func.max(func.coalesce(Message.updated_at, Message.created_at)))
                    .where(Message.turn_id == opening.id)
                )
                if last_write is not None:
                    pause = max(0, int((datetime.now(UTC) - last_write).total_seconds() * 1000))
                    intent["retry_wait_ms"] = intent.get("retry_wait_ms", 0) + pause
                intent.pop("stop_requested_at", None)
                intent.pop("focus", None)
                intent.pop("focus_seq", None)
                if steps := intent.get("steps"):
                    intent["steps"] = [
                        {**s, "status": "in_progress"} if s["status"] in ("failed", "stopped") else s
                        for s in steps
                    ]
                intent["resume_after_seq"] = await alloc_message_seq(conversation_id, writer)
                intent["revision_seq"] = intent["resume_after_seq"]
                opening.intent, opening.turn_state = intent, "in_flight"
                await writer.execute(
                    delete(Message).where(
                        Message.turn_id == opening.id, Message.intent["type"].astext == "partial"
                    )
                )
                await writer.commit()
            await stream.start(conversation_id, opening.id)
            from app.providers.llm.base import bind_chat_model, bind_media_models, bind_reasoning_effort

            with (
                bind_reasoning_effort(intent.get("reasoning_effort")),
                bind_chat_model(intent.get("chat_model"), user_id=user_id),
                bind_media_models(intent.get("media_models")),
                bind_conversation_turn(
                    conversation_id=conversation_id, turn_id=opening.id, project_id=project.id
                ) as usage,
            ):
                msg, _ = await _plan_turn(
                    db,
                    user_id,
                    conversation,
                    project,
                    ChatRequest(
                        project_id=project.id,
                        conversation_id=conversation_id,
                        message=opening.content,
                        mentions=opening.mentions,
                        attachments=opening.attachments,
                        skill=intent.get("skill"),
                    ),
                    recent=await list_conversation_messages(db, conversation_id),
                    turn_id=opening.id,
                    run_id=str(opening.id),
                    **stream.hooks(db),
                )
            await fold_conversation_usage(
                db,
                user_id=user_id,
                project_id=project.id,
                accrued=usage.accrued,
                turn_id=opening.id,
                billing_phase="resume",
            )
            opening = await _lock_turn_for_final_commit(db, opening.id)
            await settle_streamed_prose(db, opening, msg)
            opening.turn_state = opening_state_after(msg)
            await db.commit()

    return TurnStream().frames(operation, ui_language)


async def _turn_envelope(db, conversation_id, turn_id):
    turns = await conversation_turns(db, conversation_id)
    turn = next(turn for turn in turns if turn["turn_id"] == str(turn_id))
    return {
        "conversation_id": str(conversation_id),
        "turn_id": turn["turn_id"],
        "seq": turn["seq"],
        "turn": turn,
    }


@chat_router.post("", status_code=status.HTTP_201_CREATED)
async def send_chat_message(
    data: ChatRequest,
    request: Request,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
):
    """Send a message to the project's chat.

    The backend locates or creates the conversation, builds the context, and
    dispatches any background work. With ``Accept: text/event-stream`` the
    response streams TurnView updates. JSON returns the settled TurnView.
    """
    # Access check stays pre-stream on the request session — a 404/403 here is
    # a plain HTTP error on both paths.
    await get_project_for_user(db, data.project_id, UUID(str(current_user.id)))
    conversation = await find_conversation(db, current_user.id, data.project_id, data.conversation_id)
    existing_id = conversation.id if conversation else None
    plain = not (
        data.first_message
        or data.mentions
        or data.attachments
        or data.skill
        or data.template_id
        or data.template_version_id
        or data.persona_id
    )
    if existing_id and plain:
        pending = await latest_pending_question(db, existing_id)
        if pending and not (pending.intent or {}).get("media_permission"):
            question = QuestionPayload.model_validate(pending.question)
            match = _match_option(data.message, question.options) if not question.items else None
            if match:
                choice = OptionAnswerRequest(
                    kind="option",
                    option_id=match.id,
                    reasoning_effort=data.reasoning_effort,
                    chat_model=data.chat_model,
                    media_models=data.media_models,
                )
                return await answer_message(pending.id, choice, request, db, current_user)
    if "text/event-stream" not in request.headers.get("accept", ""):
        try:
            opening = await chat(db, UUID(str(current_user.id)), data)
            return await _turn_envelope(db, opening.conversation_id, opening.id)
        except LLMError as e:
            # Provider failure on the one-shot path — same honesty rule as
            # the SSE frame: 502 with the localized line, never a fabricated
            # default plan (editor dub endpoint precedent, routes/outputs).
            raise HTTPException(
                status.HTTP_502_BAD_GATEWAY,
                user_error_line(e, current_ui_language() or "en"),
            ) from e
    # The generator owns a separate session. Release the preflight read
    # before a long-lived response can occupy a second pool connection.
    await db.close()
    return StreamingResponse(
        _turn_stream(UUID(str(current_user.id)), data, current_ui_language() or "en", existing_id),
        media_type="text/event-stream",
        status_code=status.HTTP_200_OK,
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@chat_router.post("/turns/{turn_id}/stop")
async def stop_chat_turn(
    turn_id: UUID,
    data: ChatTurnStopRequest,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> dict:
    """Settle Stop once, atomically, at the client-visible frontier."""
    message = await db.get(Message, turn_id)
    conversation = await db.get(Conversation, message.conversation_id) if message else None
    if (
        message is None
        or message.role != "user"
        or message.turn_state == "retracted"
        or message.turn_id != turn_id
        or conversation is None
        or conversation.user_id != current_user.id
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Turn not found")
    state = await stop_turn(db, turn_id, data)
    if state == "cancelled":
        _cancel_active_turn_task(turn_id)
    turns = await conversation_turns(db, conversation.id)
    return {"turn": next(t for t in turns if t["turn_id"] == str(turn_id))}


@chat_router.get(
    "/conversations/{conversation_id}/turns/{turn_id}/rewind-preview",
    response_model=RewindPreviewResponse,
)
async def preview_chat_rewind(
    conversation_id: UUID, turn_id: UUID, db: DBDep,
    current_user: User = Depends(get_current_user_required),
):
    return await rewind_turn(db, current_user.id, conversation_id, turn_id)


@chat_router.post(
    "/conversations/{conversation_id}/turns/{turn_id}/rewind",
    response_model=RewindResultResponse,
)
async def rewind_chat_turn(
    conversation_id: UUID, turn_id: UUID, db: DBDep,
    data: RewindRequest = RewindRequest(),
    current_user: User = Depends(get_current_user_required),
):
    return await rewind_turn(db, current_user.id, conversation_id, turn_id, data)


def _conversation_model_preferences(messages: list[Message]) -> tuple[str | None, str | None]:
    """Return the latest non-retracted user turn's (chat_model, reasoning_effort)."""
    chat_model: str | None = None
    reasoning_effort: str | None = None
    for row in reversed(messages):
        if row.role != "user":
            continue
        intent = row.intent if isinstance(row.intent, dict) else None
        if not intent:
            continue
        if chat_model is None:
            raw_model = intent.get("chat_model")
            if isinstance(raw_model, str) and raw_model.strip():
                chat_model = raw_model.strip()
        if reasoning_effort is None:
            raw_effort = intent.get("reasoning_effort")
            if isinstance(raw_effort, str) and raw_effort.strip():
                reasoning_effort = raw_effort.strip()
        if chat_model is not None and reasoning_effort is not None:
            break
    return chat_model, reasoning_effort


@chat_router.get("/conversations/{id}")
async def conversation_history(
    id: UUID, db: DBDep, current_user: User = Depends(get_current_user_required)
):
    conversation = await db.get(Conversation, id)
    if conversation is None or conversation.user_id != current_user.id:
        raise HTTPException(404, "Conversation not found")
    from app.chat.editor_recovery import recover_interrupted_edits
    from app.chat.conversation_context import history_context_usage

    if await recover_interrupted_edits(db, id):
        await db.commit()
    messages = await list_conversation_messages(db, id)
    chat_model, reasoning_effort = _conversation_model_preferences(messages)
    return {
        "turns": await conversation_turns(db, id),
        "compact_summary": (conversation.context or {}).get("compact_summary"),
        "context_usage": await history_context_usage(db, conversation, messages),
        "chat_model": chat_model,
        "reasoning_effort": reasoning_effort,
    }


@chat_router.patch("/conversations/{conversation_id}", response_model=ProjectConversationSummary)
async def rename_chat_conversation(
    conversation_id: UUID,
    data: RenameConversationRequest,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> ProjectConversationSummary:
    """Rename an owned project conversation."""
    from sqlalchemy import func

    conversation = await db.get(Conversation, conversation_id, with_for_update=True)
    if (
        conversation is None
        or conversation.user_id != current_user.id
        or conversation.project_id is None
        or conversation.asset_id is not None
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Conversation not found")
    conversation.title = data.title
    conversation.title_user_edited = True
    conversation.context = {**(conversation.context or {}), "title_user_edited": True}
    conversation.updated_at = datetime.now(UTC)
    await db.commit()
    await db.refresh(conversation)
    msg_count = int(
        await db.scalar(
            select(func.count(Message.id)).where(
                Message.conversation_id == conversation.id,
                Message.role.in_(("user", "assistant")),
                visible_conversation_message_filter(),
            )
        )
        or 0
    )
    has_active_job = bool(
        await db.scalar(
            select(ExportJob.id)
            .join(Message, ExportJob.receipt_id == Message.id)
            .where(
                Message.conversation_id == conversation.id,
                ExportJob.status.in_(("queued", "running")),
            )
            .limit(1)
        )
        or await db.scalar(
            select(MediaJob.id)
            .join(Message, MediaJob.receipt_id == Message.id)
            .where(
                Message.conversation_id == conversation.id,
                MediaJob.status.in_(("queued", "running")),
            )
            .limit(1)
        )
    )
    pending_q = await latest_pending_question(db, UUID(str(conversation.id)))
    has_pending_question = bool(
        pending_q
        and isinstance(pending_q.question, dict)
        and (pending_q.question.get("options") or pending_q.question.get("items"))
    )
    compact = (conversation.context or {}).get("compact_summary")
    return ProjectConversationSummary(
        id=conversation.id,
        project_id=conversation.project_id,
        title=conversation.title,
        created_at=conversation.created_at,
        updated_at=conversation.updated_at,
        message_count=msg_count,
        has_active_job=has_active_job,
        has_pending_question=has_pending_question,
        compacted=bool(isinstance(compact, dict) and compact.get("summary")),
        compacted_at=compact.get("compacted_at") if isinstance(compact, dict) else None,
    )


@chat_router.delete("/conversations/{conversation_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_chat_conversation(
    conversation_id: UUID,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> None:
    """Delete an owned project conversation when it has no active or unsettled jobs."""
    from sqlalchemy import String, cast, delete, func
    from app.models.tables import CreditTransaction
    from app.platform.billing import settled_job_amounts
    from app.ui_locale import current_ui_language

    conversation = await db.scalar(
        select(Conversation)
        .where(
            Conversation.id == conversation_id,
            Conversation.user_id == current_user.id,
            Conversation.project_id.is_not(None),
            Conversation.asset_id.is_(None),
        )
        .with_for_update()
    )
    if conversation is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Conversation not found")

    message_ids = list(
        await db.scalars(
            select(Message.id).where(Message.conversation_id == conversation.id)
        )
    )
    if message_ids:
        conflict = (
            "该对话仍有正在执行或待核对费用的任务，暂时无法删除。"
            if (current_ui_language() or "").startswith("zh")
            else "This conversation has active work or unsettled charges. Try again after settlement."
        )
        for model, ref_key in ((MediaJob, "media_job_id"), (ExportJob, "export_id")):
            jobs = (
                await db.execute(
                    select(model, Message.intent)
                    .join(Message, model.receipt_id == Message.id)
                    .where(model.receipt_id.in_(message_ids))
                )
            ).all()
            if not jobs:
                continue
            if any(job.status not in {"succeeded", "failed", "cancelled"} for job, _ in jobs):
                raise HTTPException(status.HTTP_409_CONFLICT, conflict)
            job_ids = [job.id for job, _ in jobs]
            reference = CreditTransaction.ref[ref_key].astext
            totals = (
                await db.execute(
                    select(reference, CreditTransaction.kind, func.sum(CreditTransaction.amount))
                    .join(model, cast(model.id, String) == reference)
                    .where(
                        model.id.in_(job_ids),
                        CreditTransaction.user_id == current_user.id,
                        CreditTransaction.kind.in_(("hold", "release", "capture")),
                    )
                    .group_by(reference, CreditTransaction.kind)
                )
            ).all()
            amounts = {(key, kind): amount for key, kind, amount in totals}
            for job, intent in jobs:
                result = (intent or {}).get("media_result") or {}
                expected = settled_job_amounts(job, result, export=model is ExportJob)
                if expected is None or any(
                    amounts.get((str(job.id), kind), 0) != value
                    for kind, value in expected.items()
                ):
                    raise HTTPException(status.HTTP_409_CONFLICT, conflict)

        await db.execute(delete(MediaJob).where(MediaJob.receipt_id.in_(message_ids)))
        await db.execute(delete(ExportJob).where(ExportJob.receipt_id.in_(message_ids)))

    await db.execute(delete(Conversation).where(Conversation.id == conversation.id))
    await db.commit()


@chat_router.post(
    "/conversations/{conversation_id}/compact",
    response_model=CompactConversationResponse,
)
async def compact_chat_conversation(
    conversation_id: UUID,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> CompactConversationResponse:
    """Compact settled history of an owned conversation into context['compact_summary']."""
    conversation = await db.get(Conversation, conversation_id)
    if conversation is None or conversation.user_id != current_user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Conversation not found")
    record = await compact_conversation_context(db, conversation)
    return CompactConversationResponse(
        conversation_id=conversation.id,
        summary=record["summary"],
        key_decisions=list(record.get("key_decisions") or []),
        compacted_through_seq=int(record["compacted_through_seq"]),
        compacted_at=record["compacted_at"],
        message_count=int(record["message_count"]),
    )


@chat_router.post(
    "/messages/{message_id}/feedback",
    response_model=MessageFeedbackResponse,
)
async def submit_message_feedback(
    message_id: UUID,
    data: MessageFeedbackRequest,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> MessageFeedbackResponse:
    """Record or clear per-user good/bad evaluation feedback with a frozen turn snapshot."""
    row = await upsert_message_feedback(
        db,
        UUID(str(current_user.id)),
        message_id,
        rating=data.rating,
        reason=data.reason,
        tags=data.tags,
    )
    if row is None:
        return MessageFeedbackResponse(message_id=message_id, feedback=None)
    return MessageFeedbackResponse(
        message_id=message_id,
        feedback=MessageFeedbackSummary(
            rating=row.rating,
            reason=row.reason,
            tags=list(row.tags or []),
            updated_at=row.updated_at,
        ),
    )


@chat_router.get("/skills")
async def list_chat_skills(
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> dict:
    """Selectable video Skills; creative bodies stay server-side."""
    from app.skills.resolution import list_available_skills

    options = await list_available_skills(db, owner_id=UUID(str(current_user.id)))
    return {"items": [option.model_dump(mode="json") for option in options]}


@chat_router.get("/references")
async def list_chat_references(
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> dict:
    """The existing mention picker gets a small owner-scoped global feed."""
    from app.models.tables import Asset, CompositionVersion, Output
    from app.pipeline.outputs import is_delivered_output, visible_outputs_stmt
    assets = (await db.scalars(select(Asset).where(Asset.user_id == current_user.id)
        .order_by(Asset.created_at.desc()).limit(100))).all()
    outputs = (await db.scalars(visible_outputs_stmt().join(Project, Output.project_id == Project.id)
        .where(Project.user_id == current_user.id)
        .order_by(Output.created_at.desc()).limit(100))).all()
    delivered = [output for output in outputs if is_delivered_output(output)]
    version_ids = list(dict.fromkeys(
        output.composition_version_id for output in delivered
        if output.composition_version_id is not None
    ))
    versions = list((
        await db.execute(select(CompositionVersion).where(CompositionVersion.id.in_(version_ids)))
    ).scalars().all()) if version_ids else []
    version_numbers = {version.id: version.version for version in versions}
    return {
        "assets": [{"id": str(a.id), "title": a.title or a.display_name or str(a.id),
                    "type": a.type.value} for a in assets],
        "outputs": [{"id": str(o.id), "type": o.type,
                     "name": (o.payload or {}).get("name") or output_one_liner(o) or o.type,
                     "composition_version_number": version_numbers.get(o.composition_version_id)}
                    for o in delivered],
    }


@chat_router.get("/video/versions/{version_id}/storyboard")
async def read_video_storyboard(
    version_id: UUID,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
    scrub: str | None = None,
    output_id: UUID | None = None,
    include_waveforms: bool = False,
) -> dict:
    """The canonical storyboard DTO behind a presenting message block.
    Tools use the complete facts; the visible reply is the LLM's grounded
    Markdown overview. Owner-scoped; an unknown/foreign version reads 404,
    never a leak."""
    from app.editing.service import video_version_read  # deferred: editing seam
    from app.editing.store import CompositionNotFound, PermissionDenied
    from app.models.schemas import VideoRangeScrubTarget, VideoScrubTarget
    from app.tools.video.preview import ScrubTargetError, enrich_video_scrub

    try:
        read = await video_version_read(
            db, owner_id=UUID(str(current_user.id)), version_id=version_id,
            include_dialogue=scrub is None,
            include_waveforms=include_waveforms,
        )
        if output_id is not None:
            from app.editing.output_transcript import output_words
            from app.models.tables import Output, Project

            output = await db.scalar(select(Output).join(Project, Project.id == Output.project_id).where(
                Output.id == output_id, Output.composition_version_id == version_id, Project.user_id == current_user.id,
            ))
            if output is None:
                raise HTTPException(404, "Output not found")
            # Keep proofread subtitle words (tagged with cue_id) when available; otherwise prefer frozen output_words.
            has_proofread_subtitles = bool(read.get("words") and any(w.get("cue_id") for w in read["words"]))
            if not has_proofread_subtitles:
                fallback_words = await output_words(db, current_user.id, output.render_spec)
                if fallback_words:
                    read["words"] = fallback_words
        if scrub is None:
            from app.chat.script_pictures import script_pictures

            read["script_pictures"] = await script_pictures(db, current_user.id, read)
            return read
        try:
            target = TypeAdapter(VideoScrubTarget | VideoRangeScrubTarget).validate_python(json.loads(scrub))
        except (ValueError, TypeError, json.JSONDecodeError):
            raise HTTPException(422, "Invalid Scrub target") from None
        return await enrich_video_scrub(
            db, read, owner_id=UUID(str(current_user.id)), target=target
        )
    except ScrubTargetError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    except (CompositionNotFound, PermissionDenied):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Video version not found",
        ) from None


@chat_router.get("/video/versions/{version_id}/preview.mp4")
async def scoped_preview_mp4(
    version_id: UUID, scrub: str, content_digest: str, db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> Response:
    from app.tools.video.preview import ScrubTargetError, render_preview

    read = await read_video_storyboard(version_id, db, current_user, scrub)
    if read["content_digest"] != content_digest:
        raise HTTPException(409, "Preview version digest mismatch")
    preview = read["video_preview"]
    if preview["status"] != "ready":
        raise HTTPException(422, "The selected window has unavailable media")
    spec = preview["video_spec"]
    try:
        return Response(await render_preview(spec), media_type="video/mp4", headers={"Cache-Control": "private, no-store"})
    except ScrubTargetError as exc:
        raise HTTPException(422, str(exc)) from exc


class VideoClipRevision(BaseModel):
    base_ref: dict
    track_id: str = Field(min_length=1, max_length=64)
    clip: dict
    request_id: str = Field(min_length=1, max_length=120)


@chat_router.put("/video/versions/{version_id}/clips/{clip_id}")
async def revise_video_clip(
    version_id: UUID,
    clip_id: str,
    data: VideoClipRevision,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> dict:
    """Apply one complete Clip from the deterministic Scrub Input gesture."""
    from app.editing.edits import ClipEntityWrite
    from app.editing.schemas import Clip
    from app.editing.service import revise_video
    from app.editing.store import (
        CompositionNotFound,
        ContentDigestMismatch,
        PermissionDenied,
        StaleBase,
    )
    from app.models.schemas import ReviseVideoArgs, VideoVersionRef

    base_ref = VideoVersionRef.model_validate(data.base_ref)
    clip = Clip.model_validate(data.clip)
    if (
        base_ref.composition_version_id != version_id
        or clip.clip_id != clip_id
        or clip.object.kind != "text"
    ):
        raise HTTPException(422, "The Scrub target does not match this saved version")
    args = ReviseVideoArgs(
        base_ref=base_ref,
        clips=[ClipEntityWrite(track_id=data.track_id, clip=clip)],
    )
    try:
        return await revise_video(
            db,
            owner_id=UUID(str(current_user.id)),
            args=args,
            request_id=f"scrub:{data.request_id}",
        )
    except (StaleBase, ContentDigestMismatch):
        raise HTTPException(
            409, "This video changed elsewhere. Reopen the current version before applying."
        ) from None
    except (CompositionNotFound, PermissionDenied):
        raise HTTPException(404, "Video version not found") from None
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None


class VideoPresentationComplete(BaseModel):
    composition_version_id: UUID
    presentation_digest: str


@chat_router.post("/messages/{message_id}/video-presentation")
async def complete_video_presentation(
    message_id: UUID,
    data: VideoPresentationComplete,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> dict:
    """Client completed the creative overview; this is not user approval."""
    message = await db.get(Message, message_id)
    conversation = await db.get(Conversation, message.conversation_id) if message else None
    if conversation is None:
        raise HTTPException(404, "Presentation not found")
    project = await get_project_for_user(db, conversation.project_id, current_user.id)
    await db.refresh(project, with_for_update=True)
    await db.refresh(message, with_for_update=True)
    if message.turn_state == "retracted":
        raise HTTPException(404, "Presentation not found")
    from app.editing.service import video_version_read
    from app.models.schemas import ProjectBrief
    stored = ProjectBrief.model_validate(project.pending_brief or {})
    receipt = stored.video_presentation or {}
    expected = str(data.composition_version_id)
    read = await video_version_read(db, owner_id=current_user.id,
                                    version_id=data.composition_version_id)
    block = next((b for b in message.blocks or []
                  if b.get("composition_version_id") == expected
                  and b.get("kind") == "video_storyboard"
                  and (b.get("scrub") or {}).get("kind") != "range"), None)
    if (not block or block.get("content_digest", read["content_digest"]) != read["content_digest"]
            or read["presentation_digest"] != data.presentation_digest):
        raise HTTPException(409, "Presentation does not match the saved version")
    # The block is a version reference, while its presentation receipt lives
    # outside the immutable version. A refresh ACKs the DTO actually shown
    # now and re-stamps that receipt; an old presentation hash still fails.
    message.blocks = [
        {**b, "content_digest": read["content_digest"],
         "presentation_digest": data.presentation_digest,
         "presentation_complete": True} if b is block else b
        for b in message.blocks
    ]
    # Completion belongs to the message even when another work is now active.
    if receipt.get("presented_message_id") != str(message_id):
        await db.commit()
        return {"accepted": False}
    if receipt.get("composition_version_id") != expected or receipt.get("content_digest", read["content_digest"]) != read["content_digest"]:
        raise HTTPException(409, "Presentation receipt is stale")
    receipt = {**receipt, "content_digest": read["content_digest"],
               "presentation_digest": data.presentation_digest,
               "presentation_complete": True}
    project.pending_brief = stored.model_copy(
        update={"video_presentation": receipt}
    ).model_dump(mode="json")
    await db.commit()
    return {"accepted": True}


@chat_router.post("/messages/{id}/answer")
async def answer_message(
    id: UUID,
    data: AnswerRequest,
    request: Request,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
):
    """Commit a decision and return or stream its owning TurnView."""
    if "text/event-stream" not in request.headers.get("accept", ""):
        message = await _answer_with_projection(db, current_user.id, id, data)
        return await _turn_envelope(db, message.conversation_id, (message.intent or {}).get("answer_turn_id") or message.turn_id)
    return StreamingResponse(
        _answer_stream(
            UUID(str(current_user.id)), id, data, current_ui_language() or "en"
        ),
        media_type="text/event-stream",
        status_code=status.HTTP_200_OK,
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@chat_router.post("/conversations/{conversation_id}/resume")
async def resume_conversation_run(
    conversation_id: UUID,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
):
    """Resume a conversation after a failure checkpoint without duplicating the user turn."""
    conversation = await db.get(Conversation, conversation_id)
    if conversation is None or UUID(str(conversation.user_id)) != UUID(str(current_user.id)):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Conversation not found")
    if run_bus.active_run(conversation_id) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "A run is already active in this conversation")
    await db.close()
    return StreamingResponse(
        _resume_stream(
            UUID(str(current_user.id)), conversation_id, current_ui_language() or "en"
        ),
        media_type="text/event-stream",
        status_code=status.HTTP_200_OK,
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@chat_router.get("/conversations/{conversation_id}/events")
async def stream_conversation_events(
    conversation_id: UUID,
    after_seq: int = 0,
    db: DBDep = None,
    current_user: User = Depends(get_current_user_required),
):
    """Re-attachable SSE stream: catches up persisted rows with seq > after_seq
    and subscribes to any in-flight RunEventBus stream for seamless tab-switch recovery."""
    conversation = await db.get(Conversation, conversation_id)
    if conversation is None or UUID(str(conversation.user_id)) != UUID(str(current_user.id)):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Conversation not found")
    await db.close()

    async def _gen():
        from app.models.database import AsyncSessionLocal
        # Subscribe before taking the snapshot so commits during the read are queued.
        async with run_bus.subscribe(conversation_id) as (state, sub_q):
            async with AsyncSessionLocal() as reader:
                turns = await conversation_turns(reader, conversation_id)
            for turn in turns:
                if turn["seq"] >= after_seq or turn is turns[-1]:
                    yield _sse("turn.started", json.dumps({"turn": turn, "seq": turn["seq"], "turn_id": turn["turn_id"]}))
            cursors = {t["turn_id"]: t["seq"] for t in turns}
            while sub_q is not None:
                try:
                    item = await asyncio.wait_for(sub_q.get(), timeout=_HEARTBEAT_SECONDS)
                except TimeoutError:
                    yield ": heartbeat\n\n"
                    continue
                if item is None:
                    break
                data = json.loads(item.split("data: ", 1)[1])
                if item.startswith("event: conversation.context_usage\n") or data.get("seq", 0) > cursors.get(data.get("turn_id"), -1):
                    yield item
            # An export worker may outlive the HTTP execution or run in another process.
            while True:
                async with AsyncSessionLocal() as reader:
                    updated = await conversation_turns(reader, conversation_id)
                for turn in updated:
                    if turn not in turns:
                        event = "turn.started" if turn["status"] in ("working", "streaming_final") else "turn.settled"
                        yield _sse(event, json.dumps({"turn": turn, "seq": turn["seq"], "turn_id": turn["turn_id"]}))
                if not any(t["status"] in ("working", "streaming_final") for t in updated):
                    return
                turns = updated
                await asyncio.sleep(1)

    return StreamingResponse(
        _gen(),
        media_type="text/event-stream",
        status_code=status.HTTP_200_OK,
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


# ---- Output regeneration (ADR-058) ------------------------------------------
# The card's Regenerate click IS the pointing gesture: this endpoint is an
# Agent Interface operation wearing an /outputs URL — it synthesizes the
# user's chat turn with the output riding as an @-mention chip. It lives in
# the chat layer (its transport), mounted at /api/v1/outputs by the
# composition root (Phase 5 dependency direction — pipeline never imports
# chat; moved verbatim from pipeline/routes/outputs.py).

outputs_regenerate_router = APIRouter()

CLIP_TYPES = {"clip"}
DERIVATIVE_TYPES = {"post", "quotes", "carousel", "article"}


class OutputRegenerateRequest(BaseModel):
    """Request to regenerate an output with an optional instruction."""

    instruction: str | None = Field(
        default=None,
        description="Steering prompt for the regeneration.",
    )
    target_language: str = Field(
        default="en",
        description="Target language code, e.g. en/zh/fr/de/es/it",
    )


@outputs_regenerate_router.post("/{output_id}/regenerate", response_model=dict)
async def regenerate_output(
    output_id: UUID,
    data: OutputRegenerateRequest,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> dict:
    """Queue regeneration of a single output through the generic chat layer."""
    output = await get_output_for_user(db, output_id, UUID(str(current_user.id)))
    if output.type not in CLIP_TYPES | DERIVATIVE_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Output type {output.type} is not regenerable",
        )
    # 归档不可变 (Final Hardening B2, ADR-091 §5): regenerating an archived
    # version would rewrite history in place — restore it first.
    if output.archived_at is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Archived version is read-only — restore it first "
            "(POST /outputs/{id}/restore)",
        )

    project = await db.get(Project, output.project_id)
    if project is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Project not found",
        )

    # The fallback message lands in the MAIN project conversation's history
    # as the user's own turn (asset-scoped chats are retired, ADR-041 D8) —
    # localize it like every other server-composed user-facing line.
    zh = (current_ui_language() or "en").startswith("zh")
    type_label = (
        {"clip": "视频", "quotes": "金句卡", "post": "帖子",
         "carousel": "轮播", "article": "文章"}.get(output.type, output.type)
        if zh else output.type
    )
    result = await chat(
        db,
        UUID(str(current_user.id)),
        ChatRequest(
            project_id=UUID(str(project.id)),
            message=data.instruction or (
                f"重做这个{type_label}" if zh else f"Regenerate this {output.type}"
            ),
            # Asset-scoped conversations are retired (ADR-041 D8): the card's
            # Regenerate click IS the pointing gesture, so the output rides as
            # an @-mention chip (ADR-058 — the definite-reference channel; the
            # pinned id resolves the revision target deterministically).
            mentions=[
                ChatMention(
                    type="output",
                    id=str(output_id),
                    label=output_one_liner(output) or output.type,
                )
            ],
        ),
    )

    envelope = await _turn_envelope(db, result.conversation_id, result.id)
    return {
        "message_id": (envelope["turn"].get("final_reply") or {}).get("message_id"),
        "conversation_id": envelope["conversation_id"],
    }


@chat_router.get("/projects/{project_id}/style-frames/{snapshot_id}")
async def get_style_frame(
    project_id: UUID, snapshot_id: UUID, db: DBDep,
    current_user: User = Depends(get_current_user_required),
):
    from app.chat.style_frames import presented_frame
    from app.tools.video.style_frames import png_bytes

    project = await get_project_for_user(db, project_id, current_user.id)
    try:
        snap, _, _ = await presented_frame(db, project, snapshot_id)
        png = await png_bytes(snap)
    except ValueError:
        raise HTTPException(404, "Frame unavailable.") from None
    return Response(png, media_type="image/png", headers={
        "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
    })


class FrameView(BaseModel):
    visible_at_ms: int = Field(gt=0, lt=10**14)
    surface: str = Field(pattern="^(chat|document)$")


@chat_router.post("/projects/{project_id}/style-frames/{snapshot_id}/visible", status_code=204)
async def record_style_frame_view(
    project_id: UUID, snapshot_id: UUID, view: FrameView, db: DBDep,
    current_user: User = Depends(get_current_user_required),
):
    from app.chat.style_frames import presented_frame

    project = await get_project_for_user(db, project_id, current_user.id)
    try:
        _, opening, _ = await presented_frame(db, project, snapshot_id, lock=True)
    except ValueError:
        raise HTTPException(404, "Frame unavailable.") from None
    views = (opening.intent or {}).get("frame_views", {})
    if str(snapshot_id) not in views:
        observation = {**view.model_dump(), "received_at": datetime.now(UTC).isoformat()}
        opening.intent = {**opening.intent, "frame_views": {**views, str(snapshot_id): observation}}
        await db.commit()
    return Response(status_code=204)
