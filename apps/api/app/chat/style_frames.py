"""Proposal attachments live on existing openings, snapshots and director documents."""

import asyncio
import json
from uuid import UUID, uuid4, uuid5

import structlog
from sqlalchemy import select

from app.agents.tool_loop import ToolObservation
from app.chat.creative_review import ensure_current_opening, from_message
from app.editing.sources import register_snapshot, snapshot_accessible_in_project
from app.models.ids import source_snapshot_id
from app.models.schemas import ProposalFrame
from app.models.tables import Composition, Message, SourceSnapshot, now_utc
from app.providers import storage
from app.tools.video.preparation import store_source_bytes
from app.tools.video.style_frames import (
    ReadStyleFrameArgs,
    StoredStyleFrame,
    drawing_digest,
    fixed_images,
    inspect_png,
    png_bytes,
    render_png,
)

log = structlog.get_logger()


async def check_base(db, project, review):
    query = select(Composition).where(
        Composition.origin_project_id == project.id, Composition.owner_id == project.user_id
    )
    if review.composition_id:
        query = query.where(Composition.id == review.composition_id)
    work = await db.scalar(query.execution_options(populate_existing=True))
    if (work.id if work else None) != review.composition_id or (
        work and work.current_version_id != review.version_id
    ):
        raise ValueError("The work changed. Reopen its current version before presenting a frame.")


async def check_receipt(db, project, snap):
    if (
        not snapshot_accessible_in_project(
            snap, owner_id=project.user_id, project_id=project.id, kind="image"
        )
        or snap.origin_project_id != project.id
    ):
        raise ValueError("Frame unavailable.")
    meta = (snap.meta or {}).get("proposal_frame") or {}
    frame = ProposalFrame.model_validate(meta.get("frame"))
    args = StoredStyleFrame.model_validate(meta.get("drawing"))
    images = await fixed_images(db, project, args.asset_ids)
    if (
        frame.input_digest != drawing_digest(args, images)
        or frame.snapshot_id != snap.id
        or frame.digest != snap.digest
        or frame.sources != args.asset_ids
        or (frame.width, frame.height) not in ((None, None), (args.width, args.height))
        or frame.intent != args.intent
        or frame.at_seconds != args.at_seconds
        or frame.kind != ("mockup" if images else "illustration")
    ):
        raise ValueError("The drawing or source identity has changed.")
    return frame, args


async def presented_frame(db, project, sid, *, conversation_id=None, lock=False):
    """Only expose submitted attachments, including superseded ones, never unfinished work."""
    snap = await db.get(SourceSnapshot, sid)
    frame, args = await check_receipt(db, project, snap)
    meta = snap.meta["proposal_frame"]
    opening_id = UUID(meta["opening_id"])
    opening = await db.get(Message, opening_id, with_for_update=lock, populate_existing=lock)
    if (
        not opening
        or opening.turn_state != "settled"
        or (conversation_id and opening.conversation_id != conversation_id)
    ):
        raise ValueError("Frame unavailable.")
    proposals = await db.scalars(
        select(Message).where(
            Message.conversation_id == opening.conversation_id,
            Message.turn_id == opening.id,
            Message.role == "assistant",
            Message.intent.has_key("proposal"),
        )
    )
    for row in proposals:
        proposal = row.intent["proposal"]
        if (
            proposal["project_id"] == str(project.id)
            and proposal["work_id"] == meta["work_id"]
            and proposal["base_version_id"] == meta["base_version_id"]
            and frame.model_dump(mode="json") in proposal["frames"]
            and any(
                b.get("kind") == "director_script" and b.get("frames") == proposal["frames"]
                for b in row.blocks or []
            )
        ):
            return snap, opening, args
    raise ValueError("This frame has not been presented.")


async def ready_for_approval(db, project, proposal):
    frames = proposal.get("frames") or []
    for item in frames:
        try:
            snap, _, _ = await presented_frame(db, project, UUID(item["snapshot_id"]))
            if snap.meta["proposal_frame"]["frame"] != item:
                return False
            await png_bytes(snap)
        except ValueError:
            return False
    return True


