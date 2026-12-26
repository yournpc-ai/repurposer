"""Project router."""

import hashlib
import hmac
import re
from datetime import UTC, datetime, timedelta
from uuid import UUID

import httpx
import jwt
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.responses import StreamingResponse
from starlette.background import BackgroundTask
from sqlalchemy import Float, Integer, String, cast, delete, func, or_, select, update
from sqlalchemy.dialects.postgresql import JSONPATH
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.dependencies import DBDep, get_current_user, get_current_user_required
from app.editing.timing import ticks_to_frames
from app.models.schemas import (
    AssetStatus,
    AssetType,
    BulkDeleteRequest,
    CreateConversationRequest,
    PublicationState,
    ChatOutputEntry,
    ProjectConversationSummary,
    ProjectCreate,
    ProjectResponse,
    ProjectResultsResponse,
    ProjectUpdate,
    director_script_view,
)
from app.models.tables import (
    Asset,
    Composition,
    CompositionVersion,
    Conversation,
    ConversationUsage,
    CreditTransaction,
    ExportJob,
    LoginSession,
    MediaJob,
    NarrationAlignment,
    SourceSnapshot,
    Message,
    Output,
    Persona,
    Project,
    Publication,
    User,
)
from app.pipeline.outputs import (
    chat_delivery_output_ids,
    is_delivered_output,
    output_to_response,
)
from app.pipeline.rendering import absolutize_video
from app.platform.auth import session_claims
from app.platform.billing import settled_job_amounts
from app.platform.conversation_context import (
    get_project_prompt,
    visible_conversation_message_filter,
)
from app.platform.project_context import get_project_for_user
from app.providers import storage
from app.providers.storage import is_export_location, matches_export_location, resolve_stored_url
from app.ui_locale import current_ui_language

router = APIRouter()


@router.post("", response_model=ProjectResponse, status_code=status.HTTP_201_CREATED)
async def create_project(
    data: ProjectCreate,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> Project:
    """Create a new project."""
    if data.persona_id:
        persona_result = await db.execute(
            select(Persona).where(
                Persona.id == data.persona_id,
                Persona.user_id == current_user.id,
            )
        )
        persona = persona_result.scalar_one_or_none()
        if not persona:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Persona not found",
            )

    project = Project(**data.model_dump(), user_id=current_user.id)
    from app.editing.store import project_timeline

    db.add(project)
    await db.flush()
    await project_timeline(db, project)
    await db.commit()
    await db.refresh(project)
    return project


@router.get("", response_model=list[ProjectResponse])
async def list_projects(
    db: DBDep,
    current_user: User | None = Depends(get_current_user),
    persona_id: UUID | None = None,
    skip: int = 0,
    limit: int = 100,
    include_thumbnail: bool = True,
) -> list[ProjectResponse]:
    """List projects for the current user, with a representative clip thumbnail.

    Left-joins each project to its earliest rendered clip (by created_at) so
    the home page can show a real video thumbnail + duration/aspect badge
    without a second round trip per card.
    """
    # Projects are private to their owner; anonymous users see nothing.
    if not current_user:
        return []
    has_messages = (
        select(Message.id)
        .join(Conversation, Message.conversation_id == Conversation.id)
        .where(Conversation.project_id == Project.id)
        .exists()
    )
    # Direct edits can produce a real timeline without a chat. Ignore the
    # empty timeline provisioned for every newly created project.
    has_clips = (
        select(Composition.id)
        .join(CompositionVersion, CompositionVersion.id == Composition.current_version_id)
        .where(
            Composition.origin_project_id == Project.id,
            Composition.owner_id == current_user.id,
            CompositionVersion.timeline.path_exists(cast("$.tracks[*].clips[*]", JSONPATH)),
        )
        .exists()
    )
    last_chat = (
        select(
            Conversation.project_id.label("project_id"),
            func.max(Message.created_at).label("last_chat_at"),
        )
        .join(Message, Message.conversation_id == Conversation.id)
        .where(
            Conversation.user_id == current_user.id,
            Conversation.project_id.isnot(None),
            Message.role.in_(("user", "assistant")),
            visible_conversation_message_filter(),
        )
        .group_by(Conversation.project_id)
        .subquery()
    )
    query = (
        select(Project, last_chat.c.last_chat_at)
        .outerjoin(last_chat, last_chat.c.project_id == Project.id)
        .where(Project.user_id == current_user.id, or_(has_messages, has_clips))
    )
    if include_thumbnail:
        thumb = (
            select(
                Output.project_id.label("project_id"),
                Output.id.label("output_id"),
                Output.files["video"].as_string().label("video_url"),
                cast(
                    func.floor(cast(Output.payload["duration"].as_string(), Float)), Integer
                ).label("duration"),
                Output.render_spec.label("render_spec"),
            )
            .distinct(Output.project_id)
            .where(Output.type == "video")
            .where(Output.files.has_key("video"))
            .order_by(Output.project_id, Output.created_at.asc())
            .subquery()
        )
        query = query.outerjoin(thumb, thumb.c.project_id == Project.id).add_columns(
            thumb.c.output_id, thumb.c.video_url, thumb.c.duration, thumb.c.render_spec
        )
    if persona_id:
        query = query.where(Project.persona_id == persona_id)
    query = (
        query.order_by(
            func.coalesce(last_chat.c.last_chat_at, Project.updated_at, Project.created_at).desc().nulls_last(),
            Project.id,
        )
        .offset(skip)
        .limit(limit)
    )
    result = await db.execute(query)
    if not include_thumbnail:
        responses = []
        for project, last_chat_at in result:
            resp = ProjectResponse.model_validate(project)
            if last_chat_at is not None:
                resp.updated_at = last_chat_at
            responses.append(resp)
        return responses

    responses = []
    for project, last_chat_at, output_id, video_url, duration, render_spec in result:
        resp = ProjectResponse.model_validate(project)
        if last_chat_at is not None:
            resp.updated_at = last_chat_at
        if is_export_location(video_url):
            if matches_export_location(video_url, current_user.id, project.id, output_id):
                resp.thumbnail_url = resolve_stored_url(video_url)
        else:
            resp.thumbnail_url = resolve_stored_url(video_url)
        resp.thumbnail_duration = duration
        resp.thumbnail_aspect = (render_spec or {}).get("aspect")
        responses.append(resp)
    return responses