async def _draw(turn, args):
    from app.chat.service import TurnStopped, _lock_turn_for_transcript_write
    from app.models.database import AsyncSessionLocal

    project, review = turn.project, turn.creative_review
    if review.status in {"ambiguous", "duplicate"}:
        raise ValueError("Select the current work before drawing.")
    opening = await turn.db.get(Message, turn.turn_id, populate_existing=True)
    if (
        not opening
        or opening.turn_state != "in_flight"
        or (opening.intent or {}).get("stop_requested_at")
        or (opening.intent or {}).get("resume_after_seq") != turn.frame_resume_seq
    ):
        raise TurnStopped(str(turn.turn_id))
    await ensure_current_opening(turn.db, opening)
    started = now_utc()
    log.info("style_frame_started", turn_id=str(turn.turn_id), started_at=started.isoformat())
    await check_base(turn.db, project, review)
    images = await fixed_images(turn.db, project, args.asset_ids)
    digest = drawing_digest(args, images)
    anchor = uuid5(turn.turn_id, digest)
    cached = await turn.db.scalar(
        select(SourceSnapshot).where(
            SourceSnapshot.owner_id == project.user_id,
            SourceSnapshot.origin_project_id == project.id,
            SourceSnapshot.meta["proposal_frame"]["opening_id"].astext == str(turn.turn_id),
            SourceSnapshot.meta["proposal_frame"]["frame"]["input_digest"].astext == digest,
        )
    )
    if cached:
        frame, _ = await check_receipt(turn.db, project, cached)
        return frame, await asyncio.to_thread(inspect_png, await png_bytes(cached), args)

    effective_style = args.style
    if effective_style is None and review.version_id is not None:
        from app.editing.store import content_of
        from app.models.tables import CompositionVersion

        base_version = await turn.db.get(CompositionVersion, review.version_id)
        if base_version is not None:
            effective_style = content_of(base_version).settings.style

    data = await render_png(
        args, images, review.basis.work_id, turn.turn_id, style=effective_style
    )
    observation = await asyncio.to_thread(inspect_png, data, args)
    finished = now_utc()
    # An opaque path keeps the public-read storage adapter out of the Chat URL contract.
    directory = storage.snapshot_dir(project.user_id, project.id) + "/proposals/" + uuid4().hex
    key, sha = await store_source_bytes(data, ".png", "image/png", directory=directory)
    frame = ProposalFrame(
        snapshot_id=source_snapshot_id(project.user_id, anchor, "image", sha),
        digest=sha,
        input_digest=digest,
        sources=args.asset_ids,
        width=args.width,
        height=args.height,
        at_seconds=args.at_seconds,
        intent=args.intent,
        kind="mockup" if images else "illustration",
    )
    # Do not leave the unique upload behind on a late Stop or a duplicate.
    discard = True
    try:
        async with AsyncSessionLocal() as db:
            opening = await _lock_turn_for_transcript_write(
                db, turn.turn_id, require_in_flight=True
            )
            if (opening.intent or {}).get("resume_after_seq") != turn.frame_resume_seq:
                raise TurnStopped(str(turn.turn_id))
            current = from_message(opening)
            if (
                not current
                or opening.conversation_id != turn.conversation_id
                or current.basis.work_id != review.basis.work_id
                or current.version_id != review.version_id
            ):
                raise ValueError("The proposal was superseded.")
            await ensure_current_opening(db, opening)
            await check_base(db, project, current)
            if images != await fixed_images(db, project, args.asset_ids):
                raise ValueError("A source has changed.")
            existing = await db.get(SourceSnapshot, frame.snapshot_id)
            if existing:
                await check_receipt(db, project, existing)
            else:
                await register_snapshot(
                    db,
                    owner_id=project.user_id,
                    asset=None,
                    identity=anchor,
                    origin_project_id=project.id,
                    kind="image",
                    storage_key=key,
                    digest=sha,
                    captured_at=finished,
                    duration_ticks=None,
                    meta={
                        "width": args.width,
                        "height": args.height,
                        "content_type": "image/png",
                        "proposal_frame": {
                            "work_id": str(review.basis.work_id),
                            "opening_id": str(opening.id),
                            "base_version_id": str(review.version_id)
                            if review.version_id
                            else None,
                            "frame": frame.model_dump(mode="json"),
                            "drawing": args.model_dump(mode="json"),
                            "started_at": started.isoformat(),
                            "png_at": finished.isoformat(),
                        },
                    },
                )
            discard = existing is not None
            await db.commit()
    finally:
        if discard:
            try:
                await storage.delete(key)
            except Exception:
                log.warning("style_frame_cleanup_failed", turn_id=str(turn.turn_id))
    log.info(
        "style_frame_ready",
        turn_id=str(turn.turn_id),
        snapshot_id=str(frame.snapshot_id),
        sent_at=opening.created_at.isoformat(),
        png_at=finished.isoformat(),
        media_credits=0,
    )
    return frame, observation