@router.get("/{project_id}", response_model=ProjectResponse)
async def get_project(
    project_id: UUID,
    db: DBDep,
    current_user: User | None = Depends(get_current_user),
) -> ProjectResponse:
    """Get project by ID."""
    project = await get_project_for_user(db, project_id, current_user.id if current_user else None)
    return ProjectResponse.model_validate(project)


@router.get("/{project_id}/results", response_model=ProjectResultsResponse)
async def get_project_results(
    project_id: UUID,
    db: DBDep,
    current_user: User | None = Depends(get_current_user),
) -> dict:
    """Read the owned project, original instruction, presentation and asset status."""
    project = await get_project_for_user(
        db, project_id, current_user.id if current_user else None
    )

    # The original prompt is the first user message in the project-scoped conversation.
    prompt = await get_project_prompt(db, project_id)

    assets_result = await db.execute(
        select(Asset).where(Asset.project_id == project_id).order_by(Asset.created_at)
    )
    assets = list(assets_result.scalars().all())

    return {
        "project": project,
        "prompt": prompt,
        "assets": assets,
        "pending_brief": project.pending_brief,
    }


@router.put("/{project_id}", response_model=ProjectResponse)
async def update_project(
    project_id: UUID,
    data: ProjectUpdate,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> Project:
    """Update project."""
    project = await get_project_for_user(
        db, project_id, current_user.id
    )

    update_data = data.model_dump(exclude_unset=True)
    for field, value in update_data.items():
        setattr(project, field, value)
    if "title" in update_data and str(update_data["title"] or "").strip():
        project.title_user_edited = True

    await db.commit()
    await db.refresh(project)
    return project


async def _jobs_settled(db, project_ids, user_id):
    for model, ref_key in ((MediaJob, "media_job_id"), (ExportJob, "export_id")):
        jobs = (await db.execute(
            select(model, Message.intent).join(Message, Message.id == model.receipt_id)
            .where(model.project_id.in_(project_ids)).order_by(model.id)
        )).all()
        if not jobs:
            continue
        if any(job.status not in {"succeeded", "failed", "cancelled"} for job, _ in jobs):
            return False
        reference = CreditTransaction.ref[ref_key].astext
        totals = (await db.execute(
            select(reference, CreditTransaction.kind, func.sum(CreditTransaction.amount))
            .join(model, cast(model.id, String) == reference)
            .where(model.project_id.in_(project_ids), CreditTransaction.user_id == user_id,
                   CreditTransaction.kind.in_(("hold", "release", "capture")))
            .group_by(reference, CreditTransaction.kind)
        )).all()
        amounts = {(key, kind): amount for key, kind, amount in totals}
        for job, intent in jobs:
            result = (intent or {}).get("media_result") or {}
            expected = settled_job_amounts(job, result, export=model is ExportJob)
            if expected is None or any(
                amounts.get((str(job.id), kind), 0) != value for kind, value in expected.items()
            ):
                return False
    return True


def _snapshot_keys(value):
    if isinstance(value, dict):
        for field, child in value.items():
            if field.endswith("storage_key") and isinstance(child, str):
                yield child
            else:
                yield from _snapshot_keys(child)
    elif isinstance(value, list):
        for child in value:
            yield from _snapshot_keys(child)


async def _delete_projects(db: AsyncSession, ids: list[UUID], user_id: UUID) -> None:
    ids = sorted(set(ids))
    owned = (await db.scalars(
        select(Project.id).where(Project.id.in_(ids), Project.user_id == user_id)
        .order_by(Project.id).with_for_update()
    )).all()
    if len(owned) != len(ids):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Project not found")
    busy = (
        select(Asset.id).where(Asset.project_id.in_(ids), or_(
            Asset.processing_status == AssetStatus.PROCESSING,
            (Asset.processing_status == AssetStatus.PENDING) & Asset.processing_requested_at.is_not(None),
        )),
        select(NarrationAlignment.id).join(SourceSnapshot, SourceSnapshot.id == NarrationAlignment.audio_snapshot_id)
        .where(SourceSnapshot.origin_project_id.in_(ids), NarrationAlignment.status.in_(("PENDING", "PROCESSING"))),
        select(Publication.id).where(Publication.project_id.in_(ids),
            Publication.state.in_((PublicationState.SCHEDULED, PublicationState.PUBLISHING, PublicationState.UNKNOWN))),
    )
    conflict = ("该项目仍有正在执行或待核对费用的任务，暂时无法删除。"
                if (current_ui_language() or "").startswith("zh")
                else "This project has active work or unsettled charges. Try again after settlement.")
    if not await _jobs_settled(db, ids, user_id):
        raise HTTPException(status.HTTP_409_CONFLICT, conflict)
    for query in busy:
        if await db.scalar(query.limit(1)):
            raise HTTPException(status.HTTP_409_CONFLICT, conflict)

    # Snapshots outlive both their asset and their birth project. A web
    # manifest also pins images inside its frozen page and element records.
    snapshots = await db.execute(select(SourceSnapshot.storage_key, SourceSnapshot.meta).where(
        SourceSnapshot.owner_id == user_id,
        or_(*(SourceSnapshot.storage_key.startswith(f"{user_id}/projects/{pid}/") for pid in ids)),
    ))
    preserved = frozenset(key for source, meta in snapshots for key in (source, *_snapshot_keys(meta)))
    await db.execute(delete(MediaJob).where(MediaJob.project_id.in_(ids)))
    await db.execute(delete(ExportJob).where(ExportJob.project_id.in_(ids)))
    await db.execute(delete(Publication).where(Publication.project_id.in_(ids)))
    await db.execute(delete(Output).where(Output.project_id.in_(ids)))
    await db.execute(delete(Asset).where(Asset.project_id.in_(ids)))
    await db.execute(update(ConversationUsage).where(ConversationUsage.project_id.in_(ids)).values(project_id=None))
    await db.execute(delete(Project).where(Project.id.in_(ids)))
    await db.commit()
    for project_id in ids:
        await storage.delete_project_files(project_id, user_id, preserve=preserved)


@router.delete("/{project_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_project(
    project_id: UUID, db: DBDep, current_user: User = Depends(get_current_user_required),
) -> None:
    await _delete_projects(db, [project_id], current_user.id)


@router.post("/bulk-delete", status_code=status.HTTP_204_NO_CONTENT)
async def bulk_delete_projects(
    request: BulkDeleteRequest, db: DBDep, current_user: User = Depends(get_current_user_required),
) -> None:
    await _delete_projects(db, request.ids, current_user.id)


@router.get("/{project_id}/chat/outputs", response_model=list[ChatOutputEntry])
async def list_chat_delivered_outputs(
    project_id: UUID,
    db: DBDep,
    current_user: User | None = Depends(get_current_user),
) -> list[ChatOutputEntry]:
    """The Chat's exact delivered Outputs, including archived history."""
    await get_project_for_user(
        db, project_id, current_user.id if current_user else None
    )
    messages = list((
        await db.execute(
            select(Message)
            .join(Conversation, Message.conversation_id == Conversation.id)
            .where(
                Conversation.project_id == project_id, Message.role == "assistant",
                Message.turn_state.is_distinct_from("retracted"),
            )
            .order_by(Message.seq, Message.created_at)
        )
    ).scalars().all())
    refs = chat_delivery_output_ids(messages)
    if not refs:
        return []

    outputs = list((
        await db.execute(select(Output).where(
            Output.project_id == project_id,
            Output.id.in_(refs),
        ).order_by(Output.created_at, Output.id))
    ).scalars().all())
    by_id = {output.id: output for output in outputs if is_delivered_output(output)}
    extant_ids = {output.id for output in outputs}
    version_ids = list(dict.fromkeys(
        output.composition_version_id for output in by_id.values()
        if output.composition_version_id is not None
    ))
    versions = list((
        await db.execute(select(CompositionVersion).where(CompositionVersion.id.in_(version_ids)))
    ).scalars().all()) if version_ids else []
    version_numbers = {version.id: version.version for version in versions}
    return [
        ChatOutputEntry(
            output_id=output_id,
            output=(
                output_to_response(
                    output,
                    composition_version_number=version_numbers.get(output.composition_version_id),
                )
                if (output := by_id.get(output_id)) is not None
                else None
            ),
        )
        for output_id in refs
        if output_id in by_id or output_id not in extant_ids
    ]


@router.get("/{project_id}/conversations", response_model=list[ProjectConversationSummary])
async def list_project_conversations(
    project_id: UUID,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> list[ProjectConversationSummary]:
    """List all project-scoped conversations ordered by most recently updated first."""
    await get_project_for_user(db, project_id, UUID(str(current_user.id)))
    conversations = list(
        await db.scalars(
            select(Conversation)
            .where(
                Conversation.project_id == project_id,
                Conversation.user_id == current_user.id,
                Conversation.asset_id.is_(None),
            )
            .order_by(
                Conversation.updated_at.desc().nullslast(),
                Conversation.created_at.desc(),
                Conversation.id.desc(),
            )
        )
    )
    if not conversations:
        return []
    conv_ids = [c.id for c in conversations]
    count_rows = (
        await db.execute(
            select(
                Message.conversation_id,
                func.count(Message.id),
                func.max(Message.created_at),
            )
            .where(
                Message.conversation_id.in_(conv_ids),
                Message.role.in_(("user", "assistant")),
                visible_conversation_message_filter(),
            )
            .group_by(Message.conversation_id)
        )
    ).all()
    counts = {cid: int(cnt) for cid, cnt, _ in count_rows}
    last_chat_at_by_conv = {cid: last_at for cid, _, last_at in count_rows}

    active_export_convs = set(
        await db.scalars(
            select(Message.conversation_id)
            .join(ExportJob, ExportJob.receipt_id == Message.id)
            .where(
                Message.conversation_id.in_(conv_ids),
                Message.turn_state.is_distinct_from("retracted"),
                ExportJob.status.in_(("queued", "running")),
            )
        )
    )
    active_media_convs = set(
        await db.scalars(
            select(Message.conversation_id)
            .join(MediaJob, MediaJob.receipt_id == Message.id)
            .where(
                Message.conversation_id.in_(conv_ids),
                Message.turn_state.is_distinct_from("retracted"),
                MediaJob.status.in_(("queued", "running")),
            )
        )
    )
    in_flight_cutoff = datetime.now(UTC) - timedelta(minutes=15)
    active_turn_convs = set(
        await db.scalars(
            select(Message.conversation_id).where(
                Message.conversation_id.in_(conv_ids),
                Message.turn_state == "in_flight",
                func.coalesce(Message.updated_at, Message.created_at) >= in_flight_cutoff,
            )
        )
    )

    pending_question_rows = (
        await db.execute(
            select(Message.conversation_id, Message.question).where(
                Message.conversation_id.in_(conv_ids),
                Message.turn_state.is_distinct_from("retracted"),
                Message.question.isnot(None),
                Message.answer.is_(None),
            )
        )
    ).all()
    pending_question_convs = {
        cid
        for cid, question in pending_question_rows
        if isinstance(question, dict) and bool(question.get("options") or question.get("items"))
    }
    active_convs = active_export_convs | active_media_convs | (active_turn_convs - pending_question_convs)

    # Pick the latest user turn for failed status, and the latest creative_review
    # across both user & assistant messages because `present()` stamps `pending`
    # on the assistant reply row rather than the user opening row.
    latest_turns = {
        cid: turn_state
        for cid, turn_state in await db.execute(
            select(Message.conversation_id, Message.turn_state)
            .where(
                Message.conversation_id.in_(conv_ids),
                Message.role == "user",
                Message.turn_state.is_distinct_from("refused"),
                Message.turn_state.is_distinct_from("retracted"),
            )
            .distinct(Message.conversation_id)
            .order_by(Message.conversation_id, Message.seq.desc().nullslast(), Message.id.desc())
        )
    }
    latest_reviews = {
        cid: review_status
        for cid, review_status in await db.execute(
            select(
                Message.conversation_id,
                Message.intent["creative_review"]["status"].astext,
            )
            .where(
                Message.conversation_id.in_(conv_ids),
                Message.intent.has_key("creative_review"),
                Message.turn_state.is_distinct_from("refused"),
                Message.turn_state.is_distinct_from("retracted"),
            )
            .distinct(Message.conversation_id)
            .order_by(Message.conversation_id, Message.seq.desc().nullslast(), Message.id.desc())
        )
    }

    # Sort strictly by real last chat message time (fallback to created_at when empty),
    # so viewing or renaming a conversation never hijacks its chronological order.
    conversations.sort(
        key=lambda c: (
            last_chat_at_by_conv.get(c.id) or c.created_at or datetime.min.replace(tzinfo=UTC),
            str(c.id),
        ),
        reverse=True,
    )

    summaries: list[ProjectConversationSummary] = []
    for conv in conversations:
        compact = (conv.context or {}).get("compact_summary")
        last_activity_at = last_chat_at_by_conv.get(conv.id) or conv.created_at
        turn_state = latest_turns.get(conv.id)
        review_status = latest_reviews.get(conv.id)
        if conv.id in active_convs:
            session_state = "working"
        elif review_status == "pending":
            session_state = "awaiting_approval"
        elif conv.id in pending_question_convs:
            session_state = "awaiting_input"
        elif turn_state == "failed":
            session_state = "failed"
        else:
            session_state = "idle"
        summaries.append(
            ProjectConversationSummary(
                id=conv.id,
                project_id=project_id,
                title=conv.title,
                created_at=conv.created_at,
                updated_at=last_activity_at,
                message_count=counts.get(conv.id, 0),
                has_active_job=conv.id in active_convs,
                has_pending_question=conv.id in pending_question_convs,
                session_state=session_state,
                compacted=bool(isinstance(compact, dict) and compact.get("summary")),
                compacted_at=compact.get("compacted_at") if isinstance(compact, dict) else None,
            )
        )
    return summaries


@router.post(
    "/{project_id}/conversations",
    response_model=ProjectConversationSummary,
    status_code=status.HTTP_201_CREATED,
)
async def create_project_conversation(
    project_id: UUID,
    data: CreateConversationRequest,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> ProjectConversationSummary:
    """Create a fresh conversation thread under an owned project (sharing all project assets & compositions)."""
    await get_project_for_user(db, project_id, UUID(str(current_user.id)))
    now = datetime.now(UTC)
    title = (data.title or "").strip() or "New chat"
    conv = Conversation(
        user_id=current_user.id,
        project_id=project_id,
        title=title,
        created_at=now,
        updated_at=now,
    )
    db.add(conv)
    await db.commit()
    await db.refresh(conv)
    return ProjectConversationSummary(
        id=conv.id,
        project_id=project_id,
        title=conv.title,
        created_at=conv.created_at,
        updated_at=conv.updated_at,
        message_count=0,
        has_active_job=False,
        has_pending_question=False,
        compacted=False,
        compacted_at=None,
    )




def _version_duration_seconds(version: CompositionVersion) -> float:
    settings_dict = version.settings or {}
    timebase = int(settings_dict.get("timebase") or 90000)
    timeline = version.timeline or {}
    max_ticks = 0
    for track in timeline.get("tracks") or []:
        for clip in track.get("clips") or []:
            end = (clip.get("range") or {}).get("end") or 0
            if end > max_ticks:
                max_ticks = int(end)
    for scene in version.scenes or []:
        end = (scene.get("range") or {}).get("end") or 0
        if end > max_ticks:
            max_ticks = int(end)
    return round(max_ticks / timebase, 3) if timebase > 0 else 0.0


@router.get("/{project_id}/workbench")
async def get_project_workbench(
    project_id: UUID,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
) -> dict:
    """Project workbench projection: compositions/versions, outputs, assets, active jobs, and reusable skills."""
    from app.pipeline.outputs import visible_outputs_stmt
    from app.skills.resolution import list_available_skills
    from app.skills.templatize import COMPOSITION_TEMPLATE_CAPABILITY

    owner_id = UUID(str(current_user.id))
    project = await get_project_for_user(db, project_id, owner_id)

    comps = list(
        await db.scalars(
            select(Composition)
            .where(
                Composition.origin_project_id == project_id,
                Composition.owner_id == owner_id,
            )
            .order_by(Composition.created_at.desc())
        )
    )
    comp_ids = [c.id for c in comps]
    versions_by_comp: dict[UUID, list[CompositionVersion]] = {cid: [] for cid in comp_ids}
    if comp_ids:
        all_versions = list(
            await db.scalars(
                select(CompositionVersion)
                .where(CompositionVersion.composition_id.in_(comp_ids))
                .order_by(CompositionVersion.version.desc())
            )
        )
        for v in all_versions:
            versions_by_comp.setdefault(v.composition_id, []).append(v)

    compositions_payload = [
        {
            "composition_id": str(comp.id),
            "name": comp.name,
            "current_version_id": str(comp.current_version_id) if comp.current_version_id else None,
            "versions": [
                {
                    "version_id": str(v.id),
                    "version": v.version,
                    "content_digest": v.content_digest,

                    "duration_seconds": _version_duration_seconds(v),
                    "width": (v.settings or {}).get("width"),
                    "height": (v.settings or {}).get("height"),
                    "script_id": (
                        ((v.creative_state or {}).get("commitments") or {}).get("approved") or {}
                    ).get("document_id"),
                    "supports_html_runtime": True,
                    "video_clip_ids": list(dict.fromkeys(
                        str(c["clip_id"])
                        for t in ((v.timeline or {}).get("tracks") or [])
                        for c in (t.get("clips") or [])
                        if isinstance(c, dict)
                        and isinstance(c.get("object"), dict)
                        and c["object"].get("kind") == "video"
                        and c.get("clip_id")
                    )),
                    "is_head": v.id == comp.current_version_id,
                    "created_at": v.created_at.isoformat() if v.created_at else None,
                }
                for v in versions_by_comp.get(comp.id, [])
            ],
        }
        for comp in comps
    ]

    outputs_rows = list(
        await db.scalars(
            visible_outputs_stmt()
            .where(Output.project_id == project_id)
            .order_by(Output.created_at.desc())
        )
    )
    outputs_payload = []
    for out in outputs_rows:
        resolved_files: dict[str, str | None] = {}
        for k, val in (out.files or {}).items():
            if isinstance(val, str):
                if is_export_location(val):
                    resolved_files[k] = (
                        resolve_stored_url(val)
                        if matches_export_location(val, owner_id, project_id, out.id)
                        else None
                    )
                else:
                    resolved_files[k] = resolve_stored_url(val)
            else:
                resolved_files[k] = val
        provenance = (out.render_spec or {}).get("provenance") or {}
        outputs_payload.append(
            {
                "id": str(out.id),
                "type": out.type,
                "status": out.status.value if hasattr(out.status, "value") else str(out.status),
                "files": resolved_files,
                "composition_id": str(out.composition_id) if out.composition_id else provenance.get("composition_id"),
                "composition_version_id": (
                    str(out.composition_version_id)
                    if out.composition_version_id
                    else provenance.get("composition_version_id")
                ),
                "created_at": out.created_at.isoformat() if out.created_at else None,
            }
        )

    asset_rows = list(
        await db.scalars(
            select(Asset)
            .where(Asset.project_id == project_id)
            .order_by(Asset.created_at.desc())
        )
    )
    def _workbench_asset_title(asset: Asset) -> str | None:
        raw = (asset.title or asset.display_name or "").strip()
        if raw and not re.fullmatch(r"[0-9a-f]{24,}(?:\.[a-z0-9]+)?", raw, re.I):
            return raw
        meta = asset.meta or {}
        research_title = (
            (meta.get("research") or {}).get("title")
            if isinstance(meta.get("research"), dict)
            else None
        )
        capture_url = meta.get("capture_url") if isinstance(meta.get("capture_url"), str) else None
        clean_url = re.sub(r"^https?://(?:www\.)?", "", capture_url).rstrip("/") if capture_url else None
        snippet = next(
            (
                " ".join(str(v).split())
                for v in (research_title, clean_url, asset.transcript, meta.get("text"), meta.get("prompt"))
                if isinstance(v, str) and v.strip()
            ),
            "",
        )
        if snippet:
            return snippet if len(snippet) <= 36 else snippet[:35].rstrip() + "…"
        return None

    def _workbench_asset_media(asset: Asset) -> tuple[str | None, dict]:
        meta = dict(asset.meta or {})
        asset_type = asset.type.value if hasattr(asset.type, "value") else str(asset.type)
        if asset.file_url:
            return resolve_stored_url(asset.file_url), meta
        if asset_type != "web_page":
            return None, meta

        # Project web_page screenshots stored in meta (screenshot_key / shots / page)
        # into resolved URLs so Workbench Home and AssetArtifactView can display them.
        captured_shots: list[dict[str, str]] = []
        seen_keys: set[str] = set()

        def _append_shot(key: object, shot_id: str, label: str) -> None:
            if not isinstance(key, str) or not key.strip() or key in seen_keys:
                return
            url = resolve_stored_url(key)
            if not url:
                return
            seen_keys.add(key)
            captured_shots.append({"id": shot_id, "label": label, "url": url})

        raw_shots = meta.get("shots")
        if isinstance(raw_shots, list):
            for idx, shot in enumerate(raw_shots):
                if not isinstance(shot, dict):
                    continue
                if shot.get("artifact_role") in {"blank_plate", "blank"}:
                    continue
                label_raw = (
                    shot.get("heading")
                    or shot.get("output_id")
                    or shot.get("view_id")
                    or f"View {idx + 1}"
                )
                label = " ".join(str(label_raw).split()).strip()
                if len(label) > 36:
                    label = label[:35].rstrip() + "…"
                shot_id = str(shot.get("output_id") or shot.get("view_id") or f"s{idx}")
                _append_shot(shot.get("key"), shot_id, label)
                if len(captured_shots) >= 8:
                    break

        screenshot_key = meta.get("screenshot_key")
        if isinstance(screenshot_key, str) and screenshot_key.strip() and screenshot_key not in seen_keys:
            _append_shot(screenshot_key, "hero", "Viewport")

        if not captured_shots:
            page_meta = meta.get("page")
            if isinstance(page_meta, dict):
                _append_shot(page_meta.get("key"), "page", "Full page")

        primary_url = (
            resolve_stored_url(screenshot_key)
            if isinstance(screenshot_key, str) and screenshot_key.strip()
            else (captured_shots[0]["url"] if captured_shots else None)
        )
        if captured_shots:
            meta["captured_shots"] = captured_shots
        return primary_url, meta

    assets_payload = []
    for a in asset_rows:
        resolved_url, resolved_meta = _workbench_asset_media(a)
        assets_payload.append(
            {
                "id": str(a.id),
                "type": a.type.value if hasattr(a.type, "value") else str(a.type),
                "title": _workbench_asset_title(a),
                "file_url": resolved_url,
                "processing_status": (
                    a.processing_status.value
                    if hasattr(a.processing_status, "value")
                    else str(a.processing_status)
                ),
                "meta": resolved_meta,
                "created_at": a.created_at.isoformat() if a.created_at else None,
            }
        )

    active_jobs: list[dict] = []
    export_rows = (
        await db.execute(
            select(ExportJob, Message.conversation_id)
            .join(Message, ExportJob.receipt_id == Message.id)
            .where(
                ExportJob.project_id == project_id,
                ExportJob.status.in_(("queued", "running")),
            )
            .order_by(ExportJob.created_at.asc())
        )
    ).all()
    for job, conv_id in export_rows:
        active_jobs.append(
            {
                "job_id": str(job.id),
                "kind": "export",
                "status": job.status,
                "label_key": "workbench.job.export",
                "conversation_id": str(conv_id) if conv_id else None,
                "receipt_id": str(job.receipt_id),
                "target_version_id": str(job.version_id),
                "created_at": job.created_at.isoformat() if job.created_at else None,
            }
        )

    media_kind_map = {
        "generate_image": "image",
        "generate_video": "video",
        "generate_voice": "voice",
        "generate_music": "music",
        "image": "image",
        "voice": "voice",
        "music": "music",
    }
    media_rows = (
        await db.execute(
            select(MediaJob, Message.conversation_id, Message.intent)
            .join(Message, MediaJob.receipt_id == Message.id)
            .where(
                MediaJob.project_id == project_id,
                MediaJob.status.in_(("queued", "running")),
            )
            .order_by(MediaJob.created_at.asc())
        )
    ).all()
    for job, conv_id, intent in media_rows:
        norm_kind = media_kind_map.get(job.kind, job.kind)
        active_jobs.append(
            {
                "job_id": str(job.id),
                "kind": norm_kind,
                "status": job.status,
                "label_key": f"workbench.job.{norm_kind}",
                "conversation_id": str(conv_id) if conv_id else None,
                "receipt_id": str(job.receipt_id),
                "target_version_id": (intent or {}).get("version_id"),
                "created_at": job.created_at.isoformat() if job.created_at else None,
            }
        )

    for a in asset_rows:
        if a.processing_status == AssetStatus.PROCESSING:
            active_jobs.append(
                {
                    "job_id": str(a.id),
                    "kind": "asset_processing",
                    "status": "running",
                    "label_key": (
                        "chat.activity.prepareWebMaterials"
                        if a.type == AssetType.WEB_PAGE
                        else "workbench.job.assetProcessing"
                    ),
                    "conversation_id": None,
                    "receipt_id": None,
                    "target_version_id": None,
                    "created_at": a.created_at.isoformat() if a.created_at else None,
                }
            )

    # Documents live on the original Chat messages, including earlier drafts.
    # Only return the public document block, never the message or its tool history.
    rows = await db.scalars(
        select(Message.blocks)
        .join(Conversation, Message.conversation_id == Conversation.id)
        .where(
            Conversation.user_id == owner_id,
            Conversation.project_id == project_id,
            Message.role == "assistant",
            visible_conversation_message_filter(),
            Message.blocks.contains([{"kind": "director_script"}]),
        )
        .order_by(Message.created_at.desc(), Message.seq.desc())
    )
    documents = [
        director_script_view(block) for blocks in rows for block in blocks
        if block.get("kind") == "director_script" and block.get("id") and block.get("content")
    ]

    from app.models.tables import CompositionTemplate
    from app.templates.routes import _summary_of

    linked_templates_payload = []
    if comp_ids:
        linked_rows = list(
            await db.scalars(
                select(CompositionTemplate)
                .where(
                    CompositionTemplate.owner_id == owner_id,
                    CompositionTemplate.source_composition_id.in_(comp_ids),
                )
                .order_by(CompositionTemplate.updated_at.desc(), CompositionTemplate.created_at.desc())
            )
        )
        linked_templates_payload = [
            _summary_of(r, owner_id, (project_id, None)).model_dump(mode="json")
            for r in linked_rows
        ]

    return {
        "project": {
            "id": str(project.id),
            "title": project.title,
            "language": project.language,
            "status": project.status.value if hasattr(project.status, "value") else str(project.status),
            "updated_at": project.updated_at.isoformat() if project.updated_at else None,
        },
        "documents": documents,
        "compositions": compositions_payload,
        "outputs": outputs_payload,
        "assets": assets_payload,
        "active_jobs": active_jobs,
        "templates": linked_templates_payload,
        "skills": [option.model_dump(mode="json") for option in await list_available_skills(db, owner_id=owner_id)
                   if COMPOSITION_TEMPLATE_CAPABILITY in option.capabilities],
    }


# The path grammar is shared with RuntimeManifest v1. Render registers only verified
# files and enforces manifest membership, including when reopening a published bundle.
_RUNTIME_PATH = re.compile(r"(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*")
_RUNTIME_PREVIEW_CSP = re.compile(
    r"default-src 'none'; base-uri 'none'; object-src 'none'; form-action 'none'; "
    r"connect-src 'none'; frame-src 'none'; worker-src 'none'; font-src 'self' data:; "
    r"script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; "
    r"img-src (?P<media>'self' data: blob:(?: https://(?:[a-zA-Z0-9.-]+|\[[a-fA-F0-9:]+\])(?::[0-9]+)?)*)"
    r"; media-src (?P=media)"
)
_RUNTIME_TTL = 900
_RUNTIME_AUDIENCE = "runtime-bundle-v1"


async def _runtime_render_client():
    from app.observability import trace_headers

    async with httpx.AsyncClient(
        base_url=settings.render_url.removesuffix("/render"),
        timeout=120,
        headers=trace_headers(),
    ) as client:
        yield client


def _runtime_version_query(project_id: UUID, version_id: UUID, owner_id: UUID):
    return (
        select(Project, Composition, CompositionVersion)
        .select_from(Project)
        .join(Composition, Composition.origin_project_id == Project.id)
        .join(CompositionVersion, CompositionVersion.composition_id == Composition.id)
        .where(Project.id == project_id, Project.user_id == owner_id, Composition.owner_id == owner_id,
               CompositionVersion.id == version_id)
    )


def _runtime_entry_cookie(ticket: str) -> str:
    return hmac.digest(settings.jwt_secret_key.encode(), b"runtime-entry:" + ticket.encode(), "sha256").hex()


def _opening_preview_frame(spec, version):
    """Prefer the earliest readable title in the opening scene, then another visible layer."""
    first, end = 0, spec["duration_frames"]
    if version.scenes:
        opening = min(version.scenes, key=lambda s: s["range"]["start"])["range"]
        fps = spec["fps"]
        first, end = (ticks_to_frames(opening[k], version.settings["timebase"], fps["num"], fps["den"])
                      for k in ("start", "end"))
    candidates = []
    for track in spec["tracks"]:
        for clip in track["clips"]:
            obj = clip["object"]
            if obj["kind"] == "audio" or clip["end_frame"] <= first or clip["start_frame"] >= end:
                continue
            start = clip["start_frame"]
            opacity = next((a for a in clip["animations"] if a["property"] == "opacity"
                            and not a.get("target_text_part_id")), None)
            if opacity:
                keys = opacity["keyframes"]
                for i, key in enumerate(keys):
                    # A rising opacity ramp first settles on its last increasing key.
                    if key["value"] > 0 and (i + 1 == len(keys) or keys[i + 1]["value"] <= key["value"]):
                        start += key["at"]
                        break
                else:
                    continue
            elif obj.get("opacity", 1) <= 0:
                continue
            if start < min(clip["end_frame"], end):
                # An opening title and a small page number can start together.
                # Park on the title's visible frame even if the number has no fade.
                font_size = obj["style"]["font_size"] if obj["kind"] == "text" else 0
                candidates.append((obj["kind"] != "text", max(clip["start_frame"], first),
                                   -font_size, max(start, first)))
    return min(candidates)[-1] if candidates else first


@router.post("/{project_id}/compositions/{version_id}/runtime-bundle", status_code=201)
async def publish_runtime_bundle(
    project_id: UUID, version_id: UUID, request: Request, response: Response, db: DBDep,
    current_user: User = Depends(get_current_user_required),
    render: httpx.AsyncClient = Depends(_runtime_render_client),
):
    from app.tools.video.export import fixed_export_spec

    login = session_claims(request.headers.get("authorization", "").partition(" ")[2])
    if login is None or login[0] != current_user.id:
        raise HTTPException(401, "A valid login session is required")
    row = (await db.execute(_runtime_version_query(project_id, version_id, current_user.id))).one_or_none()
    if row is None:
        raise HTTPException(404, "Version not found")
    project, composition, version = row
    try:
        spec, missing = await fixed_export_spec(db, project, composition, version)
    except ValueError as exc:
        raise HTTPException(422, "Version cannot be compiled") from exc
    if missing:
        raise HTTPException(422, "Version requires fixed media")
    try:
        upstream = await render.post("/runtime-bundle", json={"spec": absolutize_video(spec), "engine": "html"})
    except httpx.RequestError as exc:
        raise HTTPException(502, "Preview service unavailable") from exc
    if upstream.status_code != 201:
        raise HTTPException(422 if upstream.status_code in {400, 422} else 502, "Preview compilation failed")

    policy = upstream.headers.get("Content-Security-Policy", "")
    try:
        payload = upstream.json()
        manifest = payload["manifest"]
        identity, entry = manifest["provenance"], manifest["entry"]
        _, _, bundle, _ = payload["entry_url"].split("/", 3)
        valid = (
            manifest["contract_version"] == 1 and manifest["mode"] == "preview_live"
            and identity["composition_id"] == str(composition.id) and identity["version_id"] == str(version_id)
            and identity["content_digest"] == version.content_digest
            and re.fullmatch(r"[a-f0-9]{64}", identity["content_digest"]) and re.fullmatch(r"[a-f0-9]{64}", identity["runtime_digest"])
            and str(UUID(bundle, version=4)) == bundle
            and payload["entry_url"] == f"/runtime-bundle/{bundle}/{entry}"
            and _RUNTIME_PATH.fullmatch(entry) and any(a["path"] == entry for a in manifest["assets"])
            and isinstance(payload["audio_events"], list) and _RUNTIME_PREVIEW_CSP.fullmatch(policy)
        )
    except (KeyError, TypeError, ValueError, AttributeError) as exc:
        raise HTTPException(502, "Invalid preview publication") from exc
    if not valid:
        raise HTTPException(502, "Invalid preview publication")

    # Stateless credentials work across API workers. The URL permits declared assets;
    # navigating to the entry additionally requires this browser's HttpOnly proof.
    ticket = jwt.encode({
        "aud": _RUNTIME_AUDIENCE, "exp": min(login[2], datetime.now(UTC) + timedelta(seconds=_RUNTIME_TTL)),
        "session": str(login[1]),
        "owner": str(current_user.id), "project": str(project_id), "version": str(version_id),
        "digest": version.content_digest, "bundle": bundle, "entry": entry,
        "csp": hashlib.sha256(policy.encode()).hexdigest(),
    }, settings.jwt_secret_key, algorithm="HS256")
    path = f"/api/v1/projects/{project_id}/compositions/{version_id}/runtime-bundle/{ticket}/{entry}"
    secure = request.url.scheme == "https" or settings.api_public_url.startswith("https://")
    response.set_cookie("runtime_entry", _runtime_entry_cookie(ticket), max_age=_RUNTIME_TTL,
                        path=path, httponly=True, secure=secure, samesite="none" if secure else "lax")
    response.headers.update({"Cache-Control": "no-store", "Content-Security-Policy": policy})
    return {"entry_url": path, "manifest": manifest, "audio_events": payload["audio_events"],
            "opening_frame": _opening_preview_frame(spec, version)}


@router.get("/{project_id}/compositions/{version_id}/runtime-bundle/{token}/{asset_path:path}")
async def read_runtime_bundle(
    project_id: UUID, version_id: UUID, token: str, asset_path: str, request: Request, db: DBDep,
    current_user: User | None = Depends(get_current_user),
    render: httpx.AsyncClient = Depends(_runtime_render_client),
):
    if not _RUNTIME_PATH.fullmatch(asset_path) or b"%" in request.scope["raw_path"]:
        raise HTTPException(404, "Bundle asset not found")
    try:
        grant = jwt.decode(token, settings.jwt_secret_key, algorithms=["HS256"], audience=_RUNTIME_AUDIENCE,
                           options={"require": ["exp", "owner", "session", "project", "version", "digest", "entry", "bundle", "csp"]})
        owner_id, session_id = UUID(grant["owner"]), UUID(grant["session"])
    except (jwt.PyJWTError, ValueError, TypeError) as exc:
        raise HTTPException(404, "Bundle not found") from exc
    if (grant["project"] != str(project_id) or grant["version"] != str(version_id)
            or ("authorization" in request.headers and current_user is None)
            or (current_user and current_user.id != owner_id)):
        raise HTTPException(404, "Bundle not found")
    entry = asset_path == grant["entry"]
    if entry:
        cookie = request.cookies.get("runtime_entry", "")
        if not hmac.compare_digest(cookie.encode(), _runtime_entry_cookie(token).encode()):
            raise HTTPException(404, "Bundle not found")
    if not entry and not asset_path.startswith("assets/"):
        raise HTTPException(404, "Bundle asset not found")
    query = (_runtime_version_query(project_id, version_id, owner_id)
             .join(LoginSession, LoginSession.user_id == Project.user_id)
             .where(LoginSession.id == session_id, LoginSession.revoked_at.is_(None), LoginSession.expires_at > func.now()))
    if await db.scalar(query.with_only_columns(CompositionVersion.content_digest)) != grant["digest"]:
        raise HTTPException(404, "Bundle not found")

    headers = {"Accept-Encoding": "identity"}
    if "range" in request.headers:
        headers["Range"] = request.headers["range"]
    target = f"/runtime-bundle/{grant['bundle']}/{asset_path}"
    try:
        upstream = await render.send(render.build_request("GET", target, headers=headers), stream=True)
    except httpx.RequestError as exc:
        raise HTTPException(502, "Preview service unavailable") from exc
    if upstream.status_code not in {200, 206}:
        await upstream.aclose()
        if upstream.status_code == 416:
            return Response(status_code=416, headers={k: v for k, v in upstream.headers.items() if k == "content-range"})
        raise HTTPException(404 if upstream.status_code == 404 else 502, "Bundle asset unavailable")
    policy = upstream.headers.get("content-security-policy", "")
    base_policy = policy if entry else policy.removesuffix("; sandbox")
    if (not upstream.headers.get("content-type") or (not entry and base_policy == policy)
            or hashlib.sha256(base_policy.encode()).hexdigest() != grant["csp"]):
        await upstream.aclose()
        raise HTTPException(502, "Invalid preview resource headers")
    headers = {name: upstream.headers[name] for name in (
        "content-security-policy", "content-type", "access-control-allow-origin", "x-content-type-options",
        "content-range", "accept-ranges", "content-length", "content-encoding",
    ) if name in upstream.headers}
    # A directly opened authored entry has the same opaque origin as its Workbench iframe.
    if entry:
        headers["content-security-policy"] += "; sandbox allow-scripts"
    headers["cache-control"] = "no-store"
    return StreamingResponse(upstream.aiter_raw(), status_code=upstream.status_code, headers=headers,
                             background=BackgroundTask(upstream.aclose))