async def execute_style_frame(turn, args):
    from app.chat.service import TurnStopped

    reading = isinstance(args, ReadStyleFrameArgs)
    try:
        if reading:
            snap, _, drawing = await presented_frame(
                turn.db, turn.project, args.snapshot_id, conversation_id=turn.conversation_id
            )
            if snap.meta["proposal_frame"]["work_id"] != str(turn.creative_review.basis.work_id):
                raise ValueError("Select this frame's work first.")
            image = await asyncio.to_thread(inspect_png, await png_bytes(snap), drawing)
            payload = {
                "reference_only": str(snap.id),
                "intent": drawing.intent,
                "width": drawing.width,
                "height": drawing.height,
                "at_seconds": drawing.at_seconds,
                "asset_ids": [str(a) for a in drawing.asset_ids],
                "note": (
                    "Visual reference only: anchor palette, typography feel, material, and lighting mood from this frame. "
                    "Do not copy its HTML/layout shell across acts; compose each scene's stage fresh for its own narrative beat."
                ),
            }
        else:
            frame, image = await _draw(turn, args)
            turn.frame_failed = False
            candidates = turn.__dict__.setdefault("frame_candidates", set())
            candidates.add(frame.snapshot_id)
            turn.unpublished_frame = frame.snapshot_id
            payload = {
                "frame_id": str(frame.snapshot_id),
                "kind": frame.kind,
                "intent": frame.intent,
                "markdown_embed": f"![{frame.intent}](#workbench:frame/{frame.snapshot_id})",
                "delivery": (
                    "Pass frame_ids in submit_proposal(document, frame_ids, review_scope, awaiting_approval=true). "
                    "After success, place the markdown_embed right inside your reply where you introduce this visual direction. "
                    "For style only, use a brief shot note as document. "
                    "This frame anchors palette, typography feel, material, and lighting mood only — never copy its layout shell across acts."
                ),
            }
            if len(candidates) > 1:
                payload["delivery"] += (
                    " The user is still waiting. Choose the strongest actual still now. "
                    "Explain minor imperfections briefly. Redraw only if a material error "
                    "prevents judging the direction."
                )
        image.caption = "Proposed still · " + str(
            args.snapshot_id if reading else frame.snapshot_id
        )
        return ToolObservation(
            json.dumps(payload, ensure_ascii=False), images=(image,), persist=False
        )
    except TurnStopped:
        raise
    except Exception as exc:
        # A later failed experiment must not discard a usable candidate.
        if not reading and not getattr(turn, "unpublished_frame", None):
            turn.frame_failed = True
        log.warning("style_frame_failed", turn_id=str(turn.turn_id), error=type(exc).__name__)
        detail = str(exc)[:350] if isinstance(exc, ValueError) else ""
        return ToolObservation(
            "No image available. Retry if useful, otherwise disclose this and submit the complete written script. Never claim a frame is attached. "
            + detail,
            ok=False,
            persist=False,
        )
